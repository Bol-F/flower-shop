"""Payment attempts, order payment state and the refund lifecycle.

Refund policy. A refund is a confirmed provider cancellation of a performed
(paid) transaction, or a staff cash adjustment from paid to refunded. Once the
order's authoritative payment is refunded, :func:`settle_refunded_order` runs
in the same transaction as the payment change:

* Fulfilment not started (pending or confirmed): the order is cancelled and its
  reserved stock is returned exactly once, guarded by ``inventory_released_at``.
* Fulfilment started (preparing, courier picked up, or the legacy processing
  and shipped stages): the goods may already be cut or out for delivery, so
  stock is not returned automatically and the reservation stays open. The
  order keeps its stage with payment ``refunded``, which flags it for staff,
  and a ``refund_stock_review`` payment event records the stage and items.
  Such an order can neither advance (fulfilment needs a paid order) nor be paid
  again; staff close it with the staff cancellation and decide there whether
  the items return to stock.
* Delivered or already cancelled orders keep their status and stock.

In every case a loyalty award is reversed once through the ledger. Promotion
usage is never restored, and the customer is told about the refund once, after
the settlement commits, through the order notification channels. Repeated
callbacks or adjustments are idempotent: the payment state machine admits a
single paid-to-refunded change, and the settlement re-checks the locked order
before changing anything.

Click's Shop API has no callback for the reversal of a completed payment, and
this service never asks Click to refund. Staff refund in the Click merchant
cabinet and record it with :func:`record_click_refund`, which applies the same
settlement.
"""

from decimal import Decimal

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.translation import gettext
from rest_framework.exceptions import ValidationError

from apps.marketplace.services import award_loyalty_points_if_eligible, reverse_order_loyalty
from apps.products.models import Product

from .delivery_schedule import delivery_window_ended
from .models import Order, OrderEvent, PaymentAttempt, PaymentEvent
from .notification_services import (
    notify_payment_refunded_on_commit,
    notify_payment_status_changed_on_commit,
)
from .payment_providers import get_payment_provider
from .payment_providers.test_provider import TestPaymentProvider
from .pricing import price_units_to_uzs

CASH_PAYMENT_PROVIDER = 'cash'
TEST_PAYMENT_PROVIDER = TestPaymentProvider.provider_name
SUPPORTED_REAL_PROVIDERS = {'payme', 'click'}
ACTIVE_PAYMENT_STATUSES = {
    PaymentAttempt.Status.CREATED,
    PaymentAttempt.Status.PENDING,
    PaymentAttempt.Status.PROCESSING,
}
REFUND_RESTOCK_STATUSES = frozenset({Order.Status.PENDING, Order.Status.CONFIRMED})
REFUND_REVIEW_STATUSES = frozenset(
    {
        Order.Status.PREPARING,
        Order.Status.COURIER_PICKED_UP,
        Order.Status.PROCESSING,
        Order.Status.SHIPPED,
    }
)
REFUND_STOCK_REVIEW_EVENT = 'refund_stock_review'
# Marks that the customer's refund notification was scheduled, so a repeated
# settlement never sends it twice.
REFUND_NOTICE_EVENT = 'refund_customer_notice'
CLICK_PAYMENT_PROVIDER = 'click'
CLICK_REFUND_EVENT = 'click_refund_recorded'

PAYMENT_METHOD_DEFAULTS = {
    Order.PaymentMethod.CASH: {
        'payment_status': Order.PaymentStatus.UNPAID,
        'payment_provider': CASH_PAYMENT_PROVIDER,
    },
    Order.PaymentMethod.CARD: {
        'payment_status': Order.PaymentStatus.PENDING,
        'payment_provider': TEST_PAYMENT_PROVIDER,
    },
    Order.PaymentMethod.ONLINE: {
        'payment_status': Order.PaymentStatus.PENDING,
        'payment_provider': TEST_PAYMENT_PROVIDER,
    },
}

PAYMENT_TRANSITIONS = {
    PaymentAttempt.Status.CREATED: {
        PaymentAttempt.Status.PENDING,
        PaymentAttempt.Status.PROCESSING,
        PaymentAttempt.Status.PAID,
        PaymentAttempt.Status.FAILED,
        PaymentAttempt.Status.CANCELLED,
    },
    PaymentAttempt.Status.PENDING: {
        PaymentAttempt.Status.PROCESSING,
        PaymentAttempt.Status.PAID,
        PaymentAttempt.Status.FAILED,
        PaymentAttempt.Status.CANCELLED,
    },
    PaymentAttempt.Status.PROCESSING: {
        PaymentAttempt.Status.PAID,
        PaymentAttempt.Status.FAILED,
        PaymentAttempt.Status.CANCELLED,
    },
    PaymentAttempt.Status.PAID: {PaymentAttempt.Status.REFUNDED},
    PaymentAttempt.Status.FAILED: {PaymentAttempt.Status.PENDING},
    PaymentAttempt.Status.CANCELLED: set(),
    PaymentAttempt.Status.REFUNDED: set(),
}


def validate_payment_method(payment_method: str) -> None:
    if payment_method not in PAYMENT_METHOD_DEFAULTS:
        raise ValidationError({'payment_method': gettext('Unsupported payment method.')})


def initial_payment_status(payment_method: str) -> str:
    validate_payment_method(payment_method)
    return PAYMENT_METHOD_DEFAULTS[payment_method]['payment_status']


def initial_payment_provider(payment_method: str) -> str:
    validate_payment_method(payment_method)
    if payment_method == Order.PaymentMethod.CASH:
        return CASH_PAYMENT_PROVIDER
    selected = settings.PAYMENT_PROVIDER
    provider = get_payment_provider(selected)
    if selected == TEST_PAYMENT_PROVIDER:
        if not settings.PAYMENT_TEST_MODE_ENABLED:
            raise ValidationError(
                {'payment_provider': gettext('Test payments are disabled in production.')}
            )
    else:
        provider.ensure_configured()
    return selected


def initial_payment_reference(payment_method: str) -> str:
    validate_payment_method(payment_method)
    return ''


def is_test_payment_method(payment_method: str) -> bool:
    return payment_method in {Order.PaymentMethod.CARD, Order.PaymentMethod.ONLINE}


def calculate_payment_amount(order: Order) -> Decimal:
    rate = Decimal(str(settings.PAYMENT_UZS_PER_PRICE_UNIT))
    if rate <= 0:
        raise ValidationError(
            {'payment_amount': gettext('Payment conversion rate must be positive.')}
        )
    amount = price_units_to_uzs(order.total_price, rate)
    if amount <= 0:
        raise ValidationError({'payment_amount': gettext('Payment amount must be positive.')})
    return amount


def available_payment_methods() -> list[dict]:
    methods = [
        {
            'id': 'cash',
            'payment_method': Order.PaymentMethod.CASH,
            'provider': CASH_PAYMENT_PROVIDER,
            'label': gettext('Cash on delivery'),
            'detail': gettext('Pay the courier when your flowers arrive'),
            'enabled': True,
            'test_mode': False,
        }
    ]
    selected = settings.PAYMENT_PROVIDER
    if selected == TEST_PAYMENT_PROVIDER and settings.PAYMENT_TEST_MODE_ENABLED:
        methods.append(
            {
                'id': 'test',
                'payment_method': Order.PaymentMethod.CARD,
                'provider': TEST_PAYMENT_PROVIDER,
                'label': gettext('Pay by card'),
                'detail': gettext('Secure test checkout — no money is charged'),
                'enabled': True,
                'test_mode': True,
            }
        )
    elif selected in SUPPORTED_REAL_PROVIDERS:
        provider = get_payment_provider(selected)
        methods.append(
            {
                'id': selected,
                'payment_method': Order.PaymentMethod.CARD,
                'provider': selected,
                'label': gettext('Pay by card'),
                'detail': gettext('Secure checkout with %(provider)s')
                % {'provider': 'Payme' if selected == 'payme' else 'Click'},
                'enabled': provider.is_configured(),
                'test_mode': False,
            }
        )
    return methods


@transaction.atomic
def initialize_payment(
    order: Order,
    *,
    provider_name: str = '',
    idempotency_key: str = '',
) -> tuple[PaymentAttempt, bool]:
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.payment_status == Order.PaymentStatus.NOT_REQUIRED:
        raise ValidationError({'order': gettext('This order does not require payment.')})
    if order.payment_method == Order.PaymentMethod.CASH:
        raise ValidationError(
            {'payment_method': gettext('Cash orders do not use online checkout.')}
        )
    if order.status == Order.Status.CANCELLED:
        raise ValidationError({'order': gettext('Cancelled orders cannot be paid.')})
    if order.inventory_released_at is not None:
        raise ValidationError({'order': gettext('This order reservation has expired.')})
    if order.payment_status == Order.PaymentStatus.PAID:
        raise ValidationError({'payment_status': gettext('This order is already paid.')})
    if order.payment_status == Order.PaymentStatus.REFUNDED:
        raise ValidationError({'payment_status': gettext('A refunded order cannot be paid again.')})
    # Checked before an open attempt is returned below, which would hand out its
    # checkout link again. A payment the provider is already processing may still
    # settle, so its customer is not told to order again.
    if (
        delivery_window_ended(order)
        and not PaymentAttempt.objects.filter(
            Q(status=PaymentAttempt.Status.PROCESSING) | ~Q(external_payment_id=''),
            order=order,
            status__in=ACTIVE_PAYMENT_STATUSES,
        ).exists()
    ):
        raise ValidationError(
            {
                'order': gettext(
                    'The delivery window for this order has ended, so it can no longer be paid. '
                    'Please place a new order.'
                )
            }
        )

    provider_name = (provider_name or settings.PAYMENT_PROVIDER).strip().lower()
    if provider_name not in SUPPORTED_REAL_PROVIDERS | {TEST_PAYMENT_PROVIDER}:
        raise ValidationError({'provider': gettext('Unsupported payment provider.')})
    if provider_name != settings.PAYMENT_PROVIDER:
        raise ValidationError({'provider': gettext('This payment provider is not enabled.')})
    if provider_name == TEST_PAYMENT_PROVIDER and not settings.PAYMENT_TEST_MODE_ENABLED:
        raise ValidationError({'provider': gettext('Test payments are disabled in production.')})

    idempotency_key = (idempotency_key or f'order-{order.id}-{provider_name}').strip()[:128]
    if not idempotency_key:
        raise ValidationError({'idempotency_key': gettext('An idempotency key is required.')})
    existing = PaymentAttempt.objects.filter(
        order=order,
        provider=provider_name,
        idempotency_key=idempotency_key,
    ).first()
    if existing:
        return existing, False

    # A different browser tab or retry key must not create a second payable
    # hosted-checkout URL for the same order.  The order row lock serializes
    # this check across concurrent requests.
    active = PaymentAttempt.objects.filter(
        order=order,
        status__in=ACTIVE_PAYMENT_STATUSES,
    ).first()
    if active:
        if active.provider != provider_name:
            raise ValidationError(
                {'provider': gettext('Another payment provider is already active.')}
            )
        return active, False

    payment = PaymentAttempt.objects.create(
        order=order,
        provider=provider_name,
        amount=calculate_payment_amount(order),
        currency='UZS',
        status=PaymentAttempt.Status.CREATED,
        idempotency_key=idempotency_key,
    )
    provider = get_payment_provider(provider_name)
    result = provider.create_payment(payment)
    payment.status = result.status
    payment.checkout_url = result.checkout_url
    payment.provider_reference = result.reference
    payment.save(
        update_fields=(
            'status',
            'checkout_url',
            'provider_reference',
            'updated_at',
        )
    )
    PaymentEvent.objects.create(
        payment=payment,
        source=PaymentEvent.Source.SYSTEM,
        event_type='payment_initialized',
        status_from=PaymentAttempt.Status.CREATED,
        status_to=payment.status,
        message=result.message,
    )
    order.payment_provider = provider_name
    order.payment_reference = payment.provider_reference or str(payment.public_id)
    order.payment_status = Order.PaymentStatus.PENDING
    order.save(
        update_fields=(
            'payment_provider',
            'payment_reference',
            'payment_status',
            'updated_at',
        )
    )
    return payment, True


def payment_summary(payment: PaymentAttempt) -> dict:
    return {
        'id': str(payment.public_id),
        'order_id': payment.order_id,
        'provider': payment.provider,
        'amount': f'{payment.amount:.2f}',
        'currency': payment.currency,
        'status': payment.status,
        'checkout_url': payment.checkout_url,
        'reference': payment.provider_reference,
        'failure_code': payment.failure_code,
        'failure_message': payment.failure_message,
        'paid_at': payment.paid_at,
        'created_at': payment.created_at,
        'updated_at': payment.updated_at,
    }


def _order_status_for_payment(payment_status: str) -> str:
    if payment_status == PaymentAttempt.Status.PAID:
        return Order.PaymentStatus.PAID
    if payment_status == PaymentAttempt.Status.REFUNDED:
        return Order.PaymentStatus.REFUNDED
    if payment_status in {PaymentAttempt.Status.FAILED, PaymentAttempt.Status.CANCELLED}:
        return Order.PaymentStatus.FAILED
    return Order.PaymentStatus.PENDING


def lock_payment_for_update(queryset) -> PaymentAttempt | None:
    """Lock order before payment, as checkout, cancellation and cash actions do.

    Locking a payment joined to its order in one SQL statement lets PostgreSQL
    acquire the payment first, which can deadlock an order-first writer.
    """
    identity = queryset.values('pk', 'order_id').first()
    if identity is None:
        return None
    if not Order.objects.select_for_update().filter(pk=identity['order_id']).first():
        return None
    return (
        PaymentAttempt.objects.select_for_update(of=('self',))
        .select_related('order')
        .get(pk=identity['pk'])
    )


@transaction.atomic
def transition_payment(
    payment: PaymentAttempt,
    next_status: str,
    *,
    source: str,
    event_type: str,
    external_event_id: str = '',
    message: str = '',
    metadata: dict | None = None,
    actor=None,
    failure_code: str = '',
    failure_message: str = '',
    provider_time: int | None = None,
    cancellation_reason: int | None = None,
) -> PaymentAttempt:
    order = Order.objects.select_for_update().get(pk=payment.order_id)
    if order.payment_status == Order.PaymentStatus.NOT_REQUIRED:
        raise ValidationError({'order': gettext('This order does not require payment.')})
    payment = PaymentAttempt.objects.select_for_update().get(pk=payment.pk)
    current = payment.status
    if next_status != current and next_status not in PAYMENT_TRANSITIONS.get(current, set()):
        raise ValidationError(
            {
                'payment_status': gettext('Cannot change payment from %(current)s to %(next)s.')
                % {'current': current, 'next': next_status}
            }
        )

    if (
        external_event_id
        and PaymentEvent.objects.filter(
            payment=payment,
            external_event_id=external_event_id,
        ).exists()
    ):
        return payment

    if next_status == PaymentAttempt.Status.PAID:
        if order.status == Order.Status.CANCELLED or order.inventory_released_at is not None:
            raise ValidationError(
                {'order': gettext('A cancelled or expired order cannot be paid.')}
            )
        if (
            PaymentAttempt.objects.filter(
                order=order,
                status=PaymentAttempt.Status.PAID,
            )
            .exclude(pk=payment.pk)
            .exists()
        ):
            raise ValidationError(
                {'payment_status': gettext('This order already has a paid payment.')}
            )

    payment.status = next_status
    payment.failure_code = failure_code[:80]
    payment.failure_message = failure_message[:500]
    fields = ['status', 'failure_code', 'failure_message', 'updated_at']
    now = timezone.now()
    if next_status == PaymentAttempt.Status.PAID:
        payment.paid_at = payment.paid_at or now
        payment.provider_perform_time = provider_time or int(now.timestamp() * 1000)
        fields.extend(('paid_at', 'provider_perform_time'))
    if next_status in {PaymentAttempt.Status.CANCELLED, PaymentAttempt.Status.REFUNDED}:
        payment.provider_cancel_time = provider_time or int(now.timestamp() * 1000)
        payment.cancellation_reason = cancellation_reason
        fields.extend(('provider_cancel_time', 'cancellation_reason'))
    payment.save(update_fields=fields)

    # A verified successful charge wins over a different attempt's late event.
    # Otherwise the newest checkout is authoritative, including after refunds.
    attempts = order.payments.order_by('-created_at', '-pk')
    authoritative = attempts.filter(status=PaymentAttempt.Status.PAID).first() or attempts.first()
    order.payment_provider = authoritative.provider
    order.payment_reference = (
        authoritative.external_payment_id
        or authoritative.provider_reference
        or str(authoritative.public_id)
    )
    order.payment_status = _order_status_for_payment(authoritative.status)
    order_fields = ['payment_provider', 'payment_reference', 'payment_status', 'updated_at']
    if authoritative.status == PaymentAttempt.Status.PAID and order.paid_at is None:
        order.paid_at = authoritative.paid_at
        order_fields.append('paid_at')
    order.save(update_fields=order_fields)
    if order.payment_status == Order.PaymentStatus.PAID and order.status == Order.Status.DELIVERED:
        award_loyalty_points_if_eligible(order)

    PaymentEvent.objects.create(
        payment=payment,
        source=source,
        event_type=event_type,
        external_event_id=external_event_id,
        status_from=current,
        status_to=next_status,
        message=message[:500],
        metadata=metadata or {},
        actor=actor,
    )
    if order.payment_status == Order.PaymentStatus.REFUNDED:
        settle_refunded_order(order, payment=authoritative, source=source, actor=actor)
    if source == PaymentEvent.Source.PROVIDER and next_status != current:
        notify_payment_status_changed_on_commit(order)
    return payment


@transaction.atomic
def release_inventory_for_cancelled_order(order: Order) -> bool:
    """Cancel the order and return its reserved stock; False if nothing was released."""
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.inventory_released_at is not None or order.payment_status == Order.PaymentStatus.PAID:
        return False
    items = list(order.items.all())
    product_ids = [item.product_id for item in items if item.product_id]
    products = Product.objects.select_for_update().order_by('pk').in_bulk(product_ids)
    for item in items:
        product = products.get(item.product_id)
        if product:
            product.stock += item.quantity
    if products:
        Product.objects.bulk_update(products.values(), ('stock',))
    order.status = Order.Status.CANCELLED
    order.inventory_released_at = timezone.now()
    order.save(update_fields=('status', 'inventory_released_at', 'updated_at'))
    reverse_order_loyalty(order)
    return True


@transaction.atomic
def release_and_record_cancellation(order: Order, *, source: str, note: str, actor=None) -> bool:
    """Release the reservation and add the cancellation to the order history.

    For cancellations decided by payment events rather than by a person through
    ``fulfillment.cancel_order``; the history row has the same shape.
    """
    order = Order.objects.select_for_update().get(pk=order.pk)
    previous_status = order.status
    if not release_inventory_for_cancelled_order(order):
        return False
    if previous_status != Order.Status.CANCELLED:
        OrderEvent.record(
            order,
            OrderEvent.Kind.CANCELLED,
            source=source,
            actor=actor,
            status_from=previous_status,
            status_to=Order.Status.CANCELLED,
            note=note,
            metadata={'restocked': True},
        )
    return True


@transaction.atomic
def settle_refunded_order(
    order: Order,
    *,
    payment: PaymentAttempt,
    source: str = PaymentEvent.Source.SYSTEM,
    actor=None,
) -> Order:
    """Apply the module's refund policy to an order whose payment is refunded.

    ``payment`` is the refunded authoritative attempt; a staff review flag and
    the customer notification marker are recorded against it. ``source`` and
    ``actor`` describe who recorded the refund, for the order history. Safe to
    call repeatedly: the customer is notified once, after commit.
    """
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.payment_status != Order.PaymentStatus.REFUNDED:
        return order
    if order.inventory_released_at is None:
        if order.status in REFUND_RESTOCK_STATUSES:
            release_and_record_cancellation(
                order,
                source=source,
                actor=actor,
                note='Payment refunded before fulfilment started.',
            )
        elif order.status in REFUND_REVIEW_STATUSES:
            _flag_refund_for_stock_review(order, payment)
    reverse_order_loyalty(order)
    _notify_customer_of_refund_once(order, payment)
    return Order.objects.get(pk=order.pk)


def _notify_customer_of_refund_once(order: Order, payment: PaymentAttempt) -> None:
    """Schedule the refund notification unless an earlier settlement did.

    The caller holds the order lock, so concurrent settlements cannot both
    create the marker.
    """
    _, created = PaymentEvent.objects.get_or_create(
        payment=payment,
        external_event_id=f'{REFUND_NOTICE_EVENT}:{order.pk}',
        defaults={
            'source': PaymentEvent.Source.SYSTEM,
            'event_type': REFUND_NOTICE_EVENT,
            'status_from': payment.status,
            'status_to': payment.status,
            'message': 'Customer refund notification scheduled.',
        },
    )
    if created:
        notify_payment_refunded_on_commit(order)


def _flag_refund_for_stock_review(order: Order, payment: PaymentAttempt) -> None:
    items = [
        {
            'product_id': item.product_id,
            'product_name': item.product_name,
            'quantity': item.quantity,
        }
        for item in order.items.order_by('pk')
    ]
    PaymentEvent.objects.get_or_create(
        payment=payment,
        external_event_id=f'{REFUND_STOCK_REVIEW_EVENT}:{order.pk}',
        defaults={
            'source': PaymentEvent.Source.SYSTEM,
            'event_type': REFUND_STOCK_REVIEW_EVENT,
            'status_from': payment.status,
            'status_to': payment.status,
            'message': (
                f'Refunded while the order was "{order.status}". Stock was not returned. '
                'Cancel the order and choose whether the items return to stock.'
            ),
            'metadata': {'order_status': order.status, 'items': items},
        },
    )


@transaction.atomic
def cancel_unpaid_order(
    order: Order,
    *,
    source: str = PaymentEvent.Source.CUSTOMER,
    event_type: str = 'order_cancelled',
    actor=None,
    message: str = '',
) -> Order:
    """Cancel an unfulfilled order and release its reservation exactly once."""
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.payment_status == Order.PaymentStatus.PAID:
        raise ValidationError(
            {'order': gettext('Paid orders require a refund before cancellation.')}
        )
    if order.status not in {Order.Status.PENDING, Order.Status.CONFIRMED, Order.Status.CANCELLED}:
        raise ValidationError({'order': gettext('This order is already being fulfilled.')})
    if order.inventory_released_at is not None:
        return order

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
            source=source,
            event_type=event_type,
            external_event_id=f'{event_type}:{order.id}:{active_payment.public_id}',
            message=message or 'Order cancelled before payment completed.',
            actor=actor,
        )
    release_inventory_for_cancelled_order(order)
    return Order.objects.get(pk=order.pk)


@transaction.atomic
def pay_test_order(order: Order) -> Order:
    if settings.PAYMENT_PROVIDER != TEST_PAYMENT_PROVIDER or not settings.PAYMENT_TEST_MODE_ENABLED:
        raise ValidationError({'payment_provider': gettext('Test payments are not enabled.')})
    payment, _ = initialize_payment(
        order,
        provider_name=TEST_PAYMENT_PROVIDER,
        idempotency_key=f'test-order-{order.id}',
    )
    payment = PaymentAttempt.objects.select_for_update().get(pk=payment.pk)
    if payment.status != PaymentAttempt.Status.PAID:
        transition_payment(
            payment,
            PaymentAttempt.Status.PAID,
            source=PaymentEvent.Source.CUSTOMER,
            event_type='test_payment_completed',
            external_event_id=f'test-paid-{payment.public_id}',
            message='Development test payment completed.',
        )
    return Order.objects.get(pk=order.pk)


@transaction.atomic
def update_payment_status(
    order: Order,
    next_status: str,
    *,
    payment_provider: str = '',
    payment_reference: str = '',
    actor=None,
    reason: str = '',
) -> Order:
    order = Order.objects.select_for_update().get(pk=order.pk)
    if order.payment_method != Order.PaymentMethod.CASH:
        raise ValidationError(
            {
                'payment_status': gettext(
                    'Provider-backed payments can only change via verified callbacks.'
                )
            }
        )
    if not reason.strip():
        raise ValidationError(
            {'reason': gettext('A reason is required for a manual cash adjustment.')}
        )
    status_map = {
        Order.PaymentStatus.PENDING: PaymentAttempt.Status.PENDING,
        Order.PaymentStatus.PAID: PaymentAttempt.Status.PAID,
        Order.PaymentStatus.FAILED: PaymentAttempt.Status.FAILED,
        Order.PaymentStatus.REFUNDED: PaymentAttempt.Status.REFUNDED,
    }
    if next_status not in status_map:
        raise ValidationError({'payment_status': gettext('Unsupported manual payment status.')})
    allowed_transitions = {
        Order.PaymentStatus.UNPAID: {
            Order.PaymentStatus.PENDING,
            Order.PaymentStatus.PAID,
            Order.PaymentStatus.FAILED,
        },
        Order.PaymentStatus.PENDING: {
            Order.PaymentStatus.PAID,
            Order.PaymentStatus.FAILED,
        },
        Order.PaymentStatus.FAILED: {Order.PaymentStatus.PENDING},
        Order.PaymentStatus.PAID: {Order.PaymentStatus.REFUNDED},
        Order.PaymentStatus.REFUNDED: set(),
    }
    if next_status not in allowed_transitions.get(order.payment_status, set()):
        raise ValidationError(
            {
                'payment_status': (
                    gettext('Cannot change cash payment from %(current)s to %(next)s.')
                    % {'current': order.payment_status, 'next': next_status}
                )
            }
        )
    if (order.status == Order.Status.CANCELLED or order.inventory_released_at is not None) and (
        next_status != Order.PaymentStatus.REFUNDED
        or order.payment_status != Order.PaymentStatus.PAID
    ):
        raise ValidationError(
            {'payment_status': gettext('Cancelled orders cannot receive a new cash payment.')}
        )
    payment, _ = PaymentAttempt.objects.get_or_create(
        order=order,
        provider=CASH_PAYMENT_PROVIDER,
        idempotency_key=f'manual-cash-{order.id}',
        defaults={
            'amount': calculate_payment_amount(order),
            'currency': 'UZS',
            'status': PaymentAttempt.Status.CREATED,
        },
    )
    payment = PaymentAttempt.objects.select_for_update().get(pk=payment.pk)
    transition_payment(
        payment,
        status_map[next_status],
        source=PaymentEvent.Source.ADMIN,
        event_type='manual_cash_adjustment',
        external_event_id=f'admin-{payment.pk}-{payment.events.count() + 1}',
        message=reason,
        metadata={
            'payment_provider': payment_provider[:20],
            'payment_reference': payment_reference[:100],
        },
        actor=actor,
    )
    order = Order.objects.select_for_update().get(pk=order.pk)
    order.payment_provider = (payment_provider or CASH_PAYMENT_PROVIDER)[:20]
    order.payment_reference = payment_reference[:100]
    order.save(update_fields=('payment_provider', 'payment_reference', 'updated_at'))
    return order


@transaction.atomic
def record_click_refund(
    order: Order,
    *,
    actor,
    reason: str,
    refund_reference: str = '',
) -> tuple[Order, bool]:
    """Record a refund that staff already made in the Click merchant cabinet.

    Click never reports the reversal of a completed payment to the merchant
    callbacks, so a person who made the refund records it here, with a reason
    that stays in the payment history. Nothing is sent to Click. The order's
    completed Click payment becomes ``refunded`` through :func:`transition_payment`,
    which settles the order under the refund policy. Recording the same refund
    again changes nothing and returns ``changed=False``.
    """
    reason = (reason or '').strip()
    if not reason:
        raise ValidationError({'reason': gettext('A reason is required to record a Click refund.')})
    order = Order.objects.select_for_update().get(pk=order.pk)
    payment = (
        PaymentAttempt.objects.select_for_update()
        .filter(
            order=order,
            provider=CLICK_PAYMENT_PROVIDER,
            status__in=(PaymentAttempt.Status.PAID, PaymentAttempt.Status.REFUNDED),
        )
        .order_by('-created_at', '-pk')
        .first()
    )
    if payment is None:
        raise ValidationError(
            {'payment_provider': gettext('This order has no completed Click payment.')}
        )
    if payment.status == PaymentAttempt.Status.REFUNDED:
        return order, False
    if order.payment_status != Order.PaymentStatus.PAID:
        raise ValidationError({'payment_status': gettext('Only a paid order can be refunded.')})
    transition_payment(
        payment,
        PaymentAttempt.Status.REFUNDED,
        source=PaymentEvent.Source.ADMIN,
        event_type=CLICK_REFUND_EVENT,
        external_event_id=f'click:refund:{payment.public_id}',
        message=reason,
        metadata={'refund_reference': (refund_reference or '').strip()[:100]},
        actor=actor,
    )
    return Order.objects.get(pk=order.pk), True


def create_provider_payment(order: Order) -> Order:
    """Compatibility shim: checkout creation is now an explicit idempotent API step."""
    return order


def create_test_payment(order: Order) -> dict:
    payment, _ = initialize_payment(
        order,
        provider_name=TEST_PAYMENT_PROVIDER,
        idempotency_key=f'test-order-{order.id}',
    )
    return payment_summary(payment)
