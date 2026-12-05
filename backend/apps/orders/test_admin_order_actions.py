"""Django admin order actions record who acted and give stuck orders a way out."""

from decimal import Decimal

import pytest
from django.contrib.admin.models import LogEntry
from django.contrib.admin.sites import AdminSite
from django.contrib.auth.models import Permission
from django.contrib.messages.storage.fallback import FallbackStorage
from django.test import RequestFactory
from django.urls import reverse

from apps.products.models import Product
from apps.users.models import User

from .admin import OrderAdmin
from .fulfillment import change_order_status
from .models import Order, OrderEvent, OrderItem, PaymentEvent
from .payments import REFUND_STOCK_REVIEW_EVENT, update_payment_status

S = Order.Status
P = Order.PaymentStatus


@pytest.fixture
def manager(db):
    return User.objects.create_superuser(
        'order-actions-manager', 'order-actions-manager@example.test', 'unused-password'
    )


@pytest.fixture
def staff_client(client, manager):
    client.force_login(manager)
    return client


@pytest.fixture
def product(db):
    return Product.objects.create(
        name='Admin peonies', description='x', price=Decimal('20.00'), stock=50
    )


def _customer():
    number = User.objects.count()
    return User.objects.create_user(
        f'order-actions-customer-{number}',
        f'order-actions-customer-{number}@example.test',
        'unused-password',
    )


def reserved_order(product, quantity=2, **values):
    """A cash order whose stock was reserved at checkout, as create_order_from_cart leaves it."""
    values.setdefault('payment_method', Order.PaymentMethod.CASH)
    order = Order.objects.create(
        user=_customer(),
        total_price=product.price * quantity,
        shipping_address='Flower Street 1',
        phone='+998901234567',
        **values,
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=quantity,
    )
    Product.objects.filter(pk=product.pk).update(stock=product.stock - quantity)
    product.refresh_from_db()
    return order


def refunded_in_fulfilment(product, manager, status=S.PREPARING):
    """A cash order refunded after fulfilment started, through the real payment services."""
    order = reserved_order(product)
    change_order_status(order, status)
    update_payment_status(order, P.PAID, actor=manager, reason='Cash collected.')
    update_payment_status(order, P.REFUNDED, actor=manager, reason='Customer complaint.')
    order.refresh_from_db()
    assert order.status == status
    assert order.payment_status == P.REFUNDED
    assert order.inventory_released_at is None
    assert PaymentEvent.objects.filter(
        payment__order=order, event_type=REFUND_STOCK_REVIEW_EVENT
    ).exists()
    return order


def run_action(staff_client, action, orders, **data):
    return staff_client.post(
        reverse('admin:orders_order_changelist'),
        {'action': action, '_selected_action': [str(order.pk) for order in orders], **data},
    )


def test_status_action_records_the_staff_actor_in_the_order_history(manager, product):
    order = reserved_order(product, quantity=1)
    request = RequestFactory().post('/admin/orders/order/')
    request.user = manager
    request.session = {}
    request._messages = FallbackStorage(request)

    OrderAdmin(Order, AdminSite()).mark_confirmed(request, Order.objects.filter(pk=order.pk))

    event = OrderEvent.objects.get(order=order, kind=OrderEvent.Kind.STATUS_CHANGED)
    assert event.actor_id == manager.pk
    assert event.source == OrderEvent.Source.ADMIN
    assert (event.status_from, event.status_to) == (S.PENDING, S.CONFIRMED)


def test_order_page_shows_who_changed_the_status(staff_client, manager, product):
    order = reserved_order(product, quantity=1)
    run_action(staff_client, 'mark_confirmed', [order], index='0')

    response = staff_client.get(reverse('admin:orders_order_change', args=[order.pk]))

    assert response.status_code == 200
    inline = next(
        formset
        for formset in response.context['inline_admin_formsets']
        if formset.formset.model is OrderEvent
    )
    assert [field['name'] for field in inline.fields()] == [
        'kind',
        'source',
        'status_from',
        'status_to',
        'actor',
        'note',
        'metadata',
        'created_at',
    ]
    assert manager.email in response.content.decode()


def test_refund_filter_lists_orders_that_need_a_staff_decision(staff_client, manager, product):
    refunded = refunded_in_fulfilment(product, manager)
    refused = reserved_order(product, status=S.COURIER_PICKED_UP, payment_status=P.FAILED)
    reserved_order(product, status=S.DELIVERED, payment_status=P.REFUNDED)
    reserved_order(product, status=S.CANCELLED, payment_status=P.REFUNDED)
    reserved_order(product, status=S.PREPARING, payment_status=P.PAID)
    # A failed card payment before fulfilment expires on its own.
    reserved_order(
        product,
        status=S.PENDING,
        payment_status=P.FAILED,
        payment_method=Order.PaymentMethod.CARD,
    )

    response = staff_client.get(reverse('admin:orders_order_changelist'), {'attention': 'refund'})

    assert response.status_code == 200
    assert {order.pk for order in response.context['cl'].result_list} == {
        refunded.pk,
        refused.pk,
    }


def test_cancel_action_asks_for_a_reason_and_a_stock_decision_first(staff_client, manager, product):
    order = refunded_in_fulfilment(product, manager)

    response = run_action(staff_client, 'cancel_started_orders', [order], index='0')

    assert response.status_code == 200
    assert 'admin/orders/order/cancel_started_orders.html' in [
        template.name for template in response.templates
    ]
    assert f'#{order.pk}' in response.content.decode()
    order.refresh_from_db()
    assert order.status == S.PREPARING


def test_cancel_action_returns_refunded_stock_and_records_the_decision(
    staff_client, manager, product
):
    order = refunded_in_fulfilment(product, manager)
    paid = reserved_order(product, status=S.PREPARING)
    update_payment_status(paid, P.PAID, actor=manager, reason='Cash collected.')
    pending = reserved_order(product)
    stock_before = Product.objects.get(pk=product.pk).stock

    response = run_action(
        staff_client,
        'cancel_started_orders',
        [order, paid, pending],
        apply='1',
        reason='Refunded: bouquet not delivered',
        restock='1',
    )

    assert response.status_code == 302
    order.refresh_from_db()
    assert order.status == S.CANCELLED
    assert order.inventory_released_at is not None
    assert Product.objects.get(pk=product.pk).stock == stock_before + 2
    event = OrderEvent.objects.get(order=order, kind=OrderEvent.Kind.CANCELLED)
    assert event.actor_id == manager.pk
    assert event.source == OrderEvent.Source.ADMIN
    assert event.status_from == S.PREPARING
    assert event.note == 'Refunded: bouquet not delivered'
    assert event.metadata == {'restocked': True}
    assert LogEntry.objects.filter(
        object_id=str(order.pk), change_message__contains='Refunded: bouquet not delivered'
    ).exists()
    # Paid orders need a refund first; pending ones are not in fulfilment.
    paid.refresh_from_db()
    pending.refresh_from_db()
    assert (paid.status, pending.status) == (S.PREPARING, S.PENDING)
    assert not OrderEvent.objects.filter(
        order__in=(paid, pending), kind=OrderEvent.Kind.CANCELLED
    ).exists()


def test_cancel_action_can_write_off_a_refused_cash_delivery(staff_client, manager, product):
    order = reserved_order(product)
    change_order_status(order, S.COURIER_PICKED_UP)
    update_payment_status(order, P.FAILED, actor=manager, reason='Recipient refused the bouquet.')
    stock_before = Product.objects.get(pk=product.pk).stock

    response = run_action(
        staff_client,
        'cancel_started_orders',
        [order],
        apply='1',
        reason='Recipient refused; flowers discarded',
        restock='0',
    )

    assert response.status_code == 302
    order.refresh_from_db()
    assert order.status == S.CANCELLED
    assert order.inventory_released_at is not None
    assert Product.objects.get(pk=product.pk).stock == stock_before
    event = OrderEvent.objects.get(order=order, kind=OrderEvent.Kind.CANCELLED)
    assert event.metadata == {'restocked': False}
    assert event.actor_id == manager.pk


@pytest.mark.parametrize(
    'data',
    [
        {'reason': '   ', 'restock': '1'},
        {'reason': 'Refunded by Payme'},
    ],
    ids=['blank-reason', 'no-stock-decision'],
)
def test_cancel_action_requires_reason_and_stock_decision(staff_client, manager, product, data):
    order = refunded_in_fulfilment(product, manager)

    response = run_action(staff_client, 'cancel_started_orders', [order], apply='1', **data)

    assert response.status_code == 200
    assert response.context['form'].errors
    order.refresh_from_db()
    assert order.status == S.PREPARING
    assert not OrderEvent.objects.filter(order=order, kind=OrderEvent.Kind.CANCELLED).exists()


def test_cancel_action_is_hidden_from_staff_without_change_permission(client, product):
    viewer = User.objects.create_user(
        'order-actions-viewer', 'order-actions-viewer@example.test', 'pw', is_staff=True
    )
    viewer.user_permissions.add(
        Permission.objects.get(content_type__app_label='orders', codename='view_order')
    )
    client.force_login(viewer)

    response = client.get(reverse('admin:orders_order_changelist'))

    assert response.status_code == 200
    assert 'cancel_started_orders' not in response.content.decode()
