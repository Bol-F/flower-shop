"""Order notifications are sent only after the checkout transaction commits."""

import logging
from datetime import timedelta
from unittest.mock import Mock, patch

import pytest
from django.core import mail
from django.db import connection, transaction
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.products.models import Product
from apps.users.models import User

from .models import NotificationLog, Order
from .notification_services import notify_order_created, notify_order_status_changed_on_commit
from .services import create_order_from_cart


@pytest.fixture
def email_enabled(settings):
    settings.NOTIFICATIONS_ENABLED = True
    settings.EMAIL_NOTIFICATIONS_ENABLED = True
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = False
    settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
    settings.EMAIL_HOST = 'smtp.example.test'
    settings.EMAIL_HOST_USER = 'orders@example.test'
    settings.EMAIL_HOST_PASSWORD = 'not-a-real-password'
    settings.DEFAULT_FROM_EMAIL = 'orders@example.test'


@pytest.fixture
def shopper(db):
    user = User.objects.create_user('notify-shopper', 'notify-shopper@example.test', 'pw')
    product = Product.objects.create(name='Notify roses', price='20.00', stock=5)
    cart = Cart.objects.create(user=user)
    CartItem.objects.create(cart=cart, product=product, quantity=2)
    client = APIClient()
    client.force_authenticate(user)
    return client, user, product


def checkout_payload(**overrides):
    payload = {
        'delivery_address': 'Amir Temur 1',
        'phone': '+998901234567',
        'delivery_date': (timezone.localdate() + timedelta(days=2)).isoformat(),
        'payment_method': Order.PaymentMethod.CASH,
    }
    payload.update(overrides)
    return payload


def checkout(user):
    return create_order_from_cart(
        user=user,
        shipping_address='Amir Temur 1',
        phone='+998901234567',
        delivery_address='Amir Temur 1',
        delivery_date=timezone.localdate() + timedelta(days=2),
        delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
        recipient_name='Recipient',
        recipient_phone='+998901234567',
    )


def test_order_created_notification_is_deferred_until_commit(
    shopper, email_enabled, django_capture_on_commit_callbacks
):
    client, user, _ = shopper

    with django_capture_on_commit_callbacks() as callbacks:
        response = client.post(reverse('order-create'), checkout_payload(), format='json')
        assert response.status_code == 201, response.data
        # Still inside the request's transaction: nothing may have been sent.
        assert not NotificationLog.objects.exists()
        assert mail.outbox == []

    assert callbacks
    for callback in callbacks:
        callback()

    logs = NotificationLog.objects.filter(
        related_order_id=response.data['id'], event_type=NotificationLog.Event.ORDER_CREATED
    )
    assert {(log.channel, log.status) for log in logs} == {
        (NotificationLog.Channel.CONSOLE, NotificationLog.Status.SENT),
        (NotificationLog.Channel.EMAIL, NotificationLog.Status.SENT),
        (NotificationLog.Channel.TELEGRAM, NotificationLog.Status.SKIPPED),
    }
    assert [message.to for message in mail.outbox] == [[user.email]]
    assert f'order #{response.data["id"]}' in mail.outbox[0].subject


@pytest.mark.django_db(transaction=True)
def test_rolled_back_checkout_sends_no_notification(shopper, email_enabled):
    _, user, product = shopper

    with pytest.raises(RuntimeError):
        with transaction.atomic():
            checkout(user)
            raise RuntimeError('serialization failed after checkout')

    assert not Order.objects.exists()
    assert not NotificationLog.objects.exists()
    assert mail.outbox == []
    product.refresh_from_db()
    assert product.stock == 5


@pytest.mark.django_db(transaction=True)
def test_notification_runs_after_commit_outside_the_transaction(shopper, email_enabled):
    client, user, _ = shopper
    seen = {}

    def record(payload):
        seen['in_atomic_block'] = connection.in_atomic_block
        # Visible through autocommit reads, so the checkout already committed.
        seen['order_committed'] = Order.objects.filter(pk=payload.related_order.pk).exists()
        seen['cart_empty'] = not CartItem.objects.filter(cart__user=user).exists()
        return []

    with patch('apps.orders.notification_services.send_notification', side_effect=record):
        response = client.post(reverse('order-create'), checkout_payload(), format='json')

    assert response.status_code == 201, response.data
    assert seen == {'in_atomic_block': False, 'order_committed': True, 'cart_empty': True}


@pytest.mark.django_db(transaction=True)
def test_failing_notifier_leaves_the_order_committed(shopper, email_enabled, caplog):
    client, user, product = shopper

    with (
        patch(
            'apps.orders.notification_services.send_notification',
            side_effect=RuntimeError('notification backend exploded'),
        ),
        caplog.at_level(logging.ERROR, logger='apps.orders.notification_services'),
    ):
        response = client.post(reverse('order-create'), checkout_payload(), format='json')

    assert response.status_code == 201, response.data
    order = Order.objects.get(pk=response.data['id'])
    assert order.user == user
    product.refresh_from_db()
    assert product.stock == 3
    assert not CartItem.objects.filter(cart__user=user).exists()
    assert f'order_id={order.pk}' in caplog.text
    assert 'notification backend exploded' in caplog.text


@pytest.mark.django_db(transaction=True)
def test_smtp_failure_after_commit_is_logged_and_order_kept(shopper, email_enabled):
    client, _, _ = shopper

    with patch(
        'apps.orders.notification_services.send_mail',
        side_effect=OSError('SMTP relay unavailable'),
    ):
        response = client.post(reverse('order-create'), checkout_payload(), format='json')

    assert response.status_code == 201, response.data
    email_log = NotificationLog.objects.get(
        related_order_id=response.data['id'],
        event_type=NotificationLog.Event.ORDER_CREATED,
        channel=NotificationLog.Channel.EMAIL,
    )
    assert email_log.status == NotificationLog.Status.FAILED
    assert 'SMTP relay unavailable' in email_log.error_message
    assert Order.objects.filter(pk=response.data['id']).exists()


def test_email_uses_a_bounded_smtp_timeout(shopper, email_enabled, settings):
    settings.EMAIL_TIMEOUT = None
    _, user, _ = shopper
    order = Order.objects.create(
        user=user, total_price='10.00', shipping_address='Street', phone='+998901234567'
    )

    with (
        patch('apps.orders.notification_services.get_connection') as get_connection,
        patch('apps.orders.notification_services.send_mail', return_value=1) as send_mail,
    ):
        notify_order_created(order)

    assert get_connection.call_args.kwargs['timeout'] == 10
    assert send_mail.call_args.kwargs['connection'] is get_connection.return_value

    settings.EMAIL_TIMEOUT = 4
    with (
        patch('apps.orders.notification_services.get_connection') as get_connection,
        patch('apps.orders.notification_services.send_mail', return_value=1),
    ):
        notify_order_created(order)

    assert get_connection.call_args.kwargs['timeout'] == 4


def test_status_notification_describes_the_committed_transition(
    shopper, settings, django_capture_on_commit_callbacks
):
    settings.NOTIFICATIONS_ENABLED = True
    settings.EMAIL_NOTIFICATIONS_ENABLED = False
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = True
    settings.TELEGRAM_BOT_TOKEN = 'fake-token'
    settings.TELEGRAM_ADMIN_CHAT_ID = '123'
    _, user, _ = shopper
    order = Order.objects.create(
        user=user,
        total_price='10.00',
        shipping_address='Street',
        phone='+998901234567',
        status=Order.Status.CONFIRMED,
    )
    response = Mock(status_code=200, text='{"ok": true}')
    response.json.return_value = {'ok': True}

    with django_capture_on_commit_callbacks() as callbacks:
        notify_order_status_changed_on_commit(order)
        cancelled = Order.objects.create(
            user=user,
            total_price='10.00',
            shipping_address='Street',
            phone='+998901234567',
            status=Order.Status.CANCELLED,
        )
        notify_order_status_changed_on_commit(cancelled)  # No event for cancellation.
        assert not NotificationLog.objects.exists()
    # A later stage committed before the callback ran.
    Order.objects.filter(pk=order.pk).update(status=Order.Status.PREPARING)

    assert len(callbacks) == 1
    with patch('apps.orders.notification_services.requests.post', return_value=response):
        callbacks[0]()

    logs = NotificationLog.objects.filter(related_order=order)
    assert {log.event_type for log in logs} == {NotificationLog.Event.ORDER_CONFIRMED}
    telegram = logs.get(channel=NotificationLog.Channel.TELEGRAM)
    assert telegram.status == NotificationLog.Status.SENT
    assert '(Confirmed,' in telegram.message
    order.refresh_from_db()
    assert order.status == Order.Status.PREPARING
