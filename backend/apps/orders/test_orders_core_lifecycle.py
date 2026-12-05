"""Explicit order transitions, including a staff exit for started orders that cannot complete."""

from decimal import Decimal

import pytest
from django.contrib.auth.models import Permission
from django.urls import reverse
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.products.models import Product
from apps.users.models import User

from .fulfillment import (
    ORDER_TRANSITIONS,
    cancel_order,
    can_transition,
    change_order_status,
)
from .models import ACTIVE_FULFILLMENT_STATUSES, Order, OrderEvent, OrderItem, PaymentAttempt

S = Order.Status


@pytest.fixture
def customer(db):
    return User.objects.create_user('lifecycle-customer', 'lifecycle-customer@example.test', 'pw')


@pytest.fixture
def staff(db):
    user = User.objects.create_user(
        'lifecycle-staff', 'lifecycle-staff@example.test', 'pw', is_staff=True
    )
    user.user_permissions.add(
        Permission.objects.get(content_type__app_label='orders', codename='change_order'),
        Permission.objects.get(content_type__app_label='orders', codename='view_order'),
    )
    return User.objects.get(pk=user.pk)


@pytest.fixture
def product(db):
    return Product.objects.create(name='Peony bunch', price='20.00', stock=5)


def make_order(customer, product, **values):
    order = Order.objects.create(
        user=customer,
        total_price=Decimal('40.00'),
        shipping_address='Flower Street 1',
        phone='+998901234567',
        **values,
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=2,
    )
    return order


def api(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def cancel_url(order):
    return reverse('order-cancel', args=[order.pk])


def test_transition_table_is_forward_only_with_cancellation_until_terminal():
    assert ORDER_TRANSITIONS[S.PENDING] == {
        S.CONFIRMED,
        S.PREPARING,
        S.COURIER_PICKED_UP,
        S.DELIVERED,
        S.CANCELLED,
    }
    assert ORDER_TRANSITIONS[S.PREPARING] == {S.COURIER_PICKED_UP, S.DELIVERED, S.CANCELLED}
    assert ORDER_TRANSITIONS[S.PROCESSING] == ORDER_TRANSITIONS[S.PREPARING]
    assert ORDER_TRANSITIONS[S.COURIER_PICKED_UP] == {S.DELIVERED, S.CANCELLED}
    assert ORDER_TRANSITIONS[S.SHIPPED] == ORDER_TRANSITIONS[S.COURIER_PICKED_UP]
    assert ORDER_TRANSITIONS[S.DELIVERED] == set()
    assert ORDER_TRANSITIONS[S.CANCELLED] == set()
    assert set(ORDER_TRANSITIONS) == set(S.values)
    assert not can_transition(S.PREPARING, S.CONFIRMED)
    assert not can_transition('unknown', S.CONFIRMED)


def test_delivery_queue_statuses_match_the_enum():
    assert set(ACTIVE_FULFILLMENT_STATUSES) == {
        S.PENDING,
        S.CONFIRMED,
        S.PREPARING,
        S.COURIER_PICKED_UP,
    }


@pytest.mark.django_db
def test_refunded_order_in_preparation_can_be_written_off_once_by_staff(customer, staff, product):
    # A refund recorded mid-fulfillment before refunds settled the order.
    order = make_order(
        customer,
        product,
        status=S.PREPARING,
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=Order.PaymentStatus.REFUNDED,
        payment_provider='payme',
    )
    client = api(staff)

    advance = client.patch(
        reverse('order-status-update', args=[order.pk]),
        {'status': S.COURIER_PICKED_UP},
        format='json',
    )
    assert advance.status_code == 400
    assert advance.data['status'] == 'Online/card payment must be verified before fulfillment.'

    missing_choice = client.post(cancel_url(order), {'reason': 'Refunded by Payme'}, format='json')
    assert missing_choice.status_code == 400
    assert 'restock' in missing_choice.data

    response = client.post(
        cancel_url(order), {'reason': 'Refunded by Payme', 'restock': False}, format='json'
    )
    assert response.status_code == 200, response.data
    assert response.data['status'] == S.CANCELLED
    order.refresh_from_db()
    product.refresh_from_db()
    assert order.inventory_released_at is not None
    assert product.stock == 5  # written off: the flowers were already cut

    again = client.post(
        cancel_url(order), {'reason': 'Refunded by Payme', 'restock': True}, format='json'
    )
    assert again.status_code == 200
    product.refresh_from_db()
    assert product.stock == 5

    event = OrderEvent.objects.get(order=order, kind=OrderEvent.Kind.CANCELLED)
    assert (event.actor, event.source, event.status_from, event.status_to) == (
        staff,
        OrderEvent.Source.ADMIN,
        S.PREPARING,
        S.CANCELLED,
    )
    assert event.note == 'Refunded by Payme'
    assert event.metadata == {'restocked': False}
    with pytest.raises(ValidationError):
        change_order_status(order, S.DELIVERED)


@pytest.mark.django_db
def test_refused_cash_delivery_returns_flowers_to_stock(customer, staff, product):
    order = make_order(customer, product, status=S.COURIER_PICKED_UP)
    assert order.payment_status == Order.PaymentStatus.UNPAID

    response = api(staff).post(
        cancel_url(order),
        {'reason': 'Recipient refused the bouquet', 'restock': True},
        format='json',
    )

    assert response.status_code == 200, response.data
    order.refresh_from_db()
    product.refresh_from_db()
    assert order.status == S.CANCELLED
    assert order.inventory_released_at is not None
    assert product.stock == 7
    event = order.order_events.get(kind=OrderEvent.Kind.CANCELLED)
    assert event.actor == staff
    assert event.status_from == S.COURIER_PICKED_UP
    assert event.metadata == {'restocked': True}


@pytest.mark.django_db
def test_form_post_without_restock_choice_is_not_a_silent_write_off(customer, staff, product):
    order = make_order(customer, product, status=S.PREPARING)
    response = api(staff).post(cancel_url(order), {'reason': 'Refused'})
    assert response.status_code == 400
    assert 'restock' in response.data
    order.refresh_from_db()
    assert order.status == S.PREPARING


@pytest.mark.django_db
def test_started_order_cancellation_requires_a_reason(customer, staff, product):
    order = make_order(customer, product, status=S.PREPARING)
    response = api(staff).post(cancel_url(order), {'reason': '   ', 'restock': True}, format='json')
    assert response.status_code == 400
    assert 'reason' in response.data
    assert not order.order_events.exists()


@pytest.mark.django_db
def test_customer_cannot_cancel_a_started_order(customer, product):
    order = make_order(customer, product, status=S.PREPARING)
    response = api(customer).post(
        cancel_url(order), {'reason': 'Changed my mind', 'restock': True}, format='json'
    )
    assert response.status_code == 400
    assert response.data['order'] == 'This order is already being fulfilled.'
    order.refresh_from_db()
    assert order.status == S.PREPARING


@pytest.mark.django_db
def test_paid_started_order_needs_a_refund_first(customer, staff, product):
    order = make_order(
        customer,
        product,
        status=S.COURIER_PICKED_UP,
        payment_method=Order.PaymentMethod.CARD,
        payment_status=Order.PaymentStatus.PAID,
    )
    response = api(staff).post(
        cancel_url(order), {'reason': 'Failed delivery', 'restock': True}, format='json'
    )
    assert response.status_code == 400
    assert response.data['order'] == 'Paid orders require a refund before cancellation.'


@pytest.mark.django_db
def test_delivered_order_stays_terminal(customer, staff, product):
    order = make_order(customer, product, status=S.DELIVERED)
    response = api(staff).post(cancel_url(order), {'reason': 'x', 'restock': True}, format='json')
    assert response.status_code == 400
    order.refresh_from_db()
    assert order.status == S.DELIVERED


@pytest.mark.django_db
def test_payment_in_flight_blocks_started_order_cancellation(customer, staff, product):
    order = make_order(
        customer,
        product,
        status=S.PREPARING,
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=Order.PaymentStatus.PENDING,
    )
    PaymentAttempt.objects.create(
        order=order,
        provider='payme',
        amount='506000.00',
        idempotency_key='in-flight',
        status=PaymentAttempt.Status.PROCESSING,
    )
    with pytest.raises(ValidationError) as exc:
        cancel_order(
            order,
            source=OrderEvent.Source.ADMIN,
            actor=staff,
            reason='Refund requested',
            restock=True,
        )
    assert 'in progress' in str(exc.value.detail['order'])
    order.refresh_from_db()
    assert order.status == S.PREPARING


@pytest.mark.django_db
def test_unstarted_payment_attempt_is_cancelled_with_the_order(customer, staff, product):
    order = make_order(
        customer,
        product,
        status=S.PREPARING,
        payment_method=Order.PaymentMethod.ONLINE,
        payment_status=Order.PaymentStatus.PENDING,
    )
    attempt = PaymentAttempt.objects.create(
        order=order,
        provider='payme',
        amount='506000.00',
        idempotency_key='retry-after-refund',
        status=PaymentAttempt.Status.PENDING,
    )

    cancelled = cancel_order(
        order, source=OrderEvent.Source.ADMIN, actor=staff, reason='Refund issued', restock=True
    )

    attempt.refresh_from_db()
    assert cancelled.status == S.CANCELLED
    assert attempt.status == PaymentAttempt.Status.CANCELLED
    assert attempt.events.get().actor == staff
