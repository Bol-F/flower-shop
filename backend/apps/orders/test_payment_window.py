"""No payment may start once an order's delivery window has ended.

Staff cannot prepare an unpaid online order, so money taken after the window
would buy a delivery the shop can no longer make. A payment the provider had
already started still settles.
"""

import time
from datetime import date, datetime, timedelta
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.db.models.query import QuerySet
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from apps.products.models import Product
from apps.users.models import User

from . import payment_webhooks
from .business_day import BUSINESS_TIME_ZONE
from .delivery_schedule import delivery_window_ended, delivery_window_ended_q
from .models import Order, OrderEvent, OrderItem, PaymentAttempt
from .payments import initialize_payment
from .tasks import expire_unpaid_orders
from .test_payments import CLICK_SETTINGS, PAYME_SETTINGS, _click_post, _click_sign, _payme_post

pytestmark = pytest.mark.django_db

Slot = Order.DeliveryTimeSlot
DELIVERY_DAY = date(2026, 11, 16)


def at(hour, minute=0, second=0, microsecond=0, *, day=DELIVERY_DAY):
    """Run a block at this Tashkent time."""
    moment = datetime(
        day.year, day.month, day.day, hour, minute, second, microsecond, tzinfo=BUSINESS_TIME_ZONE
    )
    return patch('django.utils.timezone.now', return_value=moment)


ORDERED = (18, 55)
LAST_MOMENT = (20, 59, 59, 999999)
WINDOW_END = (21, 0)
LATE = (21, 30)


@pytest.fixture
def product():
    return Product.objects.create(name='Evening tulips', price='10.00', stock=1)


@pytest.fixture
def place_order(product):
    """Orders placed at 18:55 for the 18:00-21:00 window, with three units reserved."""
    customer = User.objects.create_user('late-payer', 'late-payer@example.test', 'pw')

    def place(**fields):
        values = {
            'user': customer,
            'total_price': Decimal('10.00'),
            'shipping_address': 'Tashkent',
            'phone': '+998901234567',
            'payment_method': Order.PaymentMethod.CARD,
            'payment_status': Order.PaymentStatus.PENDING,
            'delivery_date': DELIVERY_DAY,
            'delivery_time_slot': Slot.EVENING,
            **fields,
        }
        with at(*ORDERED):
            order = Order.objects.create(**values)
            OrderItem.objects.create(
                order=order,
                product=product,
                product_name=product.name,
                product_price=product.price,
                quantity=3,
            )
        return order

    return place


@pytest.fixture
def order(place_order):
    return place_order()


def start_payment(order, provider):
    with at(*ORDERED):
        payment, _ = initialize_payment(order, provider_name=provider, idempotency_key='checkout')
    return payment


def request_payment(order, *, language='en', key='retry'):
    client = APIClient()
    client.force_authenticate(order.user)
    return client.post(
        reverse('payment-initialize', args=[order.pk]),
        {'idempotency_key': key},
        format='json',
        HTTP_ACCEPT_LANGUAGE=language,
    )


def assert_still_unpaid(order):
    order.refresh_from_db()
    assert order.status == Order.Status.PENDING
    assert order.payment_status == Order.PaymentStatus.PENDING
    assert order.paid_at is None


@pytest.mark.parametrize('clock', [(0, 0), (11, 59), (12, 0), (17, 59), LAST_MOMENT, WINDOW_END])
def test_sweep_filter_and_payment_check_agree(place_order, clock):
    orders = [
        place_order(delivery_date=day, delivery_time_slot=slot)
        for day in (None, *(DELIVERY_DAY + timedelta(days=offset) for offset in (-1, 0, 1)))
        for slot in ('', *Slot.values)
    ]

    with at(*clock):
        refused = {order.pk for order in orders if delivery_window_ended(order)}
        swept = set(Order.objects.filter(delivery_window_ended_q()).values_list('pk', flat=True))

    ended_today = sum(int(slot[6:8]) <= clock[0] for slot in Slot.values)
    assert swept == refused
    assert len(refused) == len(Slot.values) + ended_today


class TestStorefront:
    @pytest.fixture(autouse=True)
    def _provider(self):
        with override_settings(**PAYME_SETTINGS):
            yield

    @pytest.mark.parametrize(
        ('language', 'message'),
        [
            (
                'en',
                'The delivery window for this order has ended, so it can no longer be paid. '
                'Please place a new order.',
            ),
            (
                'ru',
                'Время доставки этого заказа уже прошло, поэтому оплатить его нельзя. '
                'Оформите новый заказ.',
            ),
            (
                'uz',
                'Bu buyurtmaning yetkazish vaqti o‘tib ketgan, shuning uchun uni endi to‘lab '
                'bo‘lmaydi. Yangi buyurtma bering.',
            ),
        ],
    )
    def test_refuses_to_start_a_payment_and_says_why(self, order, language, message):
        with at(*LATE):
            response = request_payment(order, language=language)

        assert response.status_code == 400
        assert response.data == {'order': message}
        assert not order.payments.exists()
        assert_still_unpaid(order)

    def test_refuses_to_hand_out_an_existing_checkout_again(self, order):
        payment = start_payment(order, 'payme')

        with at(*LATE):
            same_key = request_payment(order, key='checkout')
            other_key = request_payment(order, key='another-tab')

        assert (same_key.status_code, other_key.status_code) == (400, 400)
        assert 'order' in same_key.data and 'order' in other_key.data
        assert order.payments.get() == payment
        assert_still_unpaid(order)

    def test_payment_the_provider_is_processing_is_returned_unchanged(self, order):
        payment = start_payment(order, 'payme')
        PaymentAttempt.objects.filter(pk=payment.pk).update(
            status=PaymentAttempt.Status.PROCESSING, external_payment_id='b' * 24
        )

        with at(*LATE):
            response = request_payment(order)

        assert response.status_code == 200, response.data
        assert response.data['id'] == str(payment.public_id)
        assert response.data['status'] == PaymentAttempt.Status.PROCESSING
        assert order.payments.count() == 1

    def test_window_stays_payable_until_it_ends(self, order):
        # Past checkout's two-hour limit, which is for new orders only.
        with at(*LAST_MOMENT):
            in_time = request_payment(order)
        with at(*WINDOW_END):
            too_late = request_payment(order)

        assert in_time.status_code == 201, in_time.data
        assert too_late.status_code == 400

    @pytest.mark.parametrize(
        'schedule',
        [
            {'delivery_date': None, 'delivery_time_slot': ''},
            {'delivery_date': None},
            {'delivery_time_slot': ''},
        ],
    )
    def test_order_without_a_complete_schedule_stays_payable(self, place_order, schedule):
        order = place_order(**schedule)

        with at(12, day=DELIVERY_DAY + timedelta(days=3)):
            response = request_payment(order)

        assert response.status_code == 201, response.data

    def test_order_moved_by_staff_to_a_later_window_is_payable_again(self, order):
        Order.objects.filter(pk=order.pk).update(
            delivery_date=DELIVERY_DAY + timedelta(days=1), delivery_time_slot=Slot.MORNING
        )

        with at(*LATE):
            response = request_payment(order)

        assert response.status_code == 201, response.data

    @override_settings(PAYMENT_PROVIDER='test', PAYMENT_TEST_MODE_ENABLED=True)
    def test_test_payment_is_refused_too(self, order):
        start_payment(order, 'test')
        client = APIClient()
        client.force_authenticate(order.user)

        with at(*LATE):
            response = client.post(reverse('order-pay-test', args=[order.pk]), {}, format='json')

        assert response.status_code == 400
        assert 'order' in response.data
        assert order.payments.get().status == PaymentAttempt.Status.PENDING
        assert_still_unpaid(order)


class TestPayme:
    TRANSACTION = 'a' * 24

    @pytest.fixture(autouse=True)
    def _provider(self):
        with override_settings(**PAYME_SETTINGS):
            yield

    def check(self, payment):
        return _payme_post(
            APIClient(),
            'CheckPerformTransaction',
            {
                'account': {'payment_id': str(payment.public_id)},
                'amount': int(payment.amount * 100),
            },
        ).data

    def create(self, payment):
        return _payme_post(
            APIClient(),
            'CreateTransaction',
            {
                'id': self.TRANSACTION,
                'time': int(time.time() * 1000),
                'account': {'payment_id': str(payment.public_id)},
                'amount': int(payment.amount * 100),
            },
        ).data

    def perform(self):
        return _payme_post(APIClient(), 'PerformTransaction', {'id': self.TRANSACTION}).data

    def test_check_refuses_an_order_whose_window_ended(self, order):
        payment = start_payment(order, 'payme')

        with at(*LAST_MOMENT):
            in_time = self.check(payment)
        with at(*WINDOW_END):
            too_late = self.check(payment)

        assert in_time['result'] == {'allow': True}
        assert too_late['error']['code'] == -31008

    def test_create_refuses_and_attaches_no_transaction(self, order):
        payment = start_payment(order, 'payme')

        with at(*WINDOW_END):
            refused = self.create(payment)

        assert refused['error']['code'] == -31008
        payment.refresh_from_db()
        assert payment.status == PaymentAttempt.Status.PENDING
        assert payment.external_payment_id == ''
        assert_still_unpaid(order)

    def test_transaction_created_in_time_still_replays_and_settles(self, order):
        payment = start_payment(order, 'payme')

        with at(*LAST_MOMENT):
            created = self.create(payment)
        with at(*LATE):
            replayed = self.create(payment)
            performed = self.perform()

        assert created['result']['state'] == 1
        assert replayed['result'] == created['result']
        assert performed['result']['state'] == 2
        order.refresh_from_db()
        assert order.payment_status == Order.PaymentStatus.PAID

    def test_duplicate_create_that_waited_for_the_first_is_not_refused(self, order, monkeypatch):
        # Payme repeats the call before the first one commits: the repeat finds no
        # transaction, waits for the order lock, and then sees it attached.
        payment = start_payment(order, 'payme')
        with at(*LAST_MOMENT):
            first = self.create(payment)
        lock = payment_webhooks.lock_payment_for_update
        lookups = []

        def miss_the_first_lookup(queryset):
            lookups.append(queryset)
            return None if len(lookups) == 1 else lock(queryset)

        monkeypatch.setattr(payment_webhooks, 'lock_payment_for_update', miss_the_first_lookup)
        with at(*WINDOW_END):
            repeated = self.create(payment)

        assert len(lookups) == 2
        assert first['result']['state'] == 1
        assert repeated['result']['state'] == 1
        assert repeated['result']['transaction'] == first['result']['transaction']

    @pytest.mark.parametrize('schedule', [{'delivery_date': None}, {'delivery_time_slot': ''}])
    def test_order_without_a_complete_schedule_stays_payable(self, place_order, schedule):
        payment = start_payment(place_order(**schedule), 'payme')

        with at(*LATE):
            checked = self.check(payment)
            created = self.create(payment)

        assert checked['result'] == {'allow': True}
        assert created['result']['state'] == 1


class TestClick:
    @pytest.fixture(autouse=True)
    def _provider(self):
        with override_settings(**CLICK_SETTINGS):
            yield

    def send(self, payment, step, **overrides):
        data = {
            'click_trans_id': '901',
            'service_id': '12345',
            'click_paydoc_id': '801',
            'merchant_trans_id': str(payment.public_id),
            'amount': str(payment.amount),
            'action': '0' if step == 'prepare' else '1',
            'error': '0',
            'error_note': 'Success',
            'sign_time': '2026-11-16 21:00:00',
            **overrides,
        }
        if step == 'complete':
            data['merchant_prepare_id'] = str(payment.pk)
        data['sign_string'] = _click_sign(data)
        return _click_post(APIClient(), f'click-{step}', data).data

    def test_prepare_refuses_and_attaches_no_transaction(self, order):
        payment = start_payment(order, 'click')

        with at(*WINDOW_END):
            refused = self.send(payment, 'prepare')

        assert refused['error'] == -9
        payment.refresh_from_db()
        assert payment.status == PaymentAttempt.Status.PENDING
        assert payment.external_payment_id == ''
        assert_still_unpaid(order)

    def test_transaction_prepared_in_time_still_replays_and_settles(self, order):
        payment = start_payment(order, 'click')

        with at(*LAST_MOMENT):
            prepared = self.send(payment, 'prepare')
        with at(*LATE):
            # Click repeats Prepare when the first answer was lost.
            replayed = self.send(payment, 'prepare')
            other = self.send(payment, 'prepare', click_trans_id='902')
            completed = self.send(payment, 'complete')

        assert (prepared['error'], replayed['error'], completed['error']) == (0, 0, 0)
        assert other['error'] == -4
        order.refresh_from_db()
        assert order.payment_status == Order.PaymentStatus.PAID

    def test_cancelled_payment_is_still_recorded_after_the_window(self, order):
        payment = start_payment(order, 'click')

        with at(*LATE):
            cancelled = self.send(payment, 'prepare', error='-5017', error_note='Cancelled')

        assert cancelled['error'] == -9
        payment.refresh_from_db()
        assert payment.status == PaymentAttempt.Status.FAILED

    @pytest.mark.parametrize('schedule', [{'delivery_date': None}, {'delivery_time_slot': ''}])
    def test_order_without_a_complete_schedule_stays_payable(self, place_order, schedule):
        payment = start_payment(place_order(**schedule), 'click')

        with at(*LATE):
            assert self.send(payment, 'prepare')['error'] == 0


class TestReservationExpiry:
    @pytest.fixture(autouse=True)
    def _provider(self):
        with override_settings(**PAYME_SETTINGS, PAYMENT_RESERVATION_TTL_MINUTES=720):
            yield

    def test_releases_stock_as_soon_as_the_window_ends(self, order, product):
        payment = start_payment(order, 'payme')

        with at(*LAST_MOMENT):
            assert expire_unpaid_orders() == 0
        with at(*WINDOW_END):
            assert expire_unpaid_orders() == 1
            assert expire_unpaid_orders() == 0

        order.refresh_from_db()
        payment.refresh_from_db()
        product.refresh_from_db()
        assert order.status == Order.Status.CANCELLED
        assert order.inventory_released_at is not None
        assert payment.status == PaymentAttempt.Status.CANCELLED
        assert product.stock == 4
        assert list(order.order_events.values_list('kind', 'source', 'note')) == [
            (
                OrderEvent.Kind.CANCELLED,
                OrderEvent.Source.SYSTEM,
                'Delivery window ended before payment was confirmed.',
            )
        ]

    def test_releases_a_failed_payment_and_an_order_from_an_earlier_day(self, place_order):
        failed = place_order(payment_status=Order.PaymentStatus.FAILED)
        confirmed = place_order(status=Order.Status.CONFIRMED)
        yesterday = place_order(delivery_date=DELIVERY_DAY - timedelta(days=1))

        with at(*LATE):
            assert expire_unpaid_orders() == 3

        for released in (failed, confirmed, yesterday):
            released.refresh_from_db()
            assert released.status == Order.Status.CANCELLED

    @pytest.mark.parametrize(
        'fields',
        [
            {'delivery_date': None, 'delivery_time_slot': ''},
            {'delivery_date': None},
            {'delivery_time_slot': ''},
            {'delivery_date': DELIVERY_DAY + timedelta(days=1)},
            {'payment_status': Order.PaymentStatus.PAID},
            {
                'payment_method': Order.PaymentMethod.CASH,
                'payment_status': Order.PaymentStatus.UNPAID,
            },
            {'status': Order.Status.PREPARING},
        ],
        ids=[
            'no schedule',
            'no date',
            'no window',
            'tomorrow',
            'paid',
            'cash',
            'in fulfillment',
        ],
    )
    def test_keeps_other_orders(self, place_order, product, fields):
        order = place_order(**fields)

        with at(*LATE):
            assert expire_unpaid_orders() == 0

        order.refresh_from_db()
        product.refresh_from_db()
        assert order.inventory_released_at is None
        assert product.stock == 1

    @pytest.mark.parametrize(
        'attached',
        [
            {'status': PaymentAttempt.Status.PROCESSING, 'external_payment_id': 'f' * 24},
            {'status': PaymentAttempt.Status.PROCESSING},
            {'external_payment_id': 'f' * 24},
        ],
        ids=['processing and attached', 'processing', 'attached'],
    )
    def test_skips_an_order_whose_provider_transaction_is_open(self, order, product, attached):
        payment = start_payment(order, 'payme')
        PaymentAttempt.objects.filter(pk=payment.pk).update(**attached)

        with at(*LATE):
            assert expire_unpaid_orders() == 0

        assert_still_unpaid(order)
        product.refresh_from_db()
        assert order.inventory_released_at is None
        assert product.stock == 1

    def test_keeps_a_candidate_that_staff_rescheduled_before_its_lock(self, order, monkeypatch):
        original_first = QuerySet.first
        rescheduled = False

        def reschedule_before_lock(queryset):
            nonlocal rescheduled
            if queryset.model is Order and not rescheduled:
                rescheduled = True
                Order.objects.filter(pk=order.pk).update(
                    delivery_date=DELIVERY_DAY + timedelta(days=1)
                )
            return original_first(queryset)

        monkeypatch.setattr(QuerySet, 'first', reschedule_before_lock)

        with at(*LATE):
            assert expire_unpaid_orders() == 0

        assert rescheduled
        assert_still_unpaid(order)

    def test_reservation_that_timed_out_keeps_its_own_reason(self, place_order):
        order = place_order(delivery_date=DELIVERY_DAY + timedelta(days=5))

        with at(12, day=DELIVERY_DAY + timedelta(days=1)):
            assert expire_unpaid_orders() == 1

        note = order.order_events.get().note
        assert note == 'Payment reservation expired before confirmation.'
