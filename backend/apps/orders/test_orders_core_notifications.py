"""Fulfillment notifications are sent after commit, never while order rows are locked."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from unittest import mock

import pytest
from django.db import DatabaseError, close_old_connections, connection, transaction

from apps.users.models import User

from . import notification_services
from .fulfillment import change_order_status
from .models import NotificationLog, Order

S = Order.Status


def make_order(username):
    customer = User.objects.create_user(username, f'{username}@example.test', 'pw')
    return Order.objects.create(
        user=customer,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street 3',
        phone='+998901234567',
    )


@pytest.mark.django_db
def test_status_notification_waits_for_commit(django_capture_on_commit_callbacks):
    order = make_order('notify-commit')

    with django_capture_on_commit_callbacks(execute=False) as callbacks:
        change_order_status(order, S.CONFIRMED)
        assert not NotificationLog.objects.filter(related_order=order).exists()
    assert len(callbacks) == 1

    callbacks[0]()
    log = NotificationLog.objects.get(related_order=order, channel=NotificationLog.Channel.CONSOLE)
    assert log.event_type == NotificationLog.Event.ORDER_CONFIRMED


@pytest.mark.django_db
def test_rolled_back_status_change_notifies_nobody(django_capture_on_commit_callbacks):
    order = make_order('notify-rollback')

    with django_capture_on_commit_callbacks(execute=True) as callbacks:
        with pytest.raises(RuntimeError), transaction.atomic():
            change_order_status(order, S.DELIVERED)
            raise RuntimeError('a later step of the same transaction failed')

    assert callbacks == []
    assert not NotificationLog.objects.filter(related_order=order).exists()
    order.refresh_from_db()
    assert order.status == S.PENDING


@pytest.mark.django_db(transaction=True)
def test_notification_runs_outside_the_transaction():
    order = make_order('notify-outside')
    seen = []
    original = notification_services.send_notification

    def record(payload):
        seen.append((payload.event_type, connection.in_atomic_block))
        return original(payload)

    with mock.patch.object(notification_services, 'send_notification', side_effect=record):
        change_order_status(order, S.CONFIRMED)

    assert seen == [(NotificationLog.Event.ORDER_CONFIRMED, False)]


@pytest.mark.django_db(transaction=True)
def test_order_and_customer_rows_are_unlocked_while_notifying():
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row locks required')
    order = make_order('notify-locks')
    probes = []

    def try_lock(model, pk):
        close_old_connections()
        try:
            with transaction.atomic():
                with connection.cursor() as cursor:
                    cursor.execute("SET LOCAL lock_timeout = '2s'")
                model.objects.select_for_update(nowait=True).get(pk=pk)
            return 'free'
        except DatabaseError as exc:
            return f'locked: {exc}'
        finally:
            connection.close()

    def probe(payload):
        with ThreadPoolExecutor(max_workers=1) as pool:
            probes.append(pool.submit(try_lock, Order, order.pk).result())
            probes.append(pool.submit(try_lock, User, order.user_id).result())
        return []

    with mock.patch.object(notification_services, 'send_notification', side_effect=probe):
        # DELIVERED also locks the customer row for the loyalty ledger.
        change_order_status(order, S.DELIVERED)

    assert probes == ['free', 'free']
