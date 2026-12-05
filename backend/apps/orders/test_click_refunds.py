"""Click refunds: staff record a refund made in the Click cabinet; the refund policy settles it.

Click's Shop API calls the merchant only to prepare and complete a payment. It
has no callback for the reversal of a completed payment, so the shop never
learns of a Click refund on its own and never asks Click to make one.
"""

import hashlib
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.contrib.admin.models import LogEntry
from django.contrib.auth.models import Permission
from django.urls import reverse
from rest_framework.exceptions import ValidationError

from apps.products.models import Product
from apps.users.models import User

from .fulfillment import change_order_status
from .models import NotificationLog, Order, OrderEvent, OrderItem, PaymentAttempt, PaymentEvent
from .payment_webhooks import handle_click_complete, handle_click_prepare
from .payments import (
    CLICK_REFUND_EVENT,
    REFUND_STOCK_REVIEW_EVENT,
    initialize_payment,
    record_click_refund,
    update_payment_status,
)

S = Order.Status
STOCK_BEFORE_CHECKOUT = 10
RESERVED = 2
SECRET = 'click-secret'


@pytest.fixture(autouse=True)
def click_settings(settings):
    settings.PAYMENT_PROVIDER = 'click'
    settings.CLICK_SERVICE_ID = '12345'
    settings.CLICK_MERCHANT_ID = '67890'
    settings.CLICK_SECRET_KEY = SECRET
    settings.CLICK_CHECKOUT_URL = 'https://my.click.uz/services/pay'
    settings.NOTIFICATIONS_ENABLED = True
    settings.NOTIFICATIONS_ASYNC = False
    settings.EMAIL_NOTIFICATIONS_ENABLED = False
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = False


@pytest.fixture(autouse=True)
def no_network():
    """Recording a Click refund must never call Click (or anything else)."""
    with patch(
        'requests.sessions.Session.request',
        side_effect=AssertionError('unexpected outbound HTTP request'),
    ) as request:
        yield request


@pytest.fixture
def manager(db):
    return User.objects.create_superuser(
        'click-refund-manager', 'click-refund-manager@example.test', 'unused-password'
    )


@pytest.fixture
def staff_client(client, manager):
    client.force_login(manager)
    return client


def sign(data):
    pieces = [data['click_trans_id'], data['service_id'], SECRET, data['merchant_trans_id']]
    if data['action'] == '1':
        pieces.append(data['merchant_prepare_id'])
    pieces.extend((data['amount'], data['action'], data['sign_time']))
    return {**data, 'sign_string': hashlib.md5(''.join(pieces).encode()).hexdigest()}


def reserved_order(label):
    user = User.objects.create_user(username=label, email=f'{label}@example.test')
    product = Product.objects.create(
        name=f'{label} tulips', price='5.00', stock=STOCK_BEFORE_CHECKOUT - RESERVED
    )
    order = Order.objects.create(
        user=user,
        total_price=Decimal('10.00'),
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=Order.PaymentStatus.PENDING,
        payment_provider='click',
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=RESERVED,
    )
    return order, product


def click_callbacks(payment, click_trans_id):
    prepare = {
        'click_trans_id': click_trans_id,
        'service_id': '12345',
        'click_paydoc_id': f'doc-{click_trans_id}',
        'merchant_trans_id': str(payment.public_id),
        'amount': f'{payment.amount:.2f}',
        'action': '0',
        'error': '0',
        'error_note': 'Success',
        'sign_time': '2026-12-05 10:00:00',
    }
    complete = {**prepare, 'action': '1', 'merchant_prepare_id': str(payment.id)}
    return sign(prepare), sign(complete)


def paid_click_order(label='click-refund', stage=S.PENDING, click_trans_id='7001'):
    """An order paid through the real, signed Click Prepare and Complete callbacks."""
    order, product = reserved_order(label)
    payment, _ = initialize_payment(order, provider_name='click', idempotency_key=label)
    prepare, complete = click_callbacks(payment, click_trans_id)
    assert handle_click_prepare(prepare)['error'] == 0
    assert handle_click_complete(complete)['error'] == 0
    for step in (S.CONFIRMED, S.PREPARING, S.COURIER_PICKED_UP, S.DELIVERED):
        if stage == S.PENDING:
            break
        change_order_status(order, step)
        if step == stage:
            break
    order.refresh_from_db()
    assert (order.status, order.payment_status) == (stage, Order.PaymentStatus.PAID)
    return order, product, PaymentAttempt.objects.get(pk=payment.pk), complete


def run_action(staff_client, orders, **data):
    return staff_client.post(
        reverse('admin:orders_order_changelist'),
        {
            'action': 'record_click_refunds',
            '_selected_action': [str(order.pk) for order in orders],
            **data,
        },
    )


# --- Service -----------------------------------------------------------------


@pytest.mark.django_db
def test_recorded_refund_before_fulfilment_cancels_restocks_and_notifies(
    manager, django_capture_on_commit_callbacks
):
    order, product, payment, complete = paid_click_order()

    with django_capture_on_commit_callbacks(execute=True):
        refunded, changed = record_click_refund(
            order, actor=manager, reason='  Bouquet unavailable  ', refund_reference=' R-77 '
        )

    assert changed is True
    payment.refresh_from_db()
    product.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.REFUNDED
    assert refunded.payment_status == Order.PaymentStatus.REFUNDED
    assert refunded.status == S.CANCELLED
    assert refunded.inventory_released_at is not None
    assert product.stock == STOCK_BEFORE_CHECKOUT
    event = PaymentEvent.objects.get(payment=payment, event_type=CLICK_REFUND_EVENT)
    assert event.source == PaymentEvent.Source.ADMIN
    assert event.actor_id == manager.pk
    assert (event.status_from, event.status_to) == (PaymentAttempt.Status.PAID, 'refunded')
    assert event.message == 'Bouquet unavailable'
    assert event.metadata == {'refund_reference': 'R-77'}
    cancelled = OrderEvent.objects.get(order=order, kind=OrderEvent.Kind.CANCELLED)
    assert (cancelled.source, cancelled.actor_id) == (OrderEvent.Source.ADMIN, manager.pk)
    assert NotificationLog.objects.filter(
        related_order=order,
        event_type=NotificationLog.Event.PAYMENT_REFUNDED,
        channel=NotificationLog.Channel.CONSOLE,
        status=NotificationLog.Status.SENT,
    ).exists()
    # A refunded order cannot be completed again by a replayed callback.
    assert handle_click_complete(complete)['error'] == -9
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.REFUNDED


@pytest.mark.django_db
@pytest.mark.parametrize('stage', [S.PREPARING, S.COURIER_PICKED_UP])
def test_recorded_refund_in_fulfilment_flags_stock_for_review(manager, stage):
    order, product, payment, _ = paid_click_order(stage=stage)

    refunded, changed = record_click_refund(order, actor=manager, reason='Customer complaint')

    assert changed is True
    product.refresh_from_db()
    assert (refunded.status, refunded.payment_status) == (stage, Order.PaymentStatus.REFUNDED)
    assert refunded.inventory_released_at is None
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED
    assert PaymentEvent.objects.filter(
        payment=payment, event_type=REFUND_STOCK_REVIEW_EVENT
    ).exists()


@pytest.mark.django_db
def test_recorded_refund_of_a_delivered_order_keeps_the_delivery(manager):
    order, product, _, _ = paid_click_order(stage=S.DELIVERED)

    refunded, changed = record_click_refund(order, actor=manager, reason='Wilted on arrival')

    assert changed is True
    product.refresh_from_db()
    assert (refunded.status, refunded.payment_status) == (
        S.DELIVERED,
        Order.PaymentStatus.REFUNDED,
    )
    assert product.stock == STOCK_BEFORE_CHECKOUT - RESERVED


@pytest.mark.django_db
def test_recording_the_same_refund_again_changes_nothing(
    manager, django_capture_on_commit_callbacks
):
    order, _, payment, _ = paid_click_order()
    record_click_refund(order, actor=manager, reason='Bouquet unavailable')
    events = PaymentEvent.objects.filter(payment=payment).count()

    with django_capture_on_commit_callbacks() as callbacks:
        again, changed = record_click_refund(order, actor=manager, reason='Pressed twice')

    assert changed is False
    assert again.payment_status == Order.PaymentStatus.REFUNDED
    assert PaymentEvent.objects.filter(payment=payment).count() == events
    assert callbacks == []


@pytest.mark.django_db
@pytest.mark.parametrize('reason', ['', '   '])
def test_a_reason_is_required(manager, reason):
    order, _, payment, _ = paid_click_order()

    with pytest.raises(ValidationError) as error:
        record_click_refund(order, actor=manager, reason=reason)

    assert 'reason' in error.value.detail
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.PAID


@pytest.mark.django_db
def test_only_a_completed_click_payment_can_be_recorded_as_refunded(manager):
    prepared_only, _ = reserved_order('click-prepared')
    payment, _ = initialize_payment(
        prepared_only, provider_name='click', idempotency_key='click-prepared'
    )
    prepare, _ = click_callbacks(payment, '7002')
    assert handle_click_prepare(prepare)['error'] == 0
    cash, _ = reserved_order('click-cash')
    Order.objects.filter(pk=cash.pk).update(
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
        payment_provider='cash',
    )
    update_payment_status(cash, Order.PaymentStatus.PAID, actor=manager, reason='Cash collected.')

    for order in (prepared_only, cash):
        with pytest.raises(ValidationError):
            record_click_refund(order, actor=manager, reason='Not a Click payment')

    assert PaymentAttempt.objects.get(pk=payment.pk).status == PaymentAttempt.Status.PROCESSING
    assert Order.objects.get(pk=cash.pk).payment_status == Order.PaymentStatus.PAID
    assert not PaymentEvent.objects.filter(event_type=CLICK_REFUND_EVENT).exists()


# --- Django admin action -----------------------------------------------------


@pytest.mark.django_db
def test_admin_action_asks_for_a_reason_and_confirmation_first(staff_client):
    order, _, payment, _ = paid_click_order()

    response = run_action(staff_client, [order], index='0')

    assert response.status_code == 200
    assert 'admin/orders/order/record_click_refund.html' in [
        template.name for template in response.templates
    ]
    assert f'#{order.pk}' in response.content.decode()
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.PAID


@pytest.mark.django_db
def test_admin_action_records_the_refund_and_skips_other_orders(staff_client, manager):
    order, _, payment, _ = paid_click_order()
    cash, _ = reserved_order('click-admin-cash')
    Order.objects.filter(pk=cash.pk).update(
        payment_method=Order.PaymentMethod.CASH,
        payment_status=Order.PaymentStatus.UNPAID,
        payment_provider='cash',
    )
    update_payment_status(cash, Order.PaymentStatus.PAID, actor=manager, reason='Cash collected.')

    response = run_action(
        staff_client,
        [order, cash],
        apply='1',
        reason='Refunded in Click: bouquet unavailable',
        refund_reference='R-90',
        confirm='on',
    )

    assert response.status_code == 302
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.REFUNDED
    event = PaymentEvent.objects.get(payment=payment, event_type=CLICK_REFUND_EVENT)
    assert event.actor_id == manager.pk
    assert event.message == 'Refunded in Click: bouquet unavailable'
    assert event.metadata == {'refund_reference': 'R-90'}
    assert LogEntry.objects.filter(
        object_id=str(order.pk), change_message__contains='bouquet unavailable'
    ).exists()
    assert Order.objects.get(pk=cash.pk).payment_status == Order.PaymentStatus.PAID


@pytest.mark.django_db
@pytest.mark.parametrize(
    'data',
    [
        {'reason': 'Refunded in Click'},
        {'reason': '   ', 'confirm': 'on'},
    ],
    ids=['not-confirmed', 'blank-reason'],
)
def test_admin_action_requires_confirmation_and_a_reason(staff_client, data):
    order, _, payment, _ = paid_click_order()

    response = run_action(staff_client, [order], apply='1', **data)

    assert response.status_code == 200
    assert response.context['form'].errors
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.PAID


@pytest.mark.django_db
def test_admin_action_needs_permission_to_change_payments(client):
    order, _, payment, _ = paid_click_order()
    clerk = User.objects.create_user(
        'click-refund-clerk', 'click-refund-clerk@example.test', 'pw', is_staff=True
    )
    clerk.user_permissions.add(
        *Permission.objects.filter(
            content_type__app_label='orders', codename__in=('view_order', 'change_order')
        )
    )
    client.force_login(clerk)

    page = client.get(reverse('admin:orders_order_changelist'))
    response = run_action(
        client, [order], apply='1', reason='Refunded in Click', confirm='on', index='0'
    )

    assert page.status_code == 200
    assert 'record_click_refunds' not in page.content.decode()
    assert response.status_code in (200, 302)
    payment.refresh_from_db()
    assert payment.status == PaymentAttempt.Status.PAID
