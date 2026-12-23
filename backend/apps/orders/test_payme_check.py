"""How Payme's check call refuses a known payment that cannot be made.

Payme allows only -31001 and the account errors -31050 to -31099 here. An
account error must name the account field and carry a localized text, which
Payme shows to the payer.
"""

import time
from datetime import timedelta
from decimal import Decimal

import pytest
from django.test import override_settings
from django.utils import timezone, translation
from rest_framework.test import APIClient

from apps.users.models import User

from .business_day import business_today
from .models import Order, PaymentAttempt, PaymentEvent
from .payment_webhooks import handle_payme_request
from .payments import initialize_payment
from .test_payments import PAYME_SETTINGS, _payme_post

OrderPayment = Order.PaymentStatus
Attempt = PaymentAttempt.Status

CANCELLED = {
    'en': 'Cancelled orders cannot be paid.',
    'ru': 'Отменённый заказ нельзя оплатить.',
    'uz': 'Bekor qilingan buyurtmani to‘lab bo‘lmaydi.',
}
RELEASED = {
    'en': 'This order reservation has expired.',
    'ru': 'Срок резерва для этого заказа истёк.',
    'uz': 'Bu buyurtma uchun band qilish muddati tugagan.',
}
PAID = {
    'en': 'This order is already paid.',
    'ru': 'Этот заказ уже оплачен.',
    'uz': 'Bu buyurtma allaqachon to‘langan.',
}
REFUNDED = {
    'en': 'A refunded order cannot be paid again.',
    'ru': 'Заказ, по которому деньги возвращены, нельзя оплатить повторно.',
    'uz': 'Puli qaytarilgan buyurtmani qayta to‘lab bo‘lmaydi.',
}
WINDOW_ENDED = {
    'en': 'The delivery window for this order has ended.',
    'ru': 'Время доставки этого заказа уже прошло.',
    'uz': 'Bu buyurtmaning yetkazish vaqti o‘tib ketgan.',
}
LINK_CLOSED = {
    'en': (
        'This payment link is no longer active. Open your order in the shop and start '
        'the payment again.'
    ),
    'ru': (
        'Эта ссылка на оплату больше не действует. Откройте заказ на сайте магазина '
        'и начните оплату заново.'
    ),
    'uz': (
        'Bu to‘lov havolasi endi ishlamaydi. Do‘kon saytida buyurtmangizni ochib, '
        'to‘lovni qaytadan boshlang.'
    ),
}


@pytest.fixture(autouse=True)
def _payme_settings(db):
    with override_settings(**PAYME_SETTINGS):
        yield


@pytest.fixture
def payment():
    customer = User.objects.create_user('check-payer', 'check-payer@example.test', 'pw')
    order = Order.objects.create(
        user=customer,
        total_price=Decimal('10.00'),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=OrderPayment.PENDING,
        payment_provider='payme',
        delivery_date=business_today() + timedelta(days=1),
        delivery_time_slot=Order.DeliveryTimeSlot.EVENING,
    )
    attempt, _ = initialize_payment(order, provider_name='payme', idempotency_key='check')
    return attempt


def prepare(payment, *, attempt=None, released=False, days_late=0, **order_fields):
    """Put the order and its payment in a state without running the transitions."""
    if released:
        order_fields['inventory_released_at'] = timezone.now()
    if days_late:
        order_fields['delivery_date'] = business_today() - timedelta(days=days_late)
    if order_fields:
        Order.objects.filter(pk=payment.order_id).update(**order_fields)
    if attempt:
        PaymentAttempt.objects.filter(pk=payment.pk).update(status=attempt)


def call(method, payment, **params):
    return _payme_post(
        APIClient(),
        method,
        {
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
            **params,
        },
    ).data


def snapshot(payment):
    return (
        Order.objects.filter(pk=payment.order_id).values().get(),
        PaymentAttempt.objects.filter(pk=payment.pk).values().get(),
        PaymentEvent.objects.count(),
    )


ORDER_REFUSALS = [
    pytest.param({'status': Order.Status.CANCELLED}, CANCELLED, id='cancelled'),
    pytest.param({'released': True}, RELEASED, id='released'),
    pytest.param({'payment_status': OrderPayment.PAID}, PAID, id='paid'),
    pytest.param({'payment_status': OrderPayment.REFUNDED}, REFUNDED, id='refunded'),
    pytest.param({'days_late': 1}, WINDOW_ENDED, id='window-ended'),
]
REFUSALS = [
    *ORDER_REFUSALS,
    pytest.param({'attempt': Attempt.FAILED}, LINK_CLOSED, id='attempt-failed'),
    pytest.param({'attempt': Attempt.CANCELLED}, LINK_CLOSED, id='attempt-cancelled'),
    pytest.param({'attempt': Attempt.REFUNDED}, LINK_CLOSED, id='attempt-refunded'),
]


@pytest.mark.parametrize('state, message', REFUSALS)
def test_check_refuses_with_a_localized_account_error(payment, state, message):
    assert call('CheckPerformTransaction', payment)['result'] == {'allow': True}
    prepare(payment, **state)
    before = snapshot(payment)

    response = call('CheckPerformTransaction', payment)

    assert response == {
        'error': {'code': -31051, 'message': message, 'data': 'payment_id'},
        'id': 1,
    }
    assert snapshot(payment) == before


@pytest.mark.parametrize('state, message', REFUSALS)
def test_create_keeps_its_own_refusal_code(payment, state, message):
    prepare(payment, **state)
    before = snapshot(payment)

    error = call('CreateTransaction', payment, id='c' * 24, time=int(time.time() * 1000))['error']

    assert (error['code'], error['data']) == (-31008, 'id')
    assert snapshot(payment) == before


@pytest.mark.parametrize('state, message', ORDER_REFUSALS)
def test_payer_is_not_sent_back_to_an_order_that_cannot_be_paid(payment, state, message):
    prepare(payment, attempt=Attempt.CANCELLED, **state)

    assert call('CheckPerformTransaction', payment)['error']['message'] == message


def test_wrong_amount_is_reported_before_the_order_state(payment):
    prepare(payment, status=Order.Status.CANCELLED)

    error = call('CheckPerformTransaction', payment, amount=1)['error']

    assert error['code'] == -31001
    assert set(error['message'].values()) == {'Incorrect payment amount.'}


def test_refusal_texts_neither_follow_nor_change_the_active_language(payment):
    prepare(payment, status=Order.Status.CANCELLED)
    params = {
        'amount': int(payment.amount * 100),
        'account': {'payment_id': str(payment.public_id)},
    }

    with translation.override('uz'):
        response = handle_payme_request(
            {'id': 1, 'method': 'CheckPerformTransaction', 'params': params}
        )
        language = translation.get_language()

    assert response['error']['message'] == CANCELLED
    assert language == 'uz'
