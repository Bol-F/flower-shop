"""Staff and customer changes to an order are recorded with who made them and why."""

from decimal import Decimal

import pytest
from django.contrib.auth.models import Permission
from django.db import IntegrityError, transaction
from django.urls import reverse
from rest_framework.test import APIClient

from apps.users.models import User

from .fulfillment import change_order_status
from .models import Order, OrderEvent, PaymentEvent
from .serializers import UpdatePaymentStatusSerializer

S = Order.Status


@pytest.fixture
def customer(db):
    return User.objects.create_user('audit-customer', 'audit-customer@example.test', 'pw')


@pytest.fixture
def staff(db):
    user = User.objects.create_user('audit-staff', 'audit-staff@example.test', 'pw', is_staff=True)
    user.user_permissions.add(
        Permission.objects.get(content_type__app_label='orders', codename='change_order')
    )
    return User.objects.get(pk=user.pk)


@pytest.fixture
def order(customer):
    return Order.objects.create(
        user=customer,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street 2',
        phone='+998901234567',
    )


def api(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


@pytest.mark.django_db
def test_api_status_changes_record_the_staff_actor(staff, order):
    client = api(staff)
    url = reverse('order-status-update', args=[order.pk])

    assert client.patch(url, {'status': S.CONFIRMED}, format='json').status_code == 200
    assert client.patch(url, {'status': S.CONFIRMED}, format='json').status_code == 200  # no-op
    assert client.patch(url, {'status': S.PENDING}, format='json').status_code == 400
    assert client.patch(url, {'status': S.COURIER_PICKED_UP}, format='json').status_code == 200

    events = list(
        order.order_events.values_list('kind', 'source', 'actor', 'status_from', 'status_to')
    )
    assert events == [
        (OrderEvent.Kind.STATUS_CHANGED, OrderEvent.Source.ADMIN, staff.pk, S.PENDING, S.CONFIRMED),
        (
            OrderEvent.Kind.STATUS_CHANGED,
            OrderEvent.Source.ADMIN,
            staff.pk,
            S.CONFIRMED,
            S.COURIER_PICKED_UP,
        ),
    ]


@pytest.mark.django_db
def test_service_callers_without_actor_are_recorded_as_system(order):
    change_order_status(order, S.CONFIRMED)
    event = order.order_events.get()
    assert (event.source, event.actor) == (OrderEvent.Source.SYSTEM, None)


@pytest.mark.django_db
def test_staff_cancel_of_a_cash_order_is_recorded(staff, order):
    Order.objects.filter(pk=order.pk).update(status=S.CONFIRMED)

    response = api(staff).post(reverse('order-cancel', args=[order.pk]), {}, format='json')

    assert response.status_code == 200
    assert not PaymentEvent.objects.exists()  # cash: there is no payment attempt to cancel
    event = OrderEvent.objects.get(order=order)
    assert event.kind == OrderEvent.Kind.CANCELLED
    assert (event.actor, event.source) == (staff, OrderEvent.Source.ADMIN)
    assert (event.status_from, event.status_to) == (S.CONFIRMED, S.CANCELLED)
    assert event.note == 'Cancelled by staff.'
    assert event.metadata == {'restocked': True}

    # Repeating the cancellation changes nothing and adds no history.
    assert api(staff).post(reverse('order-cancel', args=[order.pk])).status_code == 200
    assert OrderEvent.objects.filter(order=order).count() == 1


@pytest.mark.django_db
def test_customer_cancel_records_the_customer_and_their_reason(customer, order):
    response = api(customer).post(
        reverse('order-cancel', args=[order.pk]), {'reason': 'Wrong address'}, format='json'
    )
    assert response.status_code == 200
    event = order.order_events.get()
    assert (event.actor, event.source, event.note) == (
        customer,
        OrderEvent.Source.CUSTOMER,
        'Wrong address',
    )


@pytest.mark.django_db
@pytest.mark.parametrize('body', [{}, {'reason': ''}, {'reason': '   '}])
def test_cash_payment_adjustment_requires_a_real_reason(staff, order, body):
    response = api(staff).patch(
        reverse('order-payment-status-update', args=[order.pk]),
        {'payment_status': Order.PaymentStatus.PAID, **body},
        format='json',
    )
    assert response.status_code == 400
    assert 'reason' in response.data
    order.refresh_from_db()
    assert order.payment_status == Order.PaymentStatus.UNPAID
    assert not PaymentEvent.objects.exists()


@pytest.mark.parametrize('body', [{}, {'reason': ''}, {'reason': '   '}])
def test_payment_status_serializer_has_no_boilerplate_reason(body):
    serializer = UpdatePaymentStatusSerializer(
        data={'payment_status': Order.PaymentStatus.PAID, **body}
    )
    assert not serializer.is_valid()
    assert 'reason' in serializer.errors


@pytest.mark.django_db
def test_cash_payment_adjustment_stores_the_given_reason(staff, order):
    response = api(staff).patch(
        reverse('order-payment-status-update', args=[order.pk]),
        {'payment_status': Order.PaymentStatus.PAID, 'reason': '  Courier handed in cash  '},
        format='json',
    )
    assert response.status_code == 200
    event = PaymentEvent.objects.get()
    assert (event.message, event.actor) == ('Courier handed in cash', staff)


@pytest.mark.django_db
def test_history_keeps_repeated_changes_but_one_no_payment_marker(order):
    for kind in (OrderEvent.Kind.STATUS_CHANGED, OrderEvent.Kind.STATUS_CHANGED):
        OrderEvent.record(order, kind, source=OrderEvent.Source.SYSTEM)
    OrderEvent.record(order, OrderEvent.Kind.NO_PAYMENT_REQUIRED, source=OrderEvent.Source.SYSTEM)
    with pytest.raises(IntegrityError), transaction.atomic():
        OrderEvent.record(
            order, OrderEvent.Kind.NO_PAYMENT_REQUIRED, source=OrderEvent.Source.SYSTEM
        )
    assert order.order_events.count() == 3


@pytest.mark.django_db
def test_deleting_a_staff_account_keeps_the_history(staff, order):
    change_order_status(order, S.CONFIRMED, actor=staff, source=OrderEvent.Source.ADMIN)
    staff.delete()
    event = order.order_events.get()
    assert event.actor is None
    assert event.source == OrderEvent.Source.ADMIN
