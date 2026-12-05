"""Refund lifecycle and Payme Merchant API correctness.

The refund policy is documented in ``apps/orders/payments.py``. PostgreSQL-only
tests at the end exercise the row locks that make refunds race-safe.
"""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier, Event

import pytest
from django.db import DatabaseError, close_old_connections, connection, transaction
from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.marketplace.models import LoyaltyEntry, PromoCode
from apps.products.models import Product
from apps.users.models import User

from . import payment_webhooks
from .fulfillment import change_order_status
from .models import Order, OrderEvent, OrderItem, PaymentAttempt, PaymentEvent
from .payment_webhooks import PAYME_TIMEOUT_MS, handle_payme_request
from .payments import (
    REFUND_STOCK_REVIEW_EVENT,
    cancel_unpaid_order,
    initialize_payment,
    release_inventory_for_cancelled_order,
    settle_refunded_order,
    update_payment_status,
)
from .tasks import expire_unpaid_orders

PAYME_SETTINGS = {
    'PAYMENT_PROVIDER': 'payme',
    'PAYME_MERCHANT_ID': 'merchant-id',
    'PAYME_LOGIN': 'Paycom',
    'PAYME_SECRET_KEY': 'payme-secret',
    'PAYME_CHECKOUT_URL': 'https://checkout.paycom.uz',
}
STOCK_BEFORE_CHECKOUT = 10
RESERVED = 2
NOT_STARTED = (Order.Status.PENDING, Order.Status.CONFIRMED)
STARTED = (
    Order.Status.PREPARING,
    Order.Status.COURIER_PICKED_UP,
    Order.Status.PROCESSING,
    Order.Status.SHIPPED,
)


@pytest.fixture(autouse=True)
def _payme_settings():
    with override_settings(**PAYME_SETTINGS):
        yield


def payme(method, params, request_id=1):
    return handle_payme_request({'id': request_id, 'method': method, 'params': params})


def now_ms():
    return int(time.time() * 1000)


def reserved_order(label='refund', *, payment_method=Order.PaymentMethod.ONLINE):
    """An order whose checkout already took RESERVED units out of stock."""
    user = User.objects.create_user(username=label, email=f'{label}@example.test')
    product = Product.objects.create(
        name=f'{label} roses',
        description='Roses',
        price='5.00',
        stock=STOCK_BEFORE_CHECKOUT - RESERVED,
    )
    cash = payment_method == Order.PaymentMethod.CASH
    order = Order.objects.create(
        user=user,
        total_price=Decimal('10.00'),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=payment_method,
        payment_status=Order.PaymentStatus.UNPAID if cash else Order.PaymentStatus.PENDING,
        payment_provider='cash' if cash else 'payme',
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=RESERVED,
    )
    return order, product


def create_payme_transaction(order, transaction_id='a' * 24, *, idempotency_key='first'):
    payment, _ = initialize_payment(order, provider_name='payme', idempotency_key=idempotency_key)
    params = {
        'id': transaction_id,
        'time': now_ms(),
        'amount': int(payment.amount * 100),
        'account': {'payment_id': str(payment.public_id)},
    }
    created = payme('CreateTransaction', params)
    assert created['result']['state'] == 1, created
    return payment, params


def move_to(order, stage):
    """Advance through the real fulfilment service; legacy stages are data-only."""
    if stage in (Order.Status.PROCESSING, Order.Status.SHIPPED):
        Order.objects.filter(pk=order.pk).update(status=stage)
        return
    for step in (
        Order.Status.CONFIRMED,
        Order.Status.PREPARING,
        Order.Status.COURIER_PICKED_UP,
        Order.Status.DELIVERED,
    ):
        change_order_status(order, step)
        if step == stage:
            return


def webhook_log_records(caplog):
    return [record for record in caplog.records if record.name == payment_webhooks.__name__]


def paid_payme_order(stage=Order.Status.PENDING, label='refund', transaction_id='a' * 24):
    order, product = reserved_order(label)
    payment, params = create_payme_transaction(order, transaction_id)
    performed = payme('PerformTransaction', {'id': transaction_id})
    assert performed['result']['state'] == 2, performed
    if stage != Order.Status.PENDING:
        move_to(order, stage)
    order.refresh_from_db()
    assert order.status == stage
    assert order.payment_status == Order.PaymentStatus.PAID
    return order, product, payment, params


def refund(transaction_id='a' * 24, reason=5):
    return payme('CancelTransaction', {'id': transaction_id, 'reason': reason})


def review_flags(order):
    return PaymentEvent.objects.filter(payment__order=order, event_type=REFUND_STOCK_REVIEW_EVENT)


def cancellations(order):
    return list(
        order.order_events.filter(kind=OrderEvent.Kind.CANCELLED).values_list(
            'source', 'actor_id', 'status_from', 'status_to', 'metadata'
        )
    )


def grant_legacy_award(order, points=25):
    """Model an award recorded before refunds settled orders."""
    LoyaltyEntry.objects.create(order=order, kind=LoyaltyEntry.Kind.EARNED, points=points)
    Order.objects.filter(pk=order.pk).update(loyalty_points_earned=points)
    User.objects.filter(pk=order.user_id).update(loyalty_points=points)


# --- Payme refunds -----------------------------------------------------------


@pytest.mark.django_db
@pytest.mark.parametrize('stage', NOT_STARTED)
def test_refund_before_fulfilment_cancels_and_restocks_exactly_once(stage):
    order, product, payment, _ = paid_payme_order(stage)

    first = refund()
    duplicate = refund()
    other_reason = refund(reason=3)

    assert first['result']['state'] == -2
    assert duplicate['result'] == first['result']
    assert other_reason['result'] == first['result']
    order.refresh_from_db()
    product.refresh_from_db()
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.REFUNDED
    assert order.payment_status == Order.PaymentStatus.REFUNDED
    assert order.status == Order.Status.CANCELLED
    assert order.inventory_released_at is not None
    assert product.stock == STOCK_BEFORE_CHECKOUT
    assert not review_flags(order).exists()
    assert (
        PaymentEvent.objects.filter(payment=payment, event_type='payme_cancel_transaction').count()
        == 1
    )
    assert cancellations(order) == [
        (OrderEvent.Source.PROVIDER, None, stage, Order.Status.CANCELLED, {'restocked': True})
    ]

    # Later cleanup paths cannot restock the same reservation again.
    assert cancel_unpaid_order(order).inventory_released_at == order.inventory_released_at
    with override_settings(PAYMENT_RESERVATION_TTL_MINUTES=1):
        Order.objects.filter(pk=order.pk).update(updated_at=timezone.now() - timedelta(days=1))
        assert expire_unpaid_orders() == 0
    product.refresh_from_db()
    assert product.stock == STOCK_BEFORE_CHECKOUT


@pytest.mark.django_db
@pytest.mark.parametrize('stage', STARTED)
def test_refund_after_fulfilment_started_flags_staff_without_restocking(stage):
    order, product, payment, _ = paid_payme_order(stage)

    first = refund()
    duplicate = refund()

    assert first['result']['state'] == -2
    assert duplicate['result'] == first['result']
    order.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.payment_status) == (stage, Order.PaymentStatus.REFUNDED)
    assert order.inventory_released_at is None
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    flag = review_flags(order).get()
    assert flag.payment_id == payment.pk
    assert flag.source == PaymentEvent.Source.SYSTEM
    assert flag.metadata == {
        'order_status': stage,
        'items': [{'product_id': product.pk, 'product_name': product.name, 'quantity': RESERVED}],
    }

    # Only staff decide: the customer cannot cancel it, the sweep skips it and
    # fulfilment cannot continue on a refunded payment.
    client = APIClient()
    client.force_authenticate(order.user)
    assert client.post(reverse('order-cancel', args=[order.pk]), {}).status_code == 400
    Order.objects.filter(pk=order.pk).update(updated_at=timezone.now() - timedelta(days=30))
    assert expire_unpaid_orders() == 0
    with pytest.raises(ValidationError):
        change_order_status(order, Order.Status.DELIVERED)
    product.refresh_from_db()
    order.refresh_from_db()
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert (order.status, order.inventory_released_at) == (stage, None)
    assert review_flags(order).count() == 1
    assert cancellations(order) == []


@pytest.mark.django_db
def test_staff_can_still_return_stock_for_a_refunded_order_in_fulfilment():
    order, product, _, _ = paid_payme_order(Order.Status.PREPARING)
    refund()

    # The staff cancellation's restock branch uses this release.
    release_inventory_for_cancelled_order(order)
    release_inventory_for_cancelled_order(order)

    order.refresh_from_db()
    product.refresh_from_db()
    assert order.status == Order.Status.CANCELLED
    assert order.inventory_released_at is not None
    assert product.stock == STOCK_BEFORE_CHECKOUT


@pytest.mark.django_db
@pytest.mark.parametrize('stage', (Order.Status.CONFIRMED, Order.Status.PREPARING))
def test_refunded_order_cannot_be_paid_again(stage):
    order, _, payment, params = paid_payme_order(stage)
    refund()

    with pytest.raises(ValidationError):
        initialize_payment(order, provider_name='payme', idempotency_key='retry-after-refund')
    client = APIClient()
    client.force_authenticate(order.user)
    response = client.post(
        reverse('payment-initialize', args=[order.pk]),
        {'provider': 'payme', 'idempotency_key': 'retry-after-refund-api'},
        format='json',
    )
    assert response.status_code == 400
    assert payme('CheckPerformTransaction', params)['error']['code'] == -31008
    assert payme('PerformTransaction', {'id': params['id']})['error']['code'] == -31008
    assert list(PaymentAttempt.objects.filter(order=order).values_list('pk', flat=True)) == [
        payment.pk
    ]


@pytest.mark.django_db
def test_refund_of_delivered_order_is_refused():
    order, product, payment, _ = paid_payme_order(Order.Status.DELIVERED)
    points = order.loyalty_points_earned
    assert points > 0

    response = refund()

    assert response['error']['code'] == -31007
    order.refresh_from_db()
    payment.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.payment_status) == (
        Order.Status.DELIVERED,
        Order.PaymentStatus.PAID,
    )
    assert payment.status == PaymentAttempt.Status.PAID
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert order.user.loyalty_points == points


@pytest.mark.django_db
@pytest.mark.parametrize('stage', (Order.Status.CONFIRMED, Order.Status.PREPARING))
def test_refund_reverses_an_existing_loyalty_award_once(stage):
    order, _, _, _ = paid_payme_order(stage)
    grant_legacy_award(order)

    refund()
    refund()
    refund(reason=3)

    order.user.refresh_from_db()
    assert (order.user.loyalty_points, order.user.loyalty_points_debt) == (0, 0)
    assert sorted(order.loyalty_entries.values_list('kind', 'points')) == [
        (LoyaltyEntry.Kind.EARNED, 25),
        (LoyaltyEntry.Kind.REVERSED, 25),
    ]


@pytest.mark.django_db
def test_refund_does_not_restore_promotion_usage():
    order, _, _, _ = paid_payme_order(Order.Status.CONFIRMED)
    promo = PromoCode.objects.create(
        code='SPRING',
        discount_type=PromoCode.DiscountType.FIXED_AMOUNT,
        discount_value='1.00',
        usage_limit=1,
        used_count=1,
    )
    Order.objects.filter(pk=order.pk).update(promo_code=promo)

    refund()

    promo.refresh_from_db()
    assert promo.used_count == 1


@pytest.mark.django_db
def test_cancelling_an_unperformed_transaction_keeps_the_reservation():
    order, product = reserved_order()
    create_payme_transaction(order)

    response = refund(reason=3)

    assert response['result']['state'] == -1
    order.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.payment_status) == (
        Order.Status.PENDING,
        Order.PaymentStatus.FAILED,
    )
    assert order.inventory_released_at is None
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED


@pytest.mark.django_db
@pytest.mark.parametrize('stage', (Order.Status.CONFIRMED, Order.Status.PREPARING))
def test_settlement_is_idempotent_when_called_again(stage):
    order, product, payment, _ = paid_payme_order(stage)
    refund()
    order.refresh_from_db()
    product.refresh_from_db()
    before = (order.status, order.inventory_released_at, product.stock)

    payment.refresh_from_db()
    settle_refunded_order(order, payment=payment)
    settle_refunded_order(order, payment=payment)

    order.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.inventory_released_at, product.stock) == before
    assert review_flags(order).count() == (1 if stage == Order.Status.PREPARING else 0)


@pytest.mark.django_db
def test_in_flight_attempt_cannot_charge_a_refunded_order():
    order, _, _, _ = paid_payme_order(Order.Status.PREPARING)
    refund()
    # An attempt left over from before refunds blocked new checkouts.
    leftover = PaymentAttempt.objects.create(
        order=order,
        provider='payme',
        amount=Decimal('126500.00'),
        status=PaymentAttempt.Status.PROCESSING,
        external_payment_id='b' * 24,
        provider_create_time=now_ms(),
        idempotency_key='leftover',
    )
    params = {
        'id': 'b' * 24,
        'amount': int(leftover.amount * 100),
        'account': {'payment_id': str(leftover.public_id)},
    }

    assert payme('CheckPerformTransaction', params)['error']['code'] == -31008
    assert payme('PerformTransaction', {'id': 'b' * 24})['error']['code'] == -31008

    leftover.refresh_from_db()
    order.refresh_from_db()
    assert leftover.status == PaymentAttempt.Status.PROCESSING
    assert order.payment_status == Order.PaymentStatus.REFUNDED


@pytest.mark.django_db
@override_settings(PAYMENT_RESERVATION_TTL_MINUTES=60)
def test_sweep_releases_a_refunded_order_left_unsettled_by_older_code():
    order, product = reserved_order()
    PaymentAttempt.objects.create(
        order=order,
        provider='payme',
        amount='126500.00',
        status=PaymentAttempt.Status.REFUNDED,
        external_payment_id='c' * 24,
        idempotency_key='legacy-refund',
    )
    Order.objects.filter(pk=order.pk).update(
        payment_status=Order.PaymentStatus.REFUNDED,
        updated_at=timezone.now() - timedelta(hours=2),
    )

    assert expire_unpaid_orders() == 1
    assert expire_unpaid_orders() == 0

    order.refresh_from_db()
    product.refresh_from_db()
    assert order.status == Order.Status.CANCELLED
    assert order.inventory_released_at is not None
    assert product.stock == STOCK_BEFORE_CHECKOUT


# --- Cash refunds ------------------------------------------------------------


def paid_cash_order(stage, label='cash-refund'):
    order, product = reserved_order(label, payment_method=Order.PaymentMethod.CASH)
    update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')
    if stage != Order.Status.PENDING:
        move_to(order, stage)
    order.refresh_from_db()
    assert (order.status, order.payment_status) == (stage, Order.PaymentStatus.PAID)
    return order, product


@pytest.mark.django_db
def test_cash_refund_before_fulfilment_cancels_and_restocks_once():
    order, product = paid_cash_order(Order.Status.CONFIRMED)
    staff = User.objects.create_user(username='cashier', email='cashier@example.test')

    refunded = update_payment_status(
        order,
        Order.PaymentStatus.REFUNDED,
        actor=staff,
        reason='Customer cancelled; cash returned.',
    )

    assert refunded.status == Order.Status.CANCELLED
    assert refunded.payment_status == Order.PaymentStatus.REFUNDED
    assert refunded.inventory_released_at is not None
    with pytest.raises(ValidationError):
        update_payment_status(order, Order.PaymentStatus.REFUNDED, reason='Repeated refund.')
    product.refresh_from_db()
    assert product.stock == STOCK_BEFORE_CHECKOUT
    assert not review_flags(order).exists()
    assert cancellations(order) == [
        (
            OrderEvent.Source.ADMIN,
            staff.pk,
            Order.Status.CONFIRMED,
            Order.Status.CANCELLED,
            {'restocked': True},
        )
    ]


@pytest.mark.django_db
def test_cash_refund_after_fulfilment_started_flags_staff_review():
    order, product = paid_cash_order(Order.Status.PREPARING)

    refunded = update_payment_status(
        order, Order.PaymentStatus.REFUNDED, reason='Bouquet damaged; cash returned.'
    )

    assert (refunded.status, refunded.payment_status) == (
        Order.Status.PREPARING,
        Order.PaymentStatus.REFUNDED,
    )
    assert refunded.inventory_released_at is None
    product.refresh_from_db()
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert review_flags(order).get().metadata['order_status'] == Order.Status.PREPARING
    with pytest.raises(ValidationError):
        change_order_status(order, Order.Status.COURIER_PICKED_UP)


@pytest.mark.django_db
def test_cash_refund_of_delivered_order_keeps_delivery_and_reverses_points_once():
    order, product = paid_cash_order(Order.Status.DELIVERED)
    assert order.loyalty_points_earned == 10

    refunded = update_payment_status(
        order, Order.PaymentStatus.REFUNDED, reason='Full refund after complaint.'
    )

    assert (refunded.status, refunded.payment_status) == (
        Order.Status.DELIVERED,
        Order.PaymentStatus.REFUNDED,
    )
    assert refunded.inventory_released_at is None
    product.refresh_from_db()
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert not review_flags(order).exists()
    order.user.refresh_from_db()
    assert order.user.loyalty_points == 0
    assert order.loyalty_entries.filter(kind=LoyaltyEntry.Kind.REVERSED).count() == 1


# --- Payme CreateTransaction contract ------------------------------------------


@pytest.mark.django_db
def test_create_replay_of_an_active_transaction_returns_the_same_result():
    order, _ = reserved_order()
    payment, params = create_payme_transaction(order)

    replay = payme('CreateTransaction', params)

    assert replay['result'] == {
        'create_time': params['time'],
        'transaction': str(payment.public_id),
        'state': 1,
        'receivers': None,
    }


@pytest.mark.django_db
@pytest.mark.parametrize('finish', ('CancelTransaction', 'PerformTransaction'))
def test_create_replay_of_a_finished_transaction_is_rejected(finish):
    order, _ = reserved_order()
    payment, params = create_payme_transaction(order)
    finished = payme(finish, {'id': params['id'], 'reason': 3})
    assert 'result' in finished, finished
    payment.refresh_from_db()
    status = payment.status

    replay = payme('CreateTransaction', params)

    assert replay['error']['code'] == -31008
    payment.refresh_from_db()
    assert payment.status == status


@pytest.mark.django_db
def test_create_replay_after_timeout_cancels_with_reason_four():
    order, product = reserved_order()
    payment, params = create_payme_transaction(order)
    PaymentAttempt.objects.filter(pk=payment.pk).update(
        provider_create_time=now_ms() - PAYME_TIMEOUT_MS - 1
    )

    replay = payme('CreateTransaction', params)

    assert replay['error']['code'] == -31008
    checked = payme('CheckTransaction', {'id': params['id']})['result']
    assert (checked['state'], checked['reason']) == (-1, 4)
    assert checked['cancel_time'] > 0
    assert payme('PerformTransaction', {'id': params['id']})['error']['code'] == -31008
    order.refresh_from_db()
    product.refresh_from_db()
    assert order.status == Order.Status.CANCELLED
    assert product.stock == STOCK_BEFORE_CHECKOUT
    assert PaymentEvent.objects.filter(payment=payment, event_type='payme_timeout').count() == 1
    assert cancellations(order) == [
        (
            OrderEvent.Source.PROVIDER,
            None,
            Order.Status.PENDING,
            Order.Status.CANCELLED,
            {'restocked': True},
        )
    ]


@pytest.mark.django_db
def test_create_with_an_expired_time_is_rejected_before_attaching():
    order, _ = reserved_order()
    payment, _ = initialize_payment(order, provider_name='payme', idempotency_key='stale')

    response = payme(
        'CreateTransaction',
        {
            'id': 'd' * 24,
            'time': now_ms() - PAYME_TIMEOUT_MS,
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        },
    )

    assert response['error']['code'] == -31008
    assert response['error']['data'] == 'time'
    payment.refresh_from_db()
    assert payment.external_payment_id == ''
    assert payment.status == PaymentAttempt.Status.PENDING


# --- Unexpected failures --------------------------------------------------------


@pytest.mark.django_db
def test_unexpected_create_failure_rolls_back_and_is_logged(monkeypatch, caplog):
    order, _ = reserved_order()
    payment, _ = initialize_payment(order, provider_name='payme', idempotency_key='broken')
    real_transition = payment_webhooks.transition_payment

    def transition_then_fail(*args, **kwargs):
        real_transition(*args, **kwargs)
        raise DatabaseError('simulated database failure')

    monkeypatch.setattr(payment_webhooks, 'transition_payment', transition_then_fail)
    caplog.set_level(logging.ERROR, logger='apps.orders.payment_webhooks')

    response = payme(
        'CreateTransaction',
        {
            'id': 'e' * 24,
            'time': now_ms(),
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        },
        request_id=77,
    )

    assert response['error']['code'] == -32400
    payment.refresh_from_db()
    order.refresh_from_db()
    assert payment.external_payment_id == ''
    assert payment.provider_create_time is None
    assert payment.status == PaymentAttempt.Status.PENDING
    assert order.payment_status == Order.PaymentStatus.PENDING
    assert not payment.events.exclude(event_type='payment_initialized').exists()
    [record] = webhook_log_records(caplog)
    assert record.levelno == logging.ERROR
    assert record.exc_info[0] is DatabaseError
    message = record.getMessage()
    assert 'CreateTransaction' in message
    assert f'attempt_id={payment.pk}' in message
    assert f'order_id={order.pk}' in message
    assert "request_id='77'" in message
    assert order.phone not in message
    assert order.user.email not in message


@pytest.mark.django_db
def test_perform_timeout_cancellation_persists_behind_the_protocol_error(caplog):
    order, product = reserved_order()
    payment, params = create_payme_transaction(order)
    PaymentAttempt.objects.filter(pk=payment.pk).update(
        provider_create_time=now_ms() - PAYME_TIMEOUT_MS - 1
    )
    caplog.set_level(logging.ERROR, logger='apps.orders.payment_webhooks')

    response = payme('PerformTransaction', {'id': params['id']})

    assert response['error']['code'] == -31008
    payment.refresh_from_db()
    order.refresh_from_db()
    product.refresh_from_db()
    assert (payment.status, payment.cancellation_reason) == (PaymentAttempt.Status.CANCELLED, 4)
    assert order.inventory_released_at is not None
    assert product.stock == STOCK_BEFORE_CHECKOUT
    assert len(cancellations(order)) == 1
    assert webhook_log_records(caplog) == []


# --- PostgreSQL row-lock behaviour -----------------------------------------------


def isolated(fn):
    def run(*args):
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET statement_timeout = '10s'")
            return fn(*args)
        finally:
            connection.close()

    return run


def wait_until_blocked(backend_pid):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        with connection.cursor() as cursor:
            cursor.execute('SELECT cardinality(pg_blocking_pids(%s))', [backend_pid])
            if cursor.fetchone()[0] > 0:
                return True
        time.sleep(0.01)
    return False


def backend_pid():
    with connection.cursor() as cursor:
        cursor.execute('SELECT pg_backend_pid()')
        return cursor.fetchone()[0]


postgres_only = pytest.mark.skipif(
    'connection.vendor != "postgresql"', reason='PostgreSQL row locks required'
)


@postgres_only
@pytest.mark.django_db(transaction=True)
def test_concurrent_duplicate_refund_callbacks_restock_once():
    order, product, payment, _ = paid_payme_order(Order.Status.CONFIRMED, label='pg-dup')
    ready = Barrier(2)

    @isolated
    def cancel(reason):
        ready.wait(timeout=5)
        return refund(reason=reason)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(cancel, (5, 5)))

    assert [result['result']['state'] for result in results] == [-2, -2]
    order.refresh_from_db()
    product.refresh_from_db()
    assert order.status == Order.Status.CANCELLED
    assert product.stock == STOCK_BEFORE_CHECKOUT
    assert (
        PaymentEvent.objects.filter(payment=payment, event_type='payme_cancel_transaction').count()
        == 1
    )


@postgres_only
@pytest.mark.django_db(transaction=True)
def test_refund_waiting_on_a_delivery_is_refused_once_delivered():
    order, product, payment, _ = paid_payme_order(Order.Status.COURIER_PICKED_UP, label='pg-dlv')
    locked, refund_started, proceed = Event(), Event(), Event()
    refund_pid = []

    @isolated
    def deliver():
        with transaction.atomic():
            Order.objects.select_for_update().get(pk=order.pk)
            locked.set()
            assert proceed.wait(timeout=8)
            change_order_status(order, Order.Status.DELIVERED)

    @isolated
    def cancel():
        assert locked.wait(timeout=5)
        refund_pid.append(backend_pid())
        refund_started.set()
        return refund()

    with ThreadPoolExecutor(max_workers=2) as pool:
        delivered = pool.submit(deliver)
        refunded = pool.submit(cancel)
        try:
            assert refund_started.wait(timeout=5)
            assert wait_until_blocked(refund_pid[0]), 'The refund must wait for the order lock.'
        finally:
            proceed.set()
        delivered.result(timeout=10)
        result = refunded.result(timeout=10)

    assert result['error']['code'] == -31007
    order.refresh_from_db()
    payment.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.payment_status) == (
        Order.Status.DELIVERED,
        Order.PaymentStatus.PAID,
    )
    assert payment.status == PaymentAttempt.Status.PAID
    assert order.loyalty_points_earned == 10
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED


@postgres_only
@pytest.mark.django_db(transaction=True)
def test_delivery_waiting_on_a_refund_is_refused_once_refunded():
    order, product, _, _ = paid_payme_order(Order.Status.COURIER_PICKED_UP, label='pg-ref')
    locked, delivery_started, proceed = Event(), Event(), Event()
    delivery_pid = []

    @isolated
    def cancel():
        with transaction.atomic():
            Order.objects.select_for_update().get(pk=order.pk)
            locked.set()
            assert proceed.wait(timeout=8)
            return refund()

    @isolated
    def deliver():
        assert locked.wait(timeout=5)
        delivery_pid.append(backend_pid())
        delivery_started.set()
        with pytest.raises(ValidationError):
            change_order_status(order, Order.Status.DELIVERED)

    with ThreadPoolExecutor(max_workers=2) as pool:
        refunded = pool.submit(cancel)
        delivered = pool.submit(deliver)
        try:
            assert delivery_started.wait(timeout=5)
            assert wait_until_blocked(delivery_pid[0]), 'Delivery must wait for the order lock.'
        finally:
            proceed.set()
        result = refunded.result(timeout=10)
        delivered.result(timeout=10)

    assert result['result']['state'] == -2
    order.refresh_from_db()
    product.refresh_from_db()
    assert (order.status, order.payment_status) == (
        Order.Status.COURIER_PICKED_UP,
        Order.PaymentStatus.REFUNDED,
    )
    assert order.delivered_at is None
    assert order.loyalty_points_earned == 0
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert review_flags(order).count() == 1
