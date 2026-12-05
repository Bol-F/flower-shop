import functools
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.conf import settings
from django.core.mail import get_connection, send_mail
from django.db import transaction
from django.utils import timezone, translation
from django.utils.translation import gettext
import requests

from .models import NotificationLog, Order
from .pricing import price_units_to_uzs

logger = logging.getLogger(__name__)
TELEGRAM_API_TIMEOUT_SECONDS = 5
# Bounds the broker connect and publish when NOTIFICATIONS_ASYNC queues a
# notification, so an unreachable Redis cannot hold up a committed request.
NOTIFICATION_BROKER_TIMEOUT_SECONDS = 2
# Used when settings.EMAIL_TIMEOUT is unset; Django's default (None) lets a
# stalled SMTP relay block the sending thread forever.
DEFAULT_EMAIL_TIMEOUT_SECONDS = 10
MONEY_QUANT = Decimal('0.01')
UZS = 'UZS'
BASE_PRICE_UNIT_CURRENCY = 'USD'


ORDER_STATUS_EVENTS = {
    Order.Status.CONFIRMED: NotificationLog.Event.ORDER_CONFIRMED,
    Order.Status.PREPARING: NotificationLog.Event.ORDER_PREPARING,
    Order.Status.COURIER_PICKED_UP: NotificationLog.Event.COURIER_PICKED_UP,
    Order.Status.DELIVERED: NotificationLog.Event.ORDER_DELIVERED,
}
TELEGRAM_EVENT_TYPES = {
    NotificationLog.Event.ORDER_CREATED,
    NotificationLog.Event.ORDER_CONFIRMED,
    NotificationLog.Event.COURIER_PICKED_UP,
    NotificationLog.Event.ORDER_DELIVERED,
    NotificationLog.Event.PAYMENT_PAID,
    NotificationLog.Event.PAYMENT_FAILED,
    NotificationLog.Event.SUPPORT_MESSAGE_CREATED,
}
EMAIL_EVENT_TYPES = {
    NotificationLog.Event.ORDER_CREATED,
    NotificationLog.Event.ORDER_CONFIRMED,
    NotificationLog.Event.ORDER_PREPARING,
    NotificationLog.Event.COURIER_PICKED_UP,
    NotificationLog.Event.ORDER_DELIVERED,
    NotificationLog.Event.PAYMENT_PAID,
    NotificationLog.Event.PAYMENT_FAILED,
    NotificationLog.Event.PAYMENT_REFUNDED,
}


@dataclass(frozen=True)
class NotificationPayload:
    event_type: str
    recipient: str
    subject: str
    message: str
    related_order: Order | None = None


def _in_default_language(func):
    """Build staff messages and log entries in the site's default language.

    API requests run in the customer's language (Accept-Language), and choice
    labels such as the order status are translated. Staff notifications and
    the notification log must not change language with whoever triggered
    them; customer email switches to the customer's language in _send_email.
    """

    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        with translation.override(settings.LANGUAGE_CODE):
            return func(*args, **kwargs)

    return wrapper


@_in_default_language
def notify_order_created(order: Order) -> list[NotificationLog]:
    return send_notification(
        NotificationPayload(
            event_type=NotificationLog.Event.ORDER_CREATED,
            recipient=_order_recipient(order),
            subject=f'Order #{order.id} created',
            message=_order_message(order, NotificationLog.Event.ORDER_CREATED),
            related_order=order,
        )
    )


def notify_order_created_on_commit(order: Order) -> None:
    """Announce a new order only after the checkout transaction commits.

    Checkout holds cart, product and promo row locks until it commits; SMTP and
    Telegram round trips must not extend them, and a rolled-back checkout must
    never be announced to the customer or staff.
    """
    _notify_after_commit(order.pk, NotificationLog.Event.ORDER_CREATED)


def notify_order_status_changed_on_commit(order: Order) -> None:
    """Deferred counterpart of notify_order_status_changed for locked callers."""
    event_type = ORDER_STATUS_EVENTS.get(order.status)
    if not event_type:
        return
    # Describe the transition that committed, even if a later one followed.
    _notify_after_commit(order.pk, event_type, status=order.status)


def notify_payment_status_changed_on_commit(order: Order) -> None:
    """Deferred counterpart of notify_payment_status_changed for locked callers."""
    _notify_after_commit(order.pk, NotificationLog.Event.PAYMENT_STATUS_CHANGED)


def notify_payment_refunded_on_commit(order: Order) -> None:
    """Tell the customer their payment was refunded, once the refund commits."""
    _notify_after_commit(order.pk, NotificationLog.Event.PAYMENT_REFUNDED)


def notify_committed_payment_status(order: Order) -> None:
    """Notify a payment change that the caller has already committed.

    Staff payment adjustments and test payments call this after their service
    transaction. Without NOTIFICATIONS_ASYNC it sends at once, as before;
    with it, the notification is queued like every other order notification.
    """
    if notifications_async():
        notify_payment_status_changed_on_commit(order)
        return
    notify_payment_status_changed(order)


def notifications_async() -> bool:
    return bool(getattr(settings, 'NOTIFICATIONS_ASYNC', False))


def _notify_after_commit(order_id: int, event_type: str, *, status: str = '') -> None:
    def dispatch() -> None:
        if notifications_async():
            queue_order_notification(order_id, event_type, status)
        else:
            deliver_order_notification(order_id, event_type, status)

    transaction.on_commit(dispatch, robust=True)


def queue_order_notification(order_id: int, event_type: str, status: str = '') -> None:
    """Hand a committed order notification to a Celery worker.

    If the broker cannot take it, the notification is sent in this process
    instead: the order is committed and the customer must still hear about it.
    """
    # Imported here: tasks imports fulfillment, which imports this module.
    from .tasks import send_order_notification

    task = send_order_notification
    options = {'args': (order_id, event_type, status), 'retry': False, 'ignore_result': True}
    try:
        if task.app.conf.task_always_eager:
            task.apply_async(**options)
            return
        with task.app.connection_for_write(
            connect_timeout=NOTIFICATION_BROKER_TIMEOUT_SECONDS,
            transport_options={
                'socket_connect_timeout': NOTIFICATION_BROKER_TIMEOUT_SECONDS,
                'socket_timeout': NOTIFICATION_BROKER_TIMEOUT_SECONDS,
                'retry_on_timeout': False,
            },
        ) as connection:
            connection.ensure_connection(max_retries=0)
            task.apply_async(connection=connection, **options)
    except Exception as exc:
        # Only the exception type: broker errors can contain a credential-bearing URL.
        logger.warning(
            'Queueing %s notification for order_id=%s failed (%s); sending it now.',
            event_type,
            order_id,
            type(exc).__name__,
        )
        deliver_order_notification(order_id, event_type, status)


def deliver_order_notification(order_id: int, event_type: str, status: str = '') -> None:
    """Send one order notification for a committed change (in process or in a worker).

    ``status`` is the order status that committed, for status notifications.
    The order is already committed: a notification failure must not turn a
    successful request into an error that the client might retry.
    """
    try:
        notify = _order_notifier(event_type, status)
        if notify is None:
            logger.warning('Skipped unknown order notification event=%s', event_type)
            return
        order = (
            Order.objects.select_related('user', 'city', 'delivery_zone')
            .filter(pk=order_id)
            .first()
        )
        if order is None:
            logger.warning('Skipped %s notification: order_id=%s is gone.', event_type, order_id)
            return
        notify(order)
    except Exception:
        logger.exception('Notification failed event=%s order_id=%s', event_type, order_id)


def _order_notifier(event_type: str, status: str) -> Callable[[Order], list] | None:
    if event_type == NotificationLog.Event.ORDER_CREATED:
        return notify_order_created
    if event_type == NotificationLog.Event.PAYMENT_STATUS_CHANGED:
        return notify_payment_status_changed
    if event_type == NotificationLog.Event.PAYMENT_REFUNDED:
        return notify_payment_refunded
    if status and ORDER_STATUS_EVENTS.get(status) == event_type:

        def notify(order: Order) -> list[NotificationLog]:
            order.status = status
            return notify_order_status_changed(order)

        return notify
    return None


@_in_default_language
def notify_order_status_changed(order: Order) -> list[NotificationLog]:
    event_type = ORDER_STATUS_EVENTS.get(order.status)
    if not event_type:
        return []
    return send_notification(
        NotificationPayload(
            event_type=event_type,
            recipient=_order_recipient(order),
            subject=f'Order #{order.id} {order.get_status_display()}',
            message=_order_message(order, event_type),
            related_order=order,
        )
    )


@_in_default_language
def notify_payment_status_changed(order: Order) -> list[NotificationLog]:
    event_type = _payment_event_type(order)
    if not event_type:
        return []
    return send_notification(
        NotificationPayload(
            event_type=event_type,
            recipient=_order_recipient(order),
            subject=f'Order #{order.id} payment {order.get_payment_status_display()}',
            message=_order_message(order, event_type),
            related_order=order,
        )
    )


@_in_default_language
def notify_payment_refunded(order: Order) -> list[NotificationLog]:
    if order.payment_status != Order.PaymentStatus.REFUNDED:
        return []
    return send_notification(
        NotificationPayload(
            event_type=NotificationLog.Event.PAYMENT_REFUNDED,
            recipient=_order_recipient(order),
            subject=f'Order #{order.id} payment refunded',
            message=_order_message(order, NotificationLog.Event.PAYMENT_REFUNDED),
            related_order=order,
        )
    )


@_in_default_language
def notify_support_message_created(message) -> list[NotificationLog]:
    user_email = getattr(getattr(message, 'user', None), 'email', '')
    subject = getattr(message, 'subject', '') or 'Support message'
    body = getattr(message, 'body', '')
    return send_notification(
        NotificationPayload(
            event_type=NotificationLog.Event.SUPPORT_MESSAGE_CREATED,
            recipient=_support_recipient(),
            subject=f'New support message: {subject}',
            message=f'New support message from {user_email or "customer"}: {body}',
        )
    )


@_in_default_language
def send_notification(payload: NotificationPayload) -> list[NotificationLog]:
    if not getattr(settings, 'NOTIFICATIONS_ENABLED', True):
        return [
            _create_log(
                payload,
                NotificationLog.Channel.CONSOLE,
                NotificationLog.Status.SKIPPED,
                error_message='Notifications are disabled by NOTIFICATIONS_ENABLED=false.',
            )
        ]

    logger.info(
        'Notification event=%s order_id=%s',
        payload.event_type,
        getattr(payload.related_order, 'pk', None),
    )

    logs = [
        _create_log(
            payload,
            NotificationLog.Channel.CONSOLE,
            NotificationLog.Status.SENT,
            sent_at=timezone.now(),
        )
    ]

    if _should_create_email_log(payload.event_type):
        logs.append(_send_email(payload))

    if _should_create_telegram_log(payload.event_type):
        logs.append(_send_telegram(payload))

    return logs


def _send_email(payload: NotificationPayload) -> NotificationLog:
    if not getattr(settings, 'EMAIL_NOTIFICATIONS_ENABLED', False):
        return _create_log(
            payload,
            NotificationLog.Channel.EMAIL,
            NotificationLog.Status.SKIPPED,
            error_message='Email notifications are disabled.',
        )

    recipient = _customer_email(payload)
    if not recipient:
        return _create_log(
            payload,
            NotificationLog.Channel.EMAIL,
            NotificationLog.Status.SKIPPED,
            recipient='',
            error_message='Customer email is missing.',
        )

    if not _email_configured():
        return _create_log(
            payload,
            NotificationLog.Channel.EMAIL,
            NotificationLog.Status.SKIPPED,
            recipient=recipient,
            error_message='Email notifications are enabled but email credentials are missing.',
        )

    with translation.override(_customer_language(payload.related_order)):
        subject = _email_subject(payload)
        message = _email_message(payload)
    sent_at = timezone.now()
    try:
        sent_count = send_mail(
            subject,
            message,
            getattr(settings, 'DEFAULT_FROM_EMAIL', ''),
            [recipient],
            fail_silently=False,
            connection=get_connection(fail_silently=False, timeout=_email_timeout()),
        )
    except Exception as exc:
        return _create_log(
            payload,
            NotificationLog.Channel.EMAIL,
            NotificationLog.Status.FAILED,
            recipient=recipient,
            subject=subject,
            message=message,
            error_message=str(exc),
        )

    if sent_count < 1:
        return _create_log(
            payload,
            NotificationLog.Channel.EMAIL,
            NotificationLog.Status.FAILED,
            recipient=recipient,
            subject=subject,
            message=message,
            error_message='Email backend did not send any messages.',
        )

    return _create_log(
        payload,
        NotificationLog.Channel.EMAIL,
        NotificationLog.Status.SENT,
        recipient=recipient,
        subject=subject,
        message=message,
        sent_at=sent_at,
    )


def _send_telegram(payload: NotificationPayload) -> NotificationLog:
    if not getattr(settings, 'TELEGRAM_NOTIFICATIONS_ENABLED', False):
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.SKIPPED,
            recipient=_telegram_recipient(),
            error_message='Telegram notifications are disabled.',
        )

    if not _telegram_configured():
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.SKIPPED,
            recipient=_telegram_recipient(),
            error_message='Telegram notifications are enabled but Telegram credentials are missing.',
        )

    sent_at = timezone.now()
    message = _telegram_message(payload)
    try:
        response = requests.post(
            _telegram_api_url(),
            json={
                'chat_id': getattr(settings, 'TELEGRAM_ADMIN_CHAT_ID', ''),
                'text': message,
                'disable_web_page_preview': True,
            },
            timeout=TELEGRAM_API_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.FAILED,
            recipient=_telegram_recipient(),
            message=message,
            error_message=_sanitize_telegram_error(str(exc)),
        )

    response_text = _safe_response_text(response)
    if response.status_code != 200:
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.FAILED,
            recipient=_telegram_recipient(),
            message=message,
            error_message=(f'Telegram API returned HTTP {response.status_code}: {response_text}'),
        )

    try:
        data = response.json()
    except ValueError:
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.FAILED,
            recipient=_telegram_recipient(),
            message=message,
            error_message='Telegram API returned invalid JSON.',
        )

    if not data.get('ok'):
        description = str(data.get('description') or 'Telegram API returned ok=false.')
        return _create_log(
            payload,
            NotificationLog.Channel.TELEGRAM,
            NotificationLog.Status.FAILED,
            recipient=_telegram_recipient(),
            message=message,
            error_message=_sanitize_telegram_error(description),
        )

    return _create_log(
        payload,
        NotificationLog.Channel.TELEGRAM,
        NotificationLog.Status.SENT,
        recipient=_telegram_recipient(),
        message=message,
        sent_at=sent_at,
    )


def _create_log(
    payload: NotificationPayload,
    channel: str,
    status: str,
    *,
    recipient: str | None = None,
    subject: str = '',
    message: str = '',
    error_message: str = '',
    sent_at=None,
) -> NotificationLog:
    return NotificationLog.objects.create(
        event_type=payload.event_type,
        channel=channel,
        recipient=payload.recipient if recipient is None else recipient,
        subject=subject or payload.subject,
        message=message or payload.message,
        status=status,
        error_message=error_message,
        related_order=payload.related_order,
        sent_at=sent_at,
    )


def _order_recipient(order: Order) -> str:
    return getattr(order.user, 'email', '') or getattr(order.user, 'username', '')


def _support_recipient() -> str:
    return (
        getattr(settings, 'TELEGRAM_ADMIN_CHAT_ID', '')
        or getattr(settings, 'EMAIL_HOST_USER', '')
        or 'support-admin'
    )


def _order_message(order: Order, event_type: str) -> str:
    if event_type == NotificationLog.Event.ORDER_CREATED:
        return _new_order_message(order)

    event_label = dict(NotificationLog.Event.choices).get(event_type, event_type)
    return (
        f'{event_label}: Order #{order.id} '
        f'({order.get_status_display()}, payment {order.get_payment_status_display()}) '
        f'total {format_order_amount(order, order.total_price)}'
    )


def _new_order_message(order: Order) -> str:
    lines = [
        f'New order #{order.id}',
        '',
        f'Customer: {_customer_label(order)}',
        f'Recipient: {order.recipient_name or "Not provided"}',
        f'Phone: {order.recipient_phone or order.phone}',
        f'Address: {order.delivery_address or order.shipping_address}',
        f'Delivery: {_delivery_label(order)}',
        f'Payment: {order.payment_method} / {order.payment_status}',
        f'Status: {order.status}',
        f'Delivery fee: {format_order_amount(order, order.delivery_fee)}',
        f'Total: {format_order_amount(order, order.total_price)}',
    ]
    if order.delivery_zone:
        lines.insert(7, f'Zone: {order.delivery_zone.name}')
    if order.gift_note:
        lines.append(f'Gift note: {order.gift_note}')
    return '\n'.join(lines)


def _telegram_message(payload: NotificationPayload) -> str:
    if payload.event_type == NotificationLog.Event.SUPPORT_MESSAGE_CREATED:
        return payload.message
    return payload.message


def _payment_event_type(order: Order) -> str:
    if order.payment_status == Order.PaymentStatus.PAID:
        return NotificationLog.Event.PAYMENT_PAID
    if order.payment_status == Order.PaymentStatus.FAILED:
        return NotificationLog.Event.PAYMENT_FAILED
    return ''


def _email_subject(payload: NotificationPayload) -> str:
    order = payload.related_order
    if not order:
        return payload.subject

    subject_by_event = {
        NotificationLog.Event.ORDER_CREATED: gettext(
            'Bloom & Petal: Your order #%(order_id)s was created'
        ),
        NotificationLog.Event.ORDER_CONFIRMED: gettext(
            'Bloom & Petal: Your order #%(order_id)s is confirmed'
        ),
        NotificationLog.Event.ORDER_PREPARING: gettext(
            'Bloom & Petal: Your order #%(order_id)s is being prepared'
        ),
        NotificationLog.Event.COURIER_PICKED_UP: gettext(
            'Bloom & Petal: Your order #%(order_id)s is on the way'
        ),
        NotificationLog.Event.ORDER_DELIVERED: gettext(
            'Bloom & Petal: Your order #%(order_id)s was delivered'
        ),
        NotificationLog.Event.PAYMENT_PAID: gettext(
            'Bloom & Petal: Payment received for order #%(order_id)s'
        ),
        NotificationLog.Event.PAYMENT_FAILED: gettext(
            'Bloom & Petal: Payment failed for order #%(order_id)s'
        ),
        NotificationLog.Event.PAYMENT_REFUNDED: gettext(
            'Bloom & Petal: Refund for order #%(order_id)s'
        ),
    }
    subject = subject_by_event.get(payload.event_type)
    return subject % {'order_id': order.id} if subject else payload.subject


def _email_message(payload: NotificationPayload) -> str:
    order = payload.related_order
    if not order:
        return payload.message

    friendly_message_by_event = {
        NotificationLog.Event.ORDER_CREATED: gettext(
            'Thanks for your order. We received it and will start reviewing the delivery details.'
        ),
        NotificationLog.Event.ORDER_CONFIRMED: gettext(
            'Your order has been confirmed by our team.'
        ),
        NotificationLog.Event.ORDER_PREPARING: gettext('Your flowers are being prepared.'),
        NotificationLog.Event.COURIER_PICKED_UP: gettext(
            'Your order has been picked up by the courier and is on the way.'
        ),
        NotificationLog.Event.ORDER_DELIVERED: gettext(
            'Your order has been delivered. Thank you for choosing Bloom & Petal.'
        ),
        NotificationLog.Event.PAYMENT_PAID: gettext('We received your payment.'),
        NotificationLog.Event.PAYMENT_FAILED: gettext(
            'Your payment was not completed. Please contact support or choose another '
            'payment option.'
        ),
        NotificationLog.Event.PAYMENT_REFUNDED: gettext(
            'Your payment for this order has been refunded. Contact support if you have '
            'any questions.'
        ),
    }
    lines = [
        friendly_message_by_event.get(payload.event_type)
        or gettext('Your order has been updated.'),
        '',
        gettext('Order: #%(order_id)s') % {'order_id': order.id},
        gettext('Order status: %(status)s') % {'status': order.get_status_display()},
        gettext('Payment status: %(status)s') % {'status': order.get_payment_status_display()},
        gettext('Delivery address: %(address)s')
        % {'address': order.delivery_address or order.shipping_address},
        gettext('Delivery: %(delivery)s') % {'delivery': _delivery_label(order)},
        gettext('Recipient: %(name)s') % {'name': order.recipient_name or gettext('Not provided')},
        gettext('Total: %(total)s') % {'total': format_order_amount(order, order.total_price)},
        '',
        'Bloom & Petal',
    ]
    return '\n'.join(lines)


def _customer_language(order: Order | None) -> str:
    """The language a customer reads in: their saved interface language."""
    language = (getattr(getattr(order, 'user', None), 'language', '') or '').lower()
    supported = {code for code, _name in settings.LANGUAGES}
    return language if language in supported else settings.LANGUAGE_CODE


def _customer_email(payload: NotificationPayload) -> str:
    order = payload.related_order
    if not order:
        return payload.recipient
    return getattr(order.user, 'email', '') or ''


def _email_timeout() -> float:
    configured = getattr(settings, 'EMAIL_TIMEOUT', None)
    return configured if configured is not None else DEFAULT_EMAIL_TIMEOUT_SECONDS


def _email_configured() -> bool:
    return bool(
        getattr(settings, 'EMAIL_HOST', '')
        and getattr(settings, 'EMAIL_HOST_USER', '')
        and getattr(settings, 'EMAIL_HOST_PASSWORD', '')
        and getattr(settings, 'DEFAULT_FROM_EMAIL', '')
    )


def _telegram_configured() -> bool:
    return bool(
        getattr(settings, 'TELEGRAM_BOT_TOKEN', '')
        and getattr(settings, 'TELEGRAM_ADMIN_CHAT_ID', '')
    )


def _telegram_recipient() -> str:
    return getattr(settings, 'TELEGRAM_ADMIN_CHAT_ID', '') or 'telegram-admin'


def _should_create_email_log(event_type: str) -> bool:
    return event_type in EMAIL_EVENT_TYPES


def _should_create_telegram_log(event_type: str) -> bool:
    return event_type in TELEGRAM_EVENT_TYPES


def _telegram_api_url() -> str:
    return f'https://api.telegram.org/bot{settings.TELEGRAM_BOT_TOKEN}/sendMessage'


def _safe_response_text(response) -> str:
    return _sanitize_telegram_error((response.text or '')[:500])


def _sanitize_telegram_error(message: str) -> str:
    token = getattr(settings, 'TELEGRAM_BOT_TOKEN', '')
    sanitized = message.replace(token, '[redacted]') if token else message
    return re.sub(r'bot[^/\s]+', 'bot[redacted]', sanitized)


def _customer_label(order: Order) -> str:
    username = getattr(order.user, 'username', '')
    email = getattr(order.user, 'email', '')
    if username and email:
        return f'{username} <{email}>'
    return email or username or 'Customer'


def _delivery_label(order: Order) -> str:
    date = order.delivery_date.isoformat() if order.delivery_date else gettext('Not selected')
    slot = order.delivery_time_slot or gettext('Not selected')
    return f'{date}, {slot}'


def _order_currency(order: Order) -> str:
    if order.city and getattr(order.city, 'currency', ''):
        return order.city.currency
    return getattr(order.user, 'currency', '') or 'UZS'


def format_order_amount(order: Order, amount) -> str:
    """Format a stored base-price-unit amount in the currency the customer pays.

    Orders store money in the backend base unit. UZS orders are charged the
    amount converted with the payment rate and rounding used by
    payments.calculate_payment_amount; other orders are shown in the base unit.
    """
    amount = Decimal(str(amount))
    if _order_currency(order) == UZS:
        converted = _charged_uzs_amount(amount)
        if converted is not None:
            return f'{_group_thousands(converted)} {UZS}'
    rounded = amount.quantize(MONEY_QUANT, rounding=ROUND_HALF_UP)
    return f'{_group_thousands(rounded)} {BASE_PRICE_UNIT_CURRENCY}'


def _charged_uzs_amount(amount: Decimal) -> Decimal | None:
    try:
        rate = Decimal(str(settings.PAYMENT_UZS_PER_PRICE_UNIT))
    except (AttributeError, InvalidOperation):
        return None
    if not rate.is_finite() or rate <= 0:
        return None
    return price_units_to_uzs(amount, rate)


def _group_thousands(amount: Decimal) -> str:
    return f'{amount:,.2f}'.replace(',', ' ')
