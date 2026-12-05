"""Customers hear about refunds once, after the refund commits, without personal data in logs."""

import logging
import time
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.core import mail
from django.db import transaction

from apps.products.models import Product
from apps.users.models import User

from .models import NotificationLog, Order, OrderItem, PaymentAttempt, PaymentEvent
from .notification_services import deliver_order_notification
from .payment_webhooks import handle_payme_request
from .payments import (
    REFUND_NOTICE_EVENT,
    initialize_payment,
    settle_refunded_order,
    update_payment_status,
)

E = NotificationLog.Event
C = NotificationLog.Channel
ST = NotificationLog.Status
CUSTOMER_EMAIL = 'refund-customer@example.test'
CUSTOMER_PHONE = '+998901112233'
DELIVERY_ADDRESS = 'Refund Street 7, Tashkent'
RECIPIENT = 'Refund Recipient'


@pytest.fixture
def email_enabled(settings):
    settings.PAYMENT_PROVIDER = 'payme'
    settings.PAYME_MERCHANT_ID = 'merchant-id'
    settings.PAYME_LOGIN = 'Paycom'
    settings.PAYME_SECRET_KEY = 'payme-secret'
    settings.NOTIFICATIONS_ENABLED = True
    settings.NOTIFICATIONS_ASYNC = False
    settings.EMAIL_NOTIFICATIONS_ENABLED = True
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = False
    settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
    settings.EMAIL_HOST = 'smtp.example.test'
    settings.EMAIL_HOST_USER = 'orders@example.test'
    settings.EMAIL_HOST_PASSWORD = 'not-a-real-password'
    settings.DEFAULT_FROM_EMAIL = 'orders@example.test'


def reserved_order(*, payment_method=Order.PaymentMethod.ONLINE, email=CUSTOMER_EMAIL):
    user = User.objects.create_user(username=email.split('@')[0], email=email)
    product = Product.objects.create(name='Refund roses', price='5.00', stock=8)
    cash = payment_method == Order.PaymentMethod.CASH
    order = Order.objects.create(
        user=user,
        total_price=Decimal('10.00'),
        shipping_address=DELIVERY_ADDRESS,
        delivery_address=DELIVERY_ADDRESS,
        phone=CUSTOMER_PHONE,
        recipient_name=RECIPIENT,
        recipient_phone=CUSTOMER_PHONE,
        payment_method=payment_method,
        payment_status=Order.PaymentStatus.UNPAID if cash else Order.PaymentStatus.PENDING,
        payment_provider='cash' if cash else 'payme',
    )
    OrderItem.objects.create(
        order=order, product=product, product_name=product.name, product_price='5.00', quantity=2
    )
    return order


def payme(method, params):
    return handle_payme_request({'id': 1, 'method': method, 'params': params})


def paid_payme_order(transaction_id='b' * 24):
    order = reserved_order()
    payment, _ = initialize_payment(order, provider_name='payme', idempotency_key='first')
    created = payme(
        'CreateTransaction',
        {
            'id': transaction_id,
            'time': int(time.time() * 1000),
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        },
    )
    assert created['result']['state'] == 1, created
    performed = payme('PerformTransaction', {'id': transaction_id})
    assert performed['result']['state'] == 2, performed
    return order, PaymentAttempt.objects.get(pk=payment.pk)


def refund(transaction_id='b' * 24, reason=5):
    return payme('CancelTransaction', {'id': transaction_id, 'reason': reason})


def refund_logs(order):
    return NotificationLog.objects.filter(related_order=order, event_type=E.PAYMENT_REFUNDED)


@pytest.mark.django_db
def test_payme_refund_notifies_the_customer_after_commit(
    email_enabled, django_capture_on_commit_callbacks
):
    order, _ = paid_payme_order()

    with django_capture_on_commit_callbacks() as callbacks:
        assert refund()['result']['state'] == -2
        assert not refund_logs(order).exists()
        assert mail.outbox == []
    for callback in callbacks:
        callback()

    assert {(log.channel, log.status) for log in refund_logs(order)} == {
        (C.CONSOLE, ST.SENT),
        (C.EMAIL, ST.SENT),
    }
    assert [message.to for message in mail.outbox] == [[CUSTOMER_EMAIL]]
    email = mail.outbox[0]
    assert email.subject == f'Bloom & Petal: Refund for order #{order.pk}'
    assert 'has been refunded' in email.body
    assert 'Order status: Cancelled' in email.body
    assert 'Payment status: Refunded' in email.body
    # The refund is its own event, not a duplicate "payment" notice.
    assert set(
        NotificationLog.objects.filter(related_order=order).values_list('event_type', flat=True)
    ) == {E.PAYMENT_REFUNDED}


@pytest.mark.django_db
def test_repeated_refund_callbacks_and_settlements_notify_once(
    email_enabled, django_capture_on_commit_callbacks
):
    order, payment = paid_payme_order()

    with django_capture_on_commit_callbacks() as callbacks:
        refund()
        refund()
        refund(reason=3)
        settle_refunded_order(order, payment=payment)
    for callback in callbacks:
        callback()

    assert refund_logs(order).filter(channel=C.CONSOLE).count() == 1
    assert len(mail.outbox) == 1
    assert PaymentEvent.objects.filter(payment=payment, event_type=REFUND_NOTICE_EVENT).count() == 1


@pytest.mark.django_db
def test_recorded_cash_refund_notifies_the_customer(
    email_enabled, django_capture_on_commit_callbacks
):
    order = reserved_order(payment_method=Order.PaymentMethod.CASH)
    staff = User.objects.create_user(username='refund-cashier', email='cashier@example.test')
    update_payment_status(order, Order.PaymentStatus.PAID, actor=staff, reason='Cash collected.')

    with django_capture_on_commit_callbacks(execute=True):
        update_payment_status(
            order, Order.PaymentStatus.REFUNDED, actor=staff, reason='Cash returned.'
        )

    assert {(log.channel, log.status) for log in refund_logs(order)} == {
        (C.CONSOLE, ST.SENT),
        (C.EMAIL, ST.SENT),
    }
    assert [message.to for message in mail.outbox] == [[CUSTOMER_EMAIL]]


@pytest.mark.django_db
def test_disabled_notifications_record_a_skipped_refund_notice(
    email_enabled, settings, django_capture_on_commit_callbacks
):
    settings.NOTIFICATIONS_ENABLED = False
    order, _ = paid_payme_order()

    with django_capture_on_commit_callbacks(execute=True):
        refund()

    assert [(log.channel, log.status) for log in refund_logs(order)] == [(C.CONSOLE, ST.SKIPPED)]
    assert mail.outbox == []


@pytest.mark.django_db
def test_refund_notice_is_not_sent_for_an_order_that_is_not_refunded(email_enabled):
    order = reserved_order(payment_method=Order.PaymentMethod.CASH)

    deliver_order_notification(order.pk, E.PAYMENT_REFUNDED)

    assert not refund_logs(order).exists()
    assert mail.outbox == []


@pytest.mark.django_db(transaction=True)
def test_rolled_back_refund_notifies_nobody_and_a_later_refund_still_does(email_enabled):
    order = reserved_order(payment_method=Order.PaymentMethod.CASH)
    update_payment_status(order, Order.PaymentStatus.PAID, reason='Cash collected.')

    with pytest.raises(RuntimeError), transaction.atomic():
        update_payment_status(order, Order.PaymentStatus.REFUNDED, reason='Cash returned.')
        raise RuntimeError('a later step of the same transaction failed')

    assert not refund_logs(order).exists()
    assert mail.outbox == []
    assert not PaymentEvent.objects.filter(event_type=REFUND_NOTICE_EVENT).exists()

    update_payment_status(order, Order.PaymentStatus.REFUNDED, reason='Cash returned.')

    assert refund_logs(order).filter(channel=C.CONSOLE, status=ST.SENT).count() == 1
    assert len(mail.outbox) == 1


@pytest.mark.django_db
def test_refund_notification_logs_no_personal_data(
    email_enabled, caplog, django_capture_on_commit_callbacks
):
    order, _ = paid_payme_order()

    with caplog.at_level(logging.DEBUG, logger='apps.orders'):
        with django_capture_on_commit_callbacks(execute=True):
            refund()

    assert f'order_id={order.pk}' in caplog.text
    for personal in (CUSTOMER_EMAIL, CUSTOMER_PHONE, DELIVERY_ADDRESS, RECIPIENT):
        assert personal not in caplog.text


@pytest.mark.django_db(transaction=True)
def test_failing_payment_notifier_does_not_turn_a_committed_payme_call_into_an_error(
    email_enabled,
):
    order = reserved_order()
    payment, _ = initialize_payment(order, provider_name='payme', idempotency_key='first')
    payme(
        'CreateTransaction',
        {
            'id': 'c' * 24,
            'time': int(time.time() * 1000),
            'amount': int(payment.amount * 100),
            'account': {'payment_id': str(payment.public_id)},
        },
    )

    with patch(
        'apps.orders.notification_services.send_notification',
        side_effect=RuntimeError('notification backend exploded'),
    ):
        performed = payme('PerformTransaction', {'id': 'c' * 24})

    # Payme must see the committed result, not a merchant error it would retry.
    assert performed['result']['state'] == 2, performed
    order.refresh_from_db()
    assert order.payment_status == Order.PaymentStatus.PAID
