from datetime import timedelta

from celery import shared_task
from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .delivery_schedule import delivery_window_ended_q
from .fulfillment import cancel_order
from .models import Order, OrderEvent
from .notification_services import deliver_order_notification

# Refunded orders are settled when the refund is recorded. They stay eligible
# here so a refund recorded before that settlement existed cannot hold stock.
EXPIRABLE_PAYMENT_STATUSES = (
    Order.PaymentStatus.PENDING,
    Order.PaymentStatus.FAILED,
    Order.PaymentStatus.REFUNDED,
)


def release_expired_reservations() -> int:
    """Release stock held by abandoned online checkouts; return the count released.

    An unpaid online order is released when its payment reservation times out or
    when its delivery window ends, after which no payment may start. Idempotent
    and safe to run concurrently with itself, checkout and payment callbacks:
    every candidate is re-checked under its order lock.
    """
    now = timezone.now()
    cutoff = now - timedelta(minutes=settings.PAYMENT_RESERVATION_TTL_MINUTES)
    eligible = Order.objects.filter(
        Q(updated_at__lt=cutoff) | delivery_window_ended_q(now=now),
        payment_method__in=(Order.PaymentMethod.CARD, Order.PaymentMethod.ONLINE),
        payment_status__in=EXPIRABLE_PAYMENT_STATUSES,
        status__in=(Order.Status.PENDING, Order.Status.CONFIRMED),
        inventory_released_at__isnull=True,
    )
    expired = 0
    for order_id in eligible.values_list('id', flat=True).iterator(chunk_size=200):
        try:
            with transaction.atomic():
                # Callback/checkout activity can refresh the reservation after
                # the candidate query. Recheck every eligibility rule locked.
                order = eligible.select_for_update().filter(pk=order_id).first()
                if order is None:
                    continue
                # Same path as other pre-fulfilment cancellations, so the
                # expiry is recorded in the order history.
                cancel_order(
                    order,
                    source=OrderEvent.Source.SYSTEM,
                    reason=(
                        'Payment reservation expired before confirmation.'
                        if order.updated_at < cutoff
                        else 'Delivery window ended before payment was confirmed.'
                    ),
                    payment_event_type='payment_reservation_expired',
                )
        except (ValidationError, Order.DoesNotExist):
            # A callback may have paid or advanced the order after the candidate
            # query. The locked service re-check is authoritative.
            continue
        expired += 1
    return expired


@shared_task
def expire_unpaid_orders() -> int:
    """Celery beat entry point; cron uses ``manage.py release_expired_reservations``."""
    return release_expired_reservations()


@shared_task(ignore_result=True)
def send_order_notification(order_id: int, event_type: str, status: str = '') -> None:
    """Send an order notification queued after commit (``NOTIFICATIONS_ASYNC=true``).

    Failures are recorded on NotificationLog and logged, never retried: a retry
    could repeat a message that one channel already delivered.
    """
    deliver_order_notification(order_id, event_type, status)
