"""``manage.py release_expired_reservations`` runs the beat task's logic in-process."""

from datetime import timedelta
from io import StringIO

import pytest
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone

from apps.products.models import Product
from apps.users.models import User

from .models import Order, OrderEvent, OrderItem, PaymentAttempt


def abandoned_checkout(label, *, age, payment_method=Order.PaymentMethod.CARD):
    user = User.objects.create_user(username=label, email=f'{label}@example.test')
    product = Product.objects.create(
        name=f'{label} tulips', description='Tulips', price='4.00', stock=1
    )
    cash = payment_method == Order.PaymentMethod.CASH
    order = Order.objects.create(
        user=user,
        total_price='12.00',
        shipping_address='Tashkent',
        phone='+998901234567',
        payment_method=payment_method,
        payment_status=Order.PaymentStatus.UNPAID if cash else Order.PaymentStatus.PENDING,
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        product_price=product.price,
        quantity=3,
    )
    if not cash:
        PaymentAttempt.objects.create(
            order=order,
            provider='payme',
            amount='151800.00',
            status=PaymentAttempt.Status.PENDING,
            idempotency_key=f'{label}-checkout',
        )
    Order.objects.filter(pk=order.pk).update(updated_at=timezone.now() - age)
    return order, product


def run_command():
    out = StringIO()
    call_command('release_expired_reservations', stdout=out)
    return out.getvalue().strip()


@pytest.mark.django_db
@override_settings(PAYMENT_RESERVATION_TTL_MINUTES=60)
def test_command_releases_expired_reservations_once_and_reports_the_count():
    expired, expired_product = abandoned_checkout('expired', age=timedelta(hours=2))
    fresh, fresh_product = abandoned_checkout('fresh', age=timedelta(minutes=5))
    cash, cash_product = abandoned_checkout(
        'cash', age=timedelta(days=2), payment_method=Order.PaymentMethod.CASH
    )

    assert run_command() == 'Released 1 expired reservation.'
    assert run_command() == 'Released 0 expired reservations.'

    for order in (expired, fresh, cash):
        order.refresh_from_db()
    for product in (expired_product, fresh_product, cash_product):
        product.refresh_from_db()
    assert expired.status == Order.Status.CANCELLED
    assert expired.inventory_released_at is not None
    assert expired_product.stock == 4
    assert expired.payments.get().status == PaymentAttempt.Status.CANCELLED
    assert list(expired.order_events.values_list('kind', 'source', 'status_from')) == [
        (OrderEvent.Kind.CANCELLED, OrderEvent.Source.SYSTEM, Order.Status.PENDING)
    ]
    assert (fresh.status, fresh.inventory_released_at, fresh_product.stock) == (
        Order.Status.PENDING,
        None,
        1,
    )
    assert (cash.status, cash.inventory_released_at, cash_product.stock) == (
        Order.Status.PENDING,
        None,
        1,
    )


@pytest.mark.django_db
@override_settings(PAYMENT_RESERVATION_TTL_MINUTES=60)
def test_command_skips_an_order_whose_provider_confirmation_is_in_progress():
    order, product = abandoned_checkout('processing', age=timedelta(hours=2))
    PaymentAttempt.objects.filter(order=order).update(
        status=PaymentAttempt.Status.PROCESSING, external_payment_id='f' * 24
    )

    assert run_command() == 'Released 0 expired reservations.'

    order.refresh_from_db()
    product.refresh_from_db()
    assert order.inventory_released_at is None
    assert product.stock == 1
