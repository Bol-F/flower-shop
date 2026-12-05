import base64
import hashlib
import time
from datetime import timedelta
from decimal import Decimal
from urllib.parse import urlencode

import pytest
from django.contrib.admin.sites import AdminSite
from django.contrib.auth.models import Permission
from django.contrib.messages.storage.fallback import FallbackStorage
from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.products.models import Product
from apps.users.models import User

from .admin import OrderAdmin
from .models import Order, OrderItem, PaymentAttempt, PaymentEvent
from .payment_webhooks import payme_authenticated
from .payments import (
    REFUND_NOTICE_EVENT,
    available_payment_methods,
    cancel_unpaid_order,
    initialize_payment,
    transition_payment,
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

CLICK_SETTINGS = {
    'PAYMENT_PROVIDER': 'click',
    'CLICK_SERVICE_ID': '12345',
    'CLICK_MERCHANT_ID': '67890',
    'CLICK_SECRET_KEY': 'click-secret',
    'CLICK_CHECKOUT_URL': 'https://my.click.uz/services/pay',
}


@pytest.fixture
def payment_user(db):
    return User.objects.create_user(
        username='payer', email='payer@example.com', password='safe-password'
    )


@pytest.fixture
def online_order(payment_user):
    return Order.objects.create(
        user=payment_user,
        total_price=Decimal('10.00'),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=Order.PaymentStatus.PENDING,
        payment_provider='payme',
    )


def _payme_auth():
    encoded = base64.b64encode(b'Paycom:payme-secret').decode('ascii')
    return f'Basic {encoded}'


def _payme_auth_with_secret(secret):
    encoded = base64.b64encode(f'Paycom:{secret}'.encode()).decode('ascii')
    return f'Basic {encoded}'


def _payme_post(client, method, params, request_id=1, auth=None):
    client.credentials(
        HTTP_AUTHORIZATION=auth or _payme_auth(),
        REMOTE_ADDR='185.234.113.1',
    )
    response = client.post(
        reverse('payme-webhook'),
        {'id': request_id, 'method': method, 'params': params},
        format='json',
    )
    client.credentials()
    return response


def _click_sign(data):
    parts = [
        str(data['click_trans_id']),
        str(data['service_id']),
        'click-secret',
        str(data['merchant_trans_id']),
    ]
    if str(data['action']) == '1':
        parts.append(str(data['merchant_prepare_id']))
    parts.extend((str(data['amount']), str(data['action']), str(data['sign_time'])))
    return hashlib.md5(''.join(parts).encode()).hexdigest()


def _click_post(client, name, data):
    return client.post(
        reverse(name),
        urlencode(data),
        content_type='application/x-www-form-urlencoded',
    )


@pytest.mark.django_db
class TestPaymePayments:
    @pytest.fixture(autouse=True)
    def _payme_settings(self):
        with override_settings(**PAYME_SETTINGS):
            yield

    def test_initialization_is_idempotent_and_provider_hosted(self, payment_user, online_order):
        client = APIClient()
        client.force_authenticate(user=payment_user)
        url = reverse('payment-initialize', args=[online_order.id])
        first = client.post(url, {'provider': 'payme', 'idempotency_key': 'cart-1'}, format='json')
        second = client.post(url, {'provider': 'payme', 'idempotency_key': 'cart-1'}, format='json')
        assert first.status_code == 201
        assert second.status_code == 200
        assert first.data['id'] == second.data['id']
        assert first.data['amount'] == '126500.00'
        assert first.data['checkout_url'].startswith('https://checkout.paycom.uz/')
        assert PaymentAttempt.objects.count() == 1

    def test_different_retry_key_reuses_the_active_attempt(self, online_order):
        first, created = initialize_payment(
            online_order,
            provider_name='payme',
            idempotency_key='first-tab',
        )
        second, second_created = initialize_payment(
            online_order,
            provider_name='payme',
            idempotency_key='second-tab',
        )

        assert created is True
        assert second_created is False
        assert second.pk == first.pk
        assert PaymentAttempt.objects.filter(order=online_order).count() == 1

    def test_invalid_and_unauthorized_orders(self, payment_user, online_order):
        stranger = User.objects.create_user(
            username='stranger', email='stranger@example.com', password='safe-password'
        )
        client = APIClient()
        client.force_authenticate(user=stranger)
        assert (
            client.post(
                reverse('payment-initialize', args=[online_order.id]),
                {'provider': 'payme'},
                format='json',
            ).status_code
            == 404
        )
        assert (
            client.post(
                reverse('payment-initialize', args=[99999]),
                {'provider': 'payme'},
                format='json',
            ).status_code
            == 404
        )

    def test_verified_webhook_marks_paid_and_duplicate_is_safe(self, payment_user, online_order):
        payment, _ = initialize_payment(online_order, provider_name='payme', idempotency_key='one')
        client = APIClient()
        amount = int(payment.amount * 100)
        account = {'payment_id': str(payment.public_id)}
        assert payme_authenticated(_payme_auth())
        checked = _payme_post(
            client, 'CheckPerformTransaction', {'amount': amount, 'account': account}
        )
        assert 'result' in checked.data, checked.data
        assert checked.data['result']['allow']
        transaction_id = 'a' * 24
        create = _payme_post(
            client,
            'CreateTransaction',
            {
                'id': transaction_id,
                'time': int(time.time() * 1000),
                'amount': amount,
                'account': account,
            },
        )
        assert create.data['result']['state'] == 1
        paid = _payme_post(client, 'PerformTransaction', {'id': transaction_id})
        duplicate = _payme_post(client, 'PerformTransaction', {'id': transaction_id})
        assert paid.data['result']['state'] == 2
        assert duplicate.data['result']['perform_time'] == paid.data['result']['perform_time']
        online_order.refresh_from_db()
        assert online_order.payment_status == Order.PaymentStatus.PAID
        assert (
            PaymentEvent.objects.filter(
                payment=payment, event_type='payme_perform_transaction'
            ).count()
            == 1
        )

    def test_invalid_auth_and_wrong_amount_are_rejected(self, online_order):
        payment, _ = initialize_payment(online_order, provider_name='payme', idempotency_key='two')
        client = APIClient()
        account = {'payment_id': str(payment.public_id)}
        bad_auth = _payme_post(
            client, 'CheckPerformTransaction', {'amount': 1, 'account': account}, auth='Basic bad'
        )
        wrong_amount = _payme_post(
            client, 'CheckPerformTransaction', {'amount': 1, 'account': account}
        )
        assert bad_auth.data['error']['code'] == -32504
        assert wrong_amount.data['error']['code'] == -31001

    @override_settings(PAYME_SECRET_KEY='')
    def test_unconfigured_callback_rejects_empty_secret_authentication(self):
        response = _payme_post(
            APIClient(),
            'CheckPerformTransaction',
            {'amount': 100, 'account': {'payment_id': 'not-a-uuid'}},
            auth=_payme_auth_with_secret(''),
        )
        assert response.data['error']['code'] == -32504

    def test_malformed_payment_identifier_is_a_protocol_error(self):
        response = _payme_post(
            APIClient(),
            'CheckPerformTransaction',
            {'amount': 100, 'account': {'payment_id': 'not-a-uuid'}},
        )
        assert response.data['error']['code'] == -31050

    def test_failed_attempt_cannot_be_recreated_by_a_delayed_payme_callback(self, online_order):
        payment, _ = initialize_payment(online_order, provider_name='payme', idempotency_key='old')
        payment.status = PaymentAttempt.Status.FAILED
        payment.save(update_fields=('status',))
        params = {
            'id': 'f' * 24,
            'time': int(time.time() * 1000),
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        }
        client = APIClient()
        check = _payme_post(client, 'CheckPerformTransaction', params)
        create = _payme_post(client, 'CreateTransaction', params)
        assert check.data['error']['code'] == -31008
        assert create.data['error']['code'] == -31008
        payment.refresh_from_db()
        assert payment.external_payment_id == ''

    def test_provider_cancellation_keeps_reservation_and_allows_retry(self, online_order):
        product = Product.objects.create(
            name='Reserved roses', description='Roses', price='5.00', stock=8
        )
        OrderItem.objects.create(
            order=online_order,
            product=product,
            product_name=product.name,
            product_price=product.price,
            quantity=2,
        )
        payment, _ = initialize_payment(
            online_order, provider_name='payme', idempotency_key='cancel'
        )
        transaction_id = 'b' * 24
        params = {
            'id': transaction_id,
            'time': int(time.time() * 1000),
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        }
        client = APIClient()
        _payme_post(client, 'CreateTransaction', params)
        first = _payme_post(client, 'CancelTransaction', {'id': transaction_id, 'reason': 3})
        second = _payme_post(client, 'CancelTransaction', {'id': transaction_id, 'reason': 3})
        product.refresh_from_db()
        online_order.refresh_from_db()
        assert first.data['result']['state'] == -1
        assert second.data['result']['state'] == -1
        assert product.stock == 8
        assert online_order.status == Order.Status.PENDING
        assert online_order.payment_status == Order.PaymentStatus.FAILED

        retry, created = initialize_payment(
            online_order,
            provider_name='payme',
            idempotency_key='retry-after-cancel',
        )
        assert created is True
        assert retry.pk != payment.pk


@pytest.mark.django_db
class TestClickPayments:
    @pytest.fixture(autouse=True)
    def _click_settings(self):
        with override_settings(**CLICK_SETTINGS):
            yield

    def test_prepare_complete_signature_amount_and_duplicates(self, online_order):
        payment, _ = initialize_payment(
            online_order, provider_name='click', idempotency_key='click-one'
        )
        client = APIClient()
        prepare = {
            'click_trans_id': '901',
            'service_id': '12345',
            'click_paydoc_id': '801',
            'merchant_trans_id': str(payment.public_id),
            'amount': f'{payment.amount:.2f}',
            'action': '0',
            'error': '0',
            'error_note': 'Success',
            'sign_time': '2026-09-09 12:00:00',
        }
        prepare['sign_string'] = _click_sign(prepare)
        prepared = _click_post(client, 'click-prepare', prepare)
        assert prepared.data['error'] == 0
        complete = {**prepare, 'action': '1', 'merchant_prepare_id': str(payment.id)}
        complete['sign_string'] = _click_sign(complete)
        completed = _click_post(client, 'click-complete', complete)
        duplicate = _click_post(client, 'click-complete', complete)
        assert completed.data['error'] == 0
        assert duplicate.data['error'] == -4
        online_order.refresh_from_db()
        assert online_order.payment_status == Order.PaymentStatus.PAID

    def test_invalid_signature_and_wrong_amount(self, online_order):
        payment, _ = initialize_payment(
            online_order, provider_name='click', idempotency_key='click-two'
        )
        data = {
            'click_trans_id': '902',
            'service_id': '12345',
            'click_paydoc_id': '802',
            'merchant_trans_id': str(payment.public_id),
            'amount': '1.00',
            'action': '0',
            'error': '0',
            'error_note': 'Success',
            'sign_time': '2026-09-09 12:00:00',
        }
        data['sign_string'] = 'attacker-signature'
        assert _click_post(APIClient(), 'click-prepare', data).data['error'] == -1
        data['sign_string'] = _click_sign(data)
        assert _click_post(APIClient(), 'click-prepare', data).data['error'] == -2

    def test_signed_malformed_payment_identifier_is_rejected_safely(self):
        data = {
            'click_trans_id': '903',
            'service_id': '12345',
            'click_paydoc_id': '803',
            'merchant_trans_id': 'not-a-uuid',
            'amount': '1000.00',
            'action': '0',
            'error': '0',
            'error_note': 'Success',
            'sign_time': '2026-09-09 12:00:00',
        }
        data['sign_string'] = _click_sign(data)
        assert _click_post(APIClient(), 'click-prepare', data).data['error'] == -5

    @override_settings(CLICK_SECRET_KEY='')
    def test_unconfigured_callback_rejects_empty_secret_signature(self):
        data = {
            'click_trans_id': '904',
            'service_id': '12345',
            'click_paydoc_id': '804',
            'merchant_trans_id': 'not-a-uuid',
            'amount': '1000.00',
            'action': '0',
            'error': '0',
            'error_note': 'Success',
            'sign_time': '2026-09-09 12:00:00',
        }
        signature_parts = [
            data['click_trans_id'],
            data['service_id'],
            '',
            data['merchant_trans_id'],
            data['amount'],
            data['action'],
            data['sign_time'],
        ]
        data['sign_string'] = hashlib.md5(''.join(signature_parts).encode()).hexdigest()
        assert _click_post(APIClient(), 'click-prepare', data).data['error'] == -8


@pytest.mark.django_db
def test_real_provider_status_cannot_be_manually_overridden(payment_user, online_order):
    client = APIClient()
    payment_user.is_staff = True
    payment_user.save(update_fields=('is_staff',))
    payment_user.user_permissions.add(
        Permission.objects.get(content_type__app_label='orders', codename='change_order')
    )
    client.force_authenticate(user=payment_user)
    response = client.patch(
        reverse('order-payment-status-update', args=[online_order.id]),
        {'payment_status': 'paid', 'reason': 'not allowed'},
        format='json',
    )
    assert response.status_code == 400


@pytest.mark.django_db
@override_settings(PAYMENT_PROVIDER='test', PAYMENT_TEST_MODE_ENABLED=False)
def test_test_provider_never_appears_as_production_capability():
    assert [method['id'] for method in available_payment_methods()] == ['cash']


@pytest.mark.django_db
@override_settings(PAYMENT_UZS_PER_PRICE_UNIT='12750.5')
def test_payment_capabilities_publish_the_checkout_conversion_rate():
    response = APIClient().get(reverse('payment-methods'))
    assert response.status_code == 200
    assert response.data['uzs_per_price_unit'] == '12750.5'


@pytest.mark.django_db
@override_settings(PAYMENT_PROVIDER='test', PAYMENT_TEST_MODE_ENABLED=True)
def test_checkout_capabilities_expose_cash_and_card_with_clear_labels():
    methods = available_payment_methods()

    assert [(method['id'], method['payment_method']) for method in methods] == [
        ('cash', Order.PaymentMethod.CASH),
        ('test', Order.PaymentMethod.CARD),
    ]
    assert methods[0]['label'] == 'Cash on delivery'
    assert methods[1]['label'] == 'Pay by card'


@pytest.mark.django_db
def test_admin_action_marks_only_unpaid_cash_orders_paid(payment_user, rf):
    payment_user.is_staff = True
    payment_user.save(update_fields=('is_staff',))
    cash_order = Order.objects.create(
        user=payment_user,
        total_price='25.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
    )
    card_order = Order.objects.create(
        user=payment_user,
        total_price='30.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CARD,
        payment_status=Order.PaymentStatus.PENDING,
    )
    request = rf.post('/admin/orders/order/')
    request.user = payment_user
    request.session = {}
    request._messages = FallbackStorage(request)

    order_admin = OrderAdmin(Order, AdminSite())
    assert order_admin.has_delete_permission(request, cash_order) is False
    order_admin.mark_cash_paid(
        request,
        Order.objects.filter(pk__in=(cash_order.pk, card_order.pk)),
    )

    cash_order.refresh_from_db()
    card_order.refresh_from_db()
    assert cash_order.payment_status == Order.PaymentStatus.PAID
    assert cash_order.payment_provider == 'cash'
    assert cash_order.paid_at is not None
    assert card_order.payment_status == Order.PaymentStatus.PENDING
    event = PaymentEvent.objects.get(payment__order=cash_order)
    assert event.source == PaymentEvent.Source.ADMIN
    assert event.actor == payment_user


@pytest.mark.django_db
def test_illegal_payment_transition_is_rejected(online_order):
    payment = PaymentAttempt.objects.create(
        order=online_order,
        provider='payme',
        amount='1000.00',
        status=PaymentAttempt.Status.PAID,
        idempotency_key='transition',
    )
    with pytest.raises(ValidationError):
        transition_payment(
            payment,
            PaymentAttempt.Status.FAILED,
            source=PaymentEvent.Source.SYSTEM,
            event_type='invalid',
        )


@pytest.mark.django_db
def test_second_payment_attempt_cannot_mark_an_already_paid_order_paid(online_order):
    first = PaymentAttempt.objects.create(
        order=online_order,
        provider='payme',
        amount='1000.00',
        status=PaymentAttempt.Status.PENDING,
        idempotency_key='first-payment',
    )
    second = PaymentAttempt.objects.create(
        order=online_order,
        provider='payme',
        amount='1000.00',
        status=PaymentAttempt.Status.PENDING,
        idempotency_key='legacy-second-payment',
    )
    transition_payment(
        first,
        PaymentAttempt.Status.PAID,
        source=PaymentEvent.Source.PROVIDER,
        event_type='first-paid',
    )

    with pytest.raises(ValidationError, match='already has a paid payment'):
        transition_payment(
            second,
            PaymentAttempt.Status.PAID,
            source=PaymentEvent.Source.PROVIDER,
            event_type='second-paid',
        )


@pytest.mark.django_db
def test_order_cannot_be_cancelled_while_provider_confirmation_is_in_progress(online_order):
    PaymentAttempt.objects.create(
        order=online_order,
        provider='payme',
        amount='1000.00',
        status=PaymentAttempt.Status.PROCESSING,
        external_payment_id='provider-transaction-1',
        idempotency_key='processing-payment',
    )

    with pytest.raises(ValidationError, match='confirmation is in progress'):
        cancel_unpaid_order(online_order)

    online_order.refresh_from_db()
    assert online_order.status == Order.Status.PENDING
    assert online_order.inventory_released_at is None


@pytest.mark.django_db
@override_settings(PAYMENT_RESERVATION_TTL_MINUTES=60)
def test_expired_payment_reservation_releases_stock_once(online_order):
    product = Product.objects.create(
        name='Reserved bouquet',
        description='Reserved inventory',
        price='10.00',
        stock=2,
    )
    OrderItem.objects.create(
        order=online_order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=3,
    )
    payment = PaymentAttempt.objects.create(
        order=online_order,
        provider='payme',
        amount='1000.00',
        status=PaymentAttempt.Status.PENDING,
        idempotency_key='abandoned-payment',
    )
    Order.objects.filter(pk=online_order.pk).update(updated_at=timezone.now() - timedelta(hours=2))

    assert expire_unpaid_orders() == 1
    assert expire_unpaid_orders() == 0

    online_order.refresh_from_db()
    product.refresh_from_db()
    payment.refresh_from_db()
    assert online_order.status == Order.Status.CANCELLED
    assert online_order.inventory_released_at is not None
    assert product.stock == 5
    assert payment.status == PaymentAttempt.Status.CANCELLED


@pytest.mark.django_db
@pytest.mark.parametrize('released_inventory', (False, True))
def test_cancelled_cash_order_cannot_be_marked_paid(payment_user, released_inventory):
    order = Order.objects.create(
        user=payment_user,
        total_price='25.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        status=Order.Status.CANCELLED,
        inventory_released_at=timezone.now() if released_inventory else None,
    )

    with pytest.raises(ValidationError):
        update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')

    order.refresh_from_db()
    assert order.payment_status == Order.PaymentStatus.UNPAID
    assert order.paid_at is None
    assert not PaymentAttempt.objects.filter(order=order).exists()


@pytest.mark.django_db
def test_paid_cancelled_cash_order_can_be_refunded_but_not_paid_again(payment_user):
    order = Order.objects.create(
        user=payment_user,
        total_price='25.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
    )
    update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')
    order.status = Order.Status.CANCELLED
    order.save(update_fields=('status', 'updated_at'))

    refunded = update_payment_status(
        order,
        Order.PaymentStatus.REFUNDED,
        reason='Cash returned to the customer.',
    )
    assert refunded.payment_status == Order.PaymentStatus.REFUNDED
    # Paid, refunded, and the marker that the customer's refund notice was scheduled.
    history = ['manual_cash_adjustment', 'manual_cash_adjustment', REFUND_NOTICE_EVENT]
    events = PaymentEvent.objects.filter(payment__order=order).order_by('pk')
    assert list(events.values_list('event_type', flat=True)) == history

    with pytest.raises(ValidationError):
        update_payment_status(order, Order.PaymentStatus.PAID, reason='Repeated collection.')

    order.refresh_from_db()
    assert order.payment_status == Order.PaymentStatus.REFUNDED
    assert list(events.values_list('event_type', flat=True)) == history


@pytest.mark.django_db
def test_delivered_cash_order_can_be_marked_paid_once(payment_user):
    order = Order.objects.create(
        user=payment_user,
        total_price='25.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CASH,
        status=Order.Status.DELIVERED,
    )

    paid = update_payment_status(order, Order.PaymentStatus.PAID, reason='Courier collected cash.')
    assert paid.payment_status == Order.PaymentStatus.PAID

    with pytest.raises(ValidationError):
        update_payment_status(order, Order.PaymentStatus.PAID, reason='Duplicate entry.')
    assert PaymentEvent.objects.filter(payment__order=order).count() == 1


@pytest.mark.django_db
@override_settings(**PAYME_SETTINGS)
@pytest.mark.parametrize('amount', (12650000.1, '12650000', True, None, -1))
def test_payme_amount_cannot_be_coerced_or_truncated(online_order, amount):
    payment, _ = initialize_payment(online_order, provider_name='payme')
    response = _payme_post(
        APIClient(),
        'CheckPerformTransaction',
        {
            'account': {'payment_id': str(payment.public_id)},
            'amount': amount,
        },
    )
    assert response.status_code == 200
    assert response.data['error']['code'] == -31001
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.PENDING


@pytest.mark.django_db
@override_settings(**PAYME_SETTINGS)
@pytest.mark.parametrize('method, params', (([], {}), ({}, {}), ('CreateTransaction', [])))
def test_payme_malformed_requests_return_protocol_errors(method, params):
    response = _payme_post(APIClient(), method, params)
    assert response.status_code == 200
    assert response.data['error']['code'] == -32600
