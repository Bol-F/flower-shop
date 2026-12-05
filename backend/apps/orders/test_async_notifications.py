"""NOTIFICATIONS_ASYNC queues order notifications to Celery after commit; off by default."""

import logging
import re
import socket
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from apps.users.models import User
from config.settings import base as base_settings

from . import tasks
from .fulfillment import change_order_status
from .models import NotificationLog, Order
from .notification_services import (
    deliver_order_notification,
    notify_order_created_on_commit,
)
from .payments import update_payment_status

E = NotificationLog.Event
BROKER_URL_WITH_PASSWORD = 'redis://:broker-password@broker.internal:6379/0'
# What kombu raises when the broker cannot be reached: the fallback is meant for these.
BROKER_CONNECTION_ERRORS = {'OperationalError', 'ConnectionError'}
FALLBACK_LOG = re.compile(r'Queueing \w+ notification for order_id=\d+ failed \((\w+)\)')


@pytest.fixture
def notifications(settings):
    settings.NOTIFICATIONS_ENABLED = True
    settings.NOTIFICATIONS_ASYNC = False
    settings.EMAIL_NOTIFICATIONS_ENABLED = False
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = False
    return settings


@pytest.fixture
def queued():
    with patch.object(tasks.send_order_notification, 'apply_async') as apply_async:
        yield apply_async


def make_order(username='async-customer', **values):
    customer = User.objects.create_user(username, f'{username}@example.test', 'pw')
    return Order.objects.create(
        user=customer,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street 9',
        phone='+998901234567',
        **values,
    )


def logs(order, event_type):
    return NotificationLog.objects.filter(related_order=order, event_type=event_type)


@pytest.fixture
def publishing_app(monkeypatch):
    """The project's Celery app publishing for real, as in a deployment (tests run eagerly)."""
    app = tasks.send_order_notification.app
    monkeypatch.setitem(app.conf, 'CELERY_TASK_ALWAYS_EAGER', False)
    assert app.conf.task_always_eager is False
    return app


def closed_local_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def test_async_notifications_are_off_by_default():
    assert base_settings.env.scheme['NOTIFICATIONS_ASYNC'] == (bool, False)


@pytest.mark.django_db
def test_sync_mode_sends_in_process_after_commit(
    notifications, queued, django_capture_on_commit_callbacks
):
    order = make_order()

    with django_capture_on_commit_callbacks(execute=True):
        change_order_status(order, Order.Status.CONFIRMED)

    assert logs(order, E.ORDER_CONFIRMED).exists()
    queued.assert_not_called()


@pytest.mark.django_db
def test_async_mode_queues_the_committed_transition_after_commit(
    notifications, queued, django_capture_on_commit_callbacks
):
    notifications.NOTIFICATIONS_ASYNC = True
    order = make_order()

    with django_capture_on_commit_callbacks() as callbacks:
        change_order_status(order, Order.Status.CONFIRMED)
        notify_order_created_on_commit(order)
    queued.assert_not_called()
    for callback in callbacks:
        callback()

    assert [call.kwargs for call in queued.call_args_list] == [
        {
            'args': (order.pk, E.ORDER_CONFIRMED, Order.Status.CONFIRMED),
            'retry': False,
            'ignore_result': True,
        },
        {'args': (order.pk, E.ORDER_CREATED, ''), 'retry': False, 'ignore_result': True},
    ]
    # Nothing is sent in the request; the worker sends it.
    assert not NotificationLog.objects.exists()


@pytest.mark.django_db
def test_async_mode_queues_refund_and_staff_payment_notifications(
    notifications, queued, django_capture_on_commit_callbacks
):
    notifications.NOTIFICATIONS_ASYNC = True
    order = make_order(payment_method=Order.PaymentMethod.CASH)
    staff = User.objects.create_superuser('async-staff', 'async-staff@example.test', 'pw')
    client = APIClient()
    client.force_authenticate(staff)

    with django_capture_on_commit_callbacks(execute=True):
        response = client.patch(
            reverse('order-payment-status-update', args=[order.pk]),
            {'payment_status': Order.PaymentStatus.PAID, 'reason': 'Cash collected.'},
            format='json',
        )
        update_payment_status(
            order, Order.PaymentStatus.REFUNDED, actor=staff, reason='Cash returned.'
        )

    assert response.status_code == 200, response.data
    assert [call.kwargs['args'] for call in queued.call_args_list] == [
        (order.pk, E.PAYMENT_STATUS_CHANGED, ''),
        (order.pk, E.PAYMENT_REFUNDED, ''),
    ]
    assert not NotificationLog.objects.exists()


@pytest.mark.django_db
def test_worker_task_sends_the_transition_that_committed(notifications):
    order = make_order(status=Order.Status.PREPARING)

    tasks.send_order_notification(order.pk, E.ORDER_CONFIRMED, Order.Status.CONFIRMED)

    console = logs(order, E.ORDER_CONFIRMED).get(channel=NotificationLog.Channel.CONSOLE)
    assert console.status == NotificationLog.Status.SENT
    assert '(Confirmed,' in console.message
    order.refresh_from_db()
    assert order.status == Order.Status.PREPARING


@pytest.mark.django_db
def test_async_mode_with_an_eager_worker_delivers_end_to_end(
    notifications, django_capture_on_commit_callbacks
):
    notifications.NOTIFICATIONS_ASYNC = True
    order = make_order()

    with django_capture_on_commit_callbacks(execute=True):
        notify_order_created_on_commit(order)

    assert logs(order, E.ORDER_CREATED).filter(status=NotificationLog.Status.SENT).exists()


@pytest.mark.django_db
def test_broker_error_text_with_credentials_is_kept_out_of_the_log(
    notifications, publishing_app, monkeypatch, caplog, django_capture_on_commit_callbacks
):
    notifications.NOTIFICATIONS_ASYNC = True

    def unreachable(*args, **kwargs):
        raise ConnectionError(f'Error 111 connecting to {BROKER_URL_WITH_PASSWORD}')

    monkeypatch.setattr(publishing_app, 'connection_for_write', unreachable)
    order = make_order()

    with caplog.at_level(logging.WARNING, logger='apps.orders.notification_services'):
        with django_capture_on_commit_callbacks(execute=True):
            notify_order_created_on_commit(order)

    assert logs(order, E.ORDER_CREATED).filter(status=NotificationLog.Status.SENT).exists()
    assert 'ConnectionError' in caplog.text
    assert f'order_id={order.pk}' in caplog.text
    assert 'broker-password' not in caplog.text


@pytest.mark.django_db
def test_async_mode_publishes_through_a_real_broker_connection(
    notifications, publishing_app, monkeypatch, django_capture_on_commit_callbacks
):
    # Nothing in the publish path is stubbed; kombu's in-process broker stands in for Redis.
    notifications.NOTIFICATIONS_ASYNC = True
    monkeypatch.setitem(publishing_app.conf, 'CELERY_BROKER_URL', 'memory://')
    order = make_order()

    with django_capture_on_commit_callbacks(execute=True):
        notify_order_created_on_commit(order)

    with publishing_app.connection_for_read() as connection:
        queue = connection.SimpleQueue(publishing_app.conf.task_default_queue)
        try:
            message = queue.get(block=False)
            message.ack()
        finally:
            queue.clear()
            queue.close()
    assert message.headers['task'] == tasks.send_order_notification.name
    assert message.headers['ignore_result'] is True
    assert message.payload[0] == [order.pk, E.ORDER_CREATED, '']
    # The worker sends it, not the request.
    assert not NotificationLog.objects.exists()


@pytest.mark.django_db
def test_unreachable_redis_broker_falls_back_with_a_connection_error(
    notifications, publishing_app, monkeypatch, caplog, django_capture_on_commit_callbacks
):
    """The deployed broker is Redis (REDIS_URL). Nothing in the publish path is stubbed.

    The fallback is for an unreachable broker. Any other error here means the
    Redis transport never got as far as the network, e.g. kombu refusing the
    installed redis-py (VersionMismatch), so NOTIFICATIONS_ASYNC could never
    publish anything.
    """
    notifications.NOTIFICATIONS_ASYNC = True
    monkeypatch.setitem(
        publishing_app.conf,
        'CELERY_BROKER_URL',
        f'redis://:broker-password@127.0.0.1:{closed_local_port()}/0',
    )
    order = make_order()

    with caplog.at_level(logging.WARNING, logger='apps.orders.notification_services'):
        with django_capture_on_commit_callbacks(execute=True):
            notify_order_created_on_commit(order)

    assert logs(order, E.ORDER_CREATED).filter(status=NotificationLog.Status.SENT).exists()
    errors = FALLBACK_LOG.findall(caplog.text)
    assert len(errors) == 1, caplog.text
    assert errors[0] in BROKER_CONNECTION_ERRORS, (
        f'Publishing to Redis failed with {errors[0]} before reaching the network: the installed '
        'kombu and redis-py do not work together (see backend/requirements.txt).'
    )
    assert 'broker-password' not in caplog.text


@pytest.mark.django_db
@pytest.mark.parametrize(
    ('event_type', 'status'),
    [
        ('not_an_event', ''),
        (E.ORDER_CONFIRMED, Order.Status.DELIVERED),
        (E.ORDER_CONFIRMED, ''),
        (E.SUPPORT_MESSAGE_CREATED, ''),
    ],
)
def test_worker_ignores_events_it_does_not_send(notifications, caplog, event_type, status):
    order = make_order()

    with caplog.at_level(logging.WARNING, logger='apps.orders.notification_services'):
        deliver_order_notification(order.pk, event_type, status)

    assert not NotificationLog.objects.exists()
    assert 'Skipped unknown order notification' in caplog.text


@pytest.mark.django_db
def test_worker_skips_an_order_that_no_longer_exists(notifications, caplog):
    with caplog.at_level(logging.WARNING, logger='apps.orders.notification_services'):
        tasks.send_order_notification(987654, E.ORDER_CREATED, '')

    assert not NotificationLog.objects.exists()
    assert 'order_id=987654 is gone' in caplog.text
