"""Order administration must preserve verified payment and dispatch updates."""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Event
from unittest.mock import patch

import pytest
from django.contrib import admin
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import RequestFactory
from django.urls import reverse
from django.utils import timezone

from apps.common.test_admin_order_reschedule import opened_form_data

from .fulfillment import cancel_order
from .models import Order
from .tasks import release_expired_reservations
from .test_transaction_races import isolated_connection


@pytest.fixture
def order_admin_context(db):
    manager = get_user_model().objects.create_superuser(
        username='order-edit-manager', email='order-edit-manager@example.test', password='test'
    )
    order = Order.objects.create(
        user=manager,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street',
        phone='+998901234567',
        payment_method=Order.PaymentMethod.CARD,
        payment_status=Order.PaymentStatus.PENDING,
    )
    request = RequestFactory().post(f'/admin/orders/order/{order.pk}/change/')
    request.user = manager
    return admin.site._registry[Order], request, order


def edit_form(model_admin, request, order, **changes):
    form_type = model_admin.get_form(request, obj=order)
    return form_type(
        data={'shipping_address': order.shipping_address, 'phone': order.phone, **changes},
        instance=order,
    )


def test_note_edit_preserves_verified_payment_and_fulfillment(order_admin_context):
    model_admin, request, order = order_admin_context
    form = edit_form(model_admin, request, order, notes='Use the side entrance')
    assert form.is_valid(), form.errors
    edited = form.save(commit=False)
    paid_at = timezone.now()
    Order.objects.filter(pk=order.pk).update(
        status=Order.Status.DELIVERED,
        payment_status=Order.PaymentStatus.PAID,
        payment_provider='payme',
        payment_reference='verified-reference',
        paid_at=paid_at,
        delivered_at=paid_at,
        loyalty_points_earned=25,
    )

    model_admin.save_model(request, edited, form, change=True)

    order.refresh_from_db()
    assert order.notes == 'Use the side entrance'
    assert order.status == Order.Status.DELIVERED
    assert order.payment_status == Order.PaymentStatus.PAID
    assert order.payment_provider == 'payme'
    assert order.payment_reference == 'verified-reference'
    assert order.paid_at == paid_at
    assert order.delivered_at == paid_at
    assert order.loyalty_points_earned == 25


def test_note_edit_preserves_address_changed_by_another_editor(order_admin_context):
    model_admin, request, order = order_admin_context
    form = edit_form(model_admin, request, order, notes='Handle gently')
    assert form.is_valid(), form.errors
    Order.objects.filter(pk=order.pk).update(shipping_address='New dispatch address')

    model_admin.save_model(request, form.save(commit=False), form, change=True)

    order.refresh_from_db()
    assert order.notes == 'Handle gently'
    assert order.shipping_address == 'New dispatch address'


def test_terminal_transition_prevents_stale_address_changes(order_admin_context):
    model_admin, request, order = order_admin_context
    form = edit_form(model_admin, request, order, shipping_address='Too late', notes='Archive note')
    assert form.is_valid(), form.errors
    Order.objects.filter(pk=order.pk).update(status=Order.Status.DELIVERED)

    model_admin.save_model(request, form.save(commit=False), form, change=True)

    order.refresh_from_db()
    assert order.status == Order.Status.DELIVERED
    assert order.shipping_address == 'Flower Street'
    assert order.notes == 'Archive note'


def test_real_admin_change_form_saves_delivery_notes(order_admin_context, client):
    _, request, order = order_admin_context
    client.force_login(request.user)
    url = reverse('admin:orders_order_change', args=[order.pk])
    response = client.get(url)
    assert response.status_code == 200
    data = {
        'shipping_address': 'Updated dispatch address',
        'phone': order.phone,
        'notes': 'Saved through administration',
        '_save': 'Save',
    }
    for inline in response.context['inline_admin_formsets']:
        for field in inline.formset.management_form:
            data[field.html_name] = field.value()

    response = client.post(url, data)

    assert response.status_code == 302
    order.refresh_from_db()
    assert order.shipping_address == 'Updated dispatch address'
    assert order.notes == 'Saved through administration'
    assert order.payment_status == Order.PaymentStatus.PENDING


@pytest.mark.django_db(transaction=True)
def test_reschedule_that_waited_for_the_sweep_to_cancel_is_refused(order_admin_context, client):
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row locks required')
    _, request, order = order_admin_context
    overdue = timezone.localdate() - timedelta(days=2)
    Order.objects.filter(pk=order.pk).update(
        delivery_date=overdue, delivery_time_slot=Order.DeliveryTimeSlot.EVENING
    )
    client.force_login(request.user)
    url = reverse('admin:orders_order_change', args=[order.pk])
    data = opened_form_data(
        client.get(url), delivery_date=(timezone.localdate() + timedelta(days=2)).isoformat()
    )
    order_locked, finish_sweep = Event(), Event()

    def cancel_once_staff_are_waiting(*args, **kwargs):
        order_locked.set()
        assert finish_sweep.wait(timeout=8)
        return cancel_order(*args, **kwargs)

    def staff_request_is_waiting():
        with connection.cursor() as cursor:
            cursor.execute(
                'SELECT EXISTS (SELECT 1 FROM pg_stat_activity'
                " WHERE datname = current_database() AND wait_event_type = 'Lock')"
            )
            return cursor.fetchone()[0]

    with (
        patch('apps.orders.tasks.cancel_order', side_effect=cancel_once_staff_are_waiting),
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        sweep = pool.submit(isolated_connection(release_expired_reservations))
        try:
            assert order_locked.wait(timeout=5)
            save = pool.submit(isolated_connection(client.post), url, data)
            deadline = time.monotonic() + 5
            while not (waiting := staff_request_is_waiting()) and time.monotonic() < deadline:
                time.sleep(0.01)
            assert waiting, 'Saving must wait for the order lock that the sweep holds.'
        finally:
            finish_sweep.set()
        assert sweep.result(timeout=10) == 1
        response = save.result(timeout=10)

    assert response.status_code == 200
    (error,) = response.context['adminform'].form.non_field_errors().as_data()
    assert error.code == 'order_closed'
    order.refresh_from_db()
    assert order.status == Order.Status.CANCELLED
    assert order.delivery_date == overdue
