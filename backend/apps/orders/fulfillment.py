"""Guarded staff operations for order fulfillment.

The Django administration and staff API must share these rules: neither may
silently skip timestamps, customer notifications, payment restrictions, or the
order history (:class:`~apps.orders.models.OrderEvent`).

Order lifecycle. ``ORDER_TRANSITIONS`` is the complete set of status changes an
order may make. Fulfillment stages move forward only, with forward skips allowed
for manual recovery. ``cancelled`` is reachable from every non-terminal stage.
People and the reservation sweep cancel through :func:`cancel_order`:

* before fulfillment (pending, confirmed) by the customer, staff or the
  reservation sweep, through ``payments.cancel_unpaid_order``;
* during fulfillment (preparing, courier picked up, legacy processing/shipped)
  by staff only, when the payment is not ``paid`` -- a refunded order, or a
  failed delivery such as a cash recipient refusing the bouquet. Staff record a
  reason and choose whether the items return to stock (API, or the Django
  admin action for orders in the "needs a staff decision" filter).

Payment events also cancel pre-fulfillment orders without a person deciding:
a confirmed refund (``payments.settle_refunded_order``) and a Payme
transaction timeout. Both go through ``payments.release_and_record_cancellation``,
which writes the same CANCELLED history row as :func:`cancel_order`.

``delivered`` and ``cancelled`` are terminal.
"""

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.translation import gettext
from rest_framework.exceptions import ValidationError

from apps.marketplace.models import Courier
from apps.marketplace.services import award_loyalty_points_if_eligible, reverse_order_loyalty

from .models import Order, OrderEvent, PaymentAttempt, PaymentEvent
from .notification_services import notify_order_status_changed_on_commit
from .payments import (
    ACTIVE_PAYMENT_STATUSES,
    cancel_unpaid_order,
    release_inventory_for_cancelled_order,
    transition_payment,
)

S = Order.Status

_STAGES = (S.PENDING, S.CONFIRMED, S.PREPARING, S.COURIER_PICKED_UP, S.DELIVERED)
_LEGACY_STAGES = {S.PROCESSING: S.PREPARING, S.SHIPPED: S.COURIER_PICKED_UP}

BEFORE_FULFILLMENT_STATUSES = frozenset({S.PENDING, S.CONFIRMED})
IN_FULFILLMENT_STATUSES = frozenset({S.PREPARING, S.COURIER_PICKED_UP, S.PROCESSING, S.SHIPPED})
TERMINAL_STATUSES = frozenset({S.DELIVERED, S.CANCELLED})


def needing_staff_decision(queryset):
    """Orders that can neither advance nor be paid again until staff decide.

    A refunded order, or a failed payment on an order already in fulfillment
    (for example a cash recipient who refused the bouquet), keeps its stock
    reserved until staff cancel it. Shared by the Django admin "Needs
    attention" filter (``attention=refund``) and the staff order list
    (``needs_decision=true``).
    """

    return queryset.exclude(status__in=TERMINAL_STATUSES).filter(
        Q(payment_status=Order.PaymentStatus.REFUNDED)
        | Q(payment_status=Order.PaymentStatus.FAILED, status__in=IN_FULFILLMENT_STATUSES)
    )


def _forward_stages(status: str) -> frozenset[str]:
    current = _LEGACY_STAGES.get(status, status)
    return frozenset(_STAGES[_STAGES.index(current) + 1 :])


ORDER_TRANSITIONS: dict[str, frozenset[str]] = {
    **{
        status: _forward_stages(status) | {S.CANCELLED}
        for status in (*BEFORE_FULFILLMENT_STATUSES, *IN_FULFILLMENT_STATUSES)
    },
    **{status: frozenset() for status in TERMINAL_STATUSES},
}
FULFILLMENT_TARGETS = frozenset(_STAGES[1:])
_PAYMENT_REQUIRED_TARGETS = frozenset(_STAGES[2:])
_DEFAULT_CANCEL_REASONS = {
    OrderEvent.Source.CUSTOMER: 'Cancelled by the customer.',
    OrderEvent.Source.ADMIN: 'Cancelled by staff.',
}


def can_transition(current: str, target: str) -> bool:
    return target in ORDER_TRANSITIONS.get(current, frozenset())


@transaction.atomic
def change_order_status(
    order: Order,
    next_status: str,
    *,
    actor=None,
    source: str = OrderEvent.Source.SYSTEM,
) -> tuple[Order, bool]:
    """Advance an order through fulfillment, allowing a forward skip for recovery.

    A no-op is idempotent. Cancellation is not a fulfillment stage; use
    :func:`cancel_order`. Each change is recorded with its actor, and customer
    notifications are sent only after the transaction commits, so SMTP and
    Telegram never run while the order and customer rows are locked.
    """
    order = Order.objects.select_for_update(of=('self',)).select_related('user').get(pk=order.pk)
    if next_status not in FULFILLMENT_TARGETS:
        raise ValidationError({'status': gettext('Choose a supported fulfillment stage.')})
    if order.status == next_status:
        return order, False
    if not can_transition(order.status, next_status):
        raise ValidationError(
            {'status': gettext('A fulfilled or cancelled order cannot move backwards.')}
        )
    if next_status in _PAYMENT_REQUIRED_TARGETS:
        if order.payment_method != Order.PaymentMethod.CASH and order.payment_status not in (
            Order.PaymentStatus.PAID,
            Order.PaymentStatus.NOT_REQUIRED,
        ):
            raise ValidationError(
                {'status': gettext('Online/card payment must be verified before fulfillment.')}
            )
        if order.payment_method == Order.PaymentMethod.CASH and order.payment_status in (
            Order.PaymentStatus.FAILED,
            Order.PaymentStatus.REFUNDED,
        ):
            raise ValidationError(
                {'status': gettext('Failed or refunded cash orders cannot be fulfilled.')}
            )

    previous_status = order.status
    order.status = next_status
    update_fields = ['status', 'updated_at']
    now = timezone.now()
    if next_status == S.COURIER_PICKED_UP and order.courier_picked_up_at is None:
        order.courier_picked_up_at = now
        update_fields.append('courier_picked_up_at')
    if next_status == S.DELIVERED and order.delivered_at is None:
        order.delivered_at = now
        update_fields.append('delivered_at')
    order.save(update_fields=update_fields)
    OrderEvent.record(
        order,
        OrderEvent.Kind.STATUS_CHANGED,
        source=source,
        actor=actor,
        status_from=previous_status,
        status_to=next_status,
    )
    award_loyalty_points_if_eligible(order)
    notify_order_status_changed_on_commit(order)
    return order, True


@transaction.atomic
def cancel_order(
    order: Order,
    *,
    source: str,
    actor=None,
    reason: str = '',
    restock: bool | None = None,
    payment_event_type: str = 'order_cancelled',
) -> Order:
    """Cancel an order through the transition its current stage allows, and record it.

    Only ``source=admin`` (staff with change permission) may cancel an order in
    fulfillment; every other caller gets the pre-fulfillment rules of
    ``cancel_unpaid_order``. Cancelling an already cancelled order is a no-op.
    """
    locked = Order.objects.select_for_update(of=('self',)).get(pk=order.pk)
    previous_status = locked.status
    if source == OrderEvent.Source.ADMIN and previous_status in IN_FULFILLMENT_STATUSES:
        cancelled, restocked = _cancel_in_fulfillment(
            locked, actor=actor, reason=reason, restock=restock
        )
    else:
        reason = (reason or '').strip() or _DEFAULT_CANCEL_REASONS.get(source, '')
        cancelled = cancel_unpaid_order(
            locked,
            source=source,
            event_type=payment_event_type,
            actor=actor,
            message=reason,
        )
        restocked = True
    if previous_status != S.CANCELLED and cancelled.status == S.CANCELLED:
        OrderEvent.record(
            cancelled,
            OrderEvent.Kind.CANCELLED,
            source=source,
            actor=actor,
            status_from=previous_status,
            status_to=S.CANCELLED,
            note=reason,
            metadata={'restocked': restocked},
        )
    return cancelled


def _cancel_in_fulfillment(
    order: Order, *, actor, reason: str, restock: bool | None
) -> tuple[Order, bool]:
    """Close a started order whose payment did not (or no longer) stand.

    ``order`` must already be locked by the caller. Lock order matches checkout
    and ``cancel_unpaid_order``: order, then payment attempt, then products in
    primary-key order.
    """
    if order.payment_status == Order.PaymentStatus.PAID:
        raise ValidationError(
            {'order': gettext('Paid orders require a refund before cancellation.')}
        )
    reason = (reason or '').strip()
    if not reason:
        raise ValidationError(
            {
                'reason': gettext(
                    'Give a reason for cancelling an order that is already in fulfillment.'
                )
            }
        )
    if restock is None:
        raise ValidationError(
            {'restock': gettext('Choose whether the items return to stock or are written off.')}
        )

    active_payment = (
        PaymentAttempt.objects.select_for_update()
        .filter(order=order, status__in=ACTIVE_PAYMENT_STATUSES)
        .first()
    )
    if active_payment:
        if (
            active_payment.status == PaymentAttempt.Status.PROCESSING
            or active_payment.external_payment_id
        ):
            raise ValidationError(
                {
                    'order': gettext(
                        'Payment confirmation is in progress. Check its status before cancelling.'
                    )
                }
            )
        transition_payment(
            active_payment,
            PaymentAttempt.Status.CANCELLED,
            source=PaymentEvent.Source.ADMIN,
            event_type='order_cancelled',
            external_event_id=f'order_cancelled:{order.pk}:{active_payment.public_id}',
            message=reason,
            actor=actor,
        )

    restocked = bool(restock) and order.inventory_released_at is None
    if restocked:
        release_inventory_for_cancelled_order(order)
    else:
        # Written off (the flowers were used) or already released: close the
        # reservation without returning stock, so no later path restocks it.
        order.status = S.CANCELLED
        order.inventory_released_at = order.inventory_released_at or timezone.now()
        order.save(update_fields=('status', 'inventory_released_at', 'updated_at'))
        reverse_order_loyalty(order)

    cancelled = Order.objects.get(pk=order.pk)
    if cancelled.status != S.CANCELLED:
        raise ValidationError({'order': gettext('This order can no longer be cancelled.')})
    return cancelled, restocked


@transaction.atomic
def assign_order_courier(order: Order, courier: Courier | None) -> tuple[Order, bool]:
    """Assign an available courier while an order is still in dispatch."""
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.status in (
        Order.Status.COURIER_PICKED_UP,
        Order.Status.SHIPPED,
        Order.Status.DELIVERED,
        Order.Status.CANCELLED,
    ):
        raise ValidationError(
            {'courier_id': gettext('This order is no longer available for assignment.')}
        )
    if courier is not None:
        courier = Courier.objects.filter(pk=courier.pk).first()
        if courier is None:
            raise ValidationError(
                {'courier_id': gettext('Selected courier is no longer available.')}
            )
        if not courier.is_active or courier.current_status == Courier.Status.OFFLINE:
            raise ValidationError({'courier_id': gettext('Choose an active, on-duty courier.')})
        if order.city_id and courier.city_id and order.city_id != courier.city_id:
            raise ValidationError(
                {'courier_id': gettext('Courier and order must belong to the same city.')}
            )
    courier_id = courier.pk if courier else None
    if order.assigned_courier_id == courier_id:
        return order, False
    order.assigned_courier = courier
    order.courier_assigned_at = timezone.now() if courier else None
    order.save(update_fields=['assigned_courier', 'courier_assigned_at', 'updated_at'])
    return order, True
