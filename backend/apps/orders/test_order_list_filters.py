"""The order list filters on the server, so staff can reach any order, not only the newest page."""

from datetime import date
from decimal import Decimal

import pytest
from django.contrib.auth.models import Permission
from django.urls import reverse
from rest_framework.test import APIClient

from apps.marketplace.models import City, Courier
from apps.users.models import User

from .models import DeliveryZone, Order

S = Order.Status
P = Order.PaymentStatus


def _user(username, *permissions, **values):
    user = User.objects.create_user(username, f'{username}@example.test', 'pw', **values)
    for name in permissions:
        app_label, codename = name.split('.')
        user.user_permissions.add(
            Permission.objects.get(content_type__app_label=app_label, codename=codename)
        )
    return User.objects.get(pk=user.pk)


@pytest.fixture
def customer(db):
    return _user('filter-customer')


@pytest.fixture
def staff_client(db):
    client = APIClient()
    client.force_authenticate(_user('filter-staff', 'orders.view_order', is_staff=True))
    return client


@pytest.fixture
def tashkent(db):
    return City.objects.create(name='Filter Tashkent', slug='filter-tashkent')


@pytest.fixture
def zone(tashkent):
    return DeliveryZone.objects.create(name='Filter Chilanzar', city=tashkent)


@pytest.fixture
def courier(db):
    return Courier.objects.create(user=_user('filter-courier'))


def make_order(user, **values):
    return Order.objects.create(
        user=user,
        total_price=Decimal('10.00'),
        shipping_address='Flower Street 1',
        phone='+998901234567',
        **values,
    )


def listed(client, **params):
    response = client.get(reverse('order-list'), params)
    assert response.status_code == 200, response.data
    return {row['id'] for row in response.data['results']}


def test_staff_filter_by_status_and_payment(staff_client, customer):
    paid_cash = make_order(
        customer,
        status=S.PREPARING,
        payment_method=Order.PaymentMethod.CASH,
        payment_status=P.PAID,
    )
    unpaid_cash = make_order(customer, status=S.PREPARING, payment_method=Order.PaymentMethod.CASH)
    card = make_order(
        customer,
        status=S.PENDING,
        payment_method=Order.PaymentMethod.CARD,
        payment_status=P.PENDING,
    )

    assert listed(staff_client, status=S.PREPARING) == {paid_cash.pk, unpaid_cash.pk}
    assert listed(staff_client, payment_method=Order.PaymentMethod.CARD) == {card.pk}
    assert listed(staff_client, status=S.PREPARING, payment_status=P.UNPAID) == {unpaid_cash.pk}


def test_staff_filter_by_delivery_date(staff_client, customer):
    today = make_order(customer, delivery_date=date(2026, 12, 5))
    make_order(customer, delivery_date=date(2026, 12, 6))
    make_order(customer)

    assert listed(staff_client, delivery_date='2026-12-05') == {today.pk}


def test_relations_filter_by_id_or_by_none(staff_client, customer, tashkent, zone, courier):
    assigned = make_order(customer, city=tashkent, delivery_zone=zone, assigned_courier=courier)
    unassigned = make_order(customer)

    assert listed(staff_client, delivery_zone=zone.pk) == {assigned.pk}
    assert listed(staff_client, delivery_zone='none') == {unassigned.pk}
    assert listed(staff_client, assigned_courier=courier.pk) == {assigned.pk}
    assert listed(staff_client, assigned_courier='none') == {unassigned.pk}
    assert listed(staff_client, city=tashkent.slug) == {assigned.pk}
    assert listed(staff_client, city='none') == {unassigned.pk}


def test_filters_never_widen_a_customers_own_history(customer):
    own = make_order(customer, status=S.PENDING)
    make_order(_user('filter-other'), status=S.PENDING)
    client = APIClient()
    client.force_authenticate(customer)

    assert listed(client, status=S.PENDING) == {own.pk}
    assert listed(client, delivery_zone='none') == {own.pk}


def test_needs_decision_lists_the_admin_refund_attention_orders(staff_client, customer):
    refunded = make_order(customer, status=S.PREPARING, payment_status=P.REFUNDED)
    refunded_before_fulfilment = make_order(customer, status=S.CONFIRMED, payment_status=P.REFUNDED)
    refused = make_order(customer, status=S.COURIER_PICKED_UP, payment_status=P.FAILED)
    finished = {
        make_order(customer, status=S.DELIVERED, payment_status=P.REFUNDED).pk,
        make_order(customer, status=S.CANCELLED, payment_status=P.REFUNDED).pk,
    }
    paid = make_order(customer, status=S.PREPARING, payment_status=P.PAID)
    # A failed card payment before fulfilment expires on its own.
    failed_card = make_order(
        customer,
        status=S.PENDING,
        payment_status=P.FAILED,
        payment_method=Order.PaymentMethod.CARD,
    )
    deciding = {refunded.pk, refunded_before_fulfilment.pk, refused.pk}

    assert listed(staff_client, needs_decision='true') == deciding
    assert listed(staff_client, needs_decision='false') == {paid.pk, failed_card.pk, *finished}
    assert listed(staff_client, needs_decision='true', status=S.PREPARING) == {refunded.pk}


@pytest.mark.parametrize(
    'params',
    [
        {'status': 'lost'},
        {'payment_status': 'maybe'},
        {'delivery_date': 'tomorrow'},
        {'delivery_zone': 'abc'},
        {'delivery_zone': '0'},
        {'delivery_zone': '-1'},
        # str.isdigit() accepts these, but int() rejects them.
        {'assigned_courier': '²'},
        {'assigned_courier': '١٢'},
        # Past the 64-bit primary key range.
        {'assigned_courier': '9' * 30},
        {'needs_decision': 'yes'},
    ],
    ids=[
        'unknown-status',
        'unknown-payment-status',
        'bad-date',
        'non-numeric-id',
        'zero-id',
        'negative-id',
        'superscript-digit',
        'non-ascii-digits',
        'id-out-of-range',
        'needs-decision-not-a-boolean',
    ],
)
def test_invalid_filter_values_are_a_400_not_a_server_error(staff_client, customer, params):
    make_order(customer)

    response = staff_client.get(reverse('order-list'), params)

    assert response.status_code == 400
    assert set(response.data) == set(params)


def test_missing_city_vendor_and_courier_are_null_not_left_out(staff_client, customer, courier):
    bare = make_order(customer)
    assigned = make_order(customer, assigned_courier=courier)

    response = staff_client.get(reverse('order-list'))

    assert response.status_code == 200, response.data
    rows = {row['id']: row for row in response.data['results']}
    # The staff screen treats a missing key as a courier (it rendered "Courier undefined").
    for key in (
        'city_name',
        'city_slug',
        'vendor_name',
        'vendor_slug',
        'assigned_courier_id',
        'assigned_courier_name',
    ):
        assert key in rows[bare.id] and rows[bare.id][key] is None, key
    assert rows[assigned.id]['assigned_courier_id'] == courier.id
    assert rows[assigned.id]['assigned_courier_name'] == 'filter-courier'
