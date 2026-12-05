"""Checkout limits that stop one account from holding stock with unpaid orders."""

from datetime import timedelta

import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.marketplace.models import PromoCode
from apps.products.models import Product
from apps.users.models import User

from .models import Order

pytestmark = pytest.mark.django_db


@pytest.fixture
def shopper():
    user = User.objects.create_user('limits-shopper', 'limits-shopper@example.test', 'pw')
    product = Product.objects.create(name='Limit tulips', price='20.00', stock=50)
    cart = Cart.objects.create(user=user)
    item = CartItem.objects.create(cart=cart, product=product, quantity=2)
    client = APIClient()
    client.force_authenticate(user)
    return client, user, product, item


def payload(**overrides):
    body = {
        'delivery_address': 'Amir Temur 1',
        'phone': '+998901234567',
        'delivery_date': (timezone.localdate() + timedelta(days=2)).isoformat(),
        'payment_method': Order.PaymentMethod.CASH,
    }
    body.update(overrides)
    return body


def open_cash_order(user, **fields):
    values = {
        'user': user,
        'total_price': '10.00',
        'shipping_address': 'Street',
        'phone': '+998901234567',
        'payment_method': Order.PaymentMethod.CASH,
        'payment_status': Order.PaymentStatus.UNPAID,
        'status': Order.Status.PENDING,
    }
    values.update(fields)
    return Order.objects.create(**values)


def assert_nothing_reserved(user, product, quantity):
    product.refresh_from_db()
    assert product.stock == 50
    assert CartItem.objects.get(cart__user=user, product=product).quantity == quantity


def test_cart_line_above_the_quantity_cap_cannot_be_checked_out(shopper):
    client, user, product, item = shopper
    # A cart line written before the cap existed (or through another path).
    CartItem.objects.filter(pk=item.pk).update(quantity=11)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 400
    assert response.data['quantity'] == ['You can order at most 10 of "Limit tulips" at a time.']
    assert not Order.objects.filter(user=user).exists()
    assert_nothing_reserved(user, product, 11)


def test_quantity_cap_is_configurable(shopper, settings):
    settings.CART_MAX_ITEM_QUANTITY = 1
    client, user, product, _ = shopper

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 400
    assert 'at most 1 of' in response.data['quantity'][0]
    assert_nothing_reserved(user, product, 2)


def test_quantity_at_the_cap_is_accepted(shopper):
    client, user, product, item = shopper
    CartItem.objects.filter(pk=item.pk).update(quantity=10)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 201, response.data
    product.refresh_from_db()
    assert product.stock == 40


def test_open_unpaid_cash_orders_are_capped_per_customer(shopper):
    client, user, product, _ = shopper
    for _ in range(3):
        open_cash_order(user)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 400
    assert response.data['payment_method'] == [
        'You can have at most 3 unpaid cash-on-delivery orders in progress. Wait until '
        'one is delivered or cancelled, or choose another payment method.'
    ]
    assert Order.objects.filter(user=user).count() == 3
    assert_nothing_reserved(user, product, 2)


@pytest.mark.parametrize(
    'status',
    [Order.Status.CONFIRMED, Order.Status.PREPARING, Order.Status.COURIER_PICKED_UP],
)
def test_orders_in_fulfillment_still_count_as_open(shopper, settings, status):
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 1
    client, user, product, _ = shopper
    open_cash_order(user, status=status)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 400
    assert 'payment_method' in response.data
    assert_nothing_reserved(user, product, 2)


def test_closed_paid_and_other_orders_do_not_count(shopper):
    client, user, product, _ = shopper
    stranger = User.objects.create_user('limits-stranger', 'limits-stranger@example.test')
    open_cash_order(user, status=Order.Status.DELIVERED)
    open_cash_order(user, status=Order.Status.CANCELLED)
    open_cash_order(user, payment_status=Order.PaymentStatus.PAID)
    open_cash_order(user, payment_status=Order.PaymentStatus.NOT_REQUIRED, total_price='0.00')
    open_cash_order(user, inventory_released_at=timezone.now())
    open_cash_order(
        user,
        payment_method=Order.PaymentMethod.CARD,
        payment_status=Order.PaymentStatus.PENDING,
    )
    for _ in range(3):
        open_cash_order(stranger)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 201, response.data
    product.refresh_from_db()
    assert product.stock == 48


def test_card_checkout_is_allowed_at_the_cash_order_cap(shopper, settings):
    settings.PAYMENT_PROVIDER = 'test'
    settings.PAYMENT_TEST_MODE_ENABLED = True
    client, user, _, _ = shopper
    for _ in range(3):
        open_cash_order(user)

    response = client.post(
        reverse('order-create'), payload(payment_method=Order.PaymentMethod.CARD), format='json'
    )

    assert response.status_code == 201, response.data
    assert response.data['payment_method'] == Order.PaymentMethod.CARD


def test_fully_discounted_cash_order_is_not_an_unpaid_reservation(shopper):
    client, user, _, _ = shopper
    PromoCode.objects.create(code='ALLFREE', discount_type='percent', discount_value='100.00')
    for _ in range(3):
        open_cash_order(user)

    response = client.post(reverse('order-create'), payload(promo_code='ALLFREE'), format='json')

    assert response.status_code == 201, response.data
    assert response.data['payment_status'] == Order.PaymentStatus.NOT_REQUIRED


def test_open_cash_order_cap_is_configurable(shopper, settings):
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 4
    client, user, _, _ = shopper
    for _ in range(3):
        open_cash_order(user)

    response = client.post(reverse('order-create'), payload(), format='json')

    assert response.status_code == 201, response.data


def test_cap_counts_orders_created_through_checkout(shopper, settings):
    settings.MAX_OPEN_CASH_ORDERS_PER_CUSTOMER = 1
    client, user, product, _ = shopper

    first = client.post(reverse('order-create'), payload(), format='json')
    assert first.status_code == 201, first.data
    CartItem.objects.create(cart=Cart.objects.get(user=user), product=product, quantity=1)
    second = client.post(reverse('order-create'), payload(), format='json')

    assert second.status_code == 400
    assert 'payment_method' in second.data
    cancelled = client.post(reverse('order-cancel', args=[first.data['id']]), {}, format='json')
    assert cancelled.status_code == 200, cancelled.data
    third = client.post(reverse('order-create'), payload(), format='json')
    assert third.status_code == 201, third.data
