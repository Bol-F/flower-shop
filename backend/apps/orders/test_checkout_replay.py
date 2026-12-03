from datetime import timedelta
from uuid import uuid4

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.marketplace.models import PromoCode
from apps.products.models import Product
from apps.users.models import User

from .fulfillment import change_order_status
from .models import Order, OrderEvent, PaymentAttempt


@pytest.fixture
def checkout(db):
    user = User.objects.create_user('checkout-replay', 'checkout-replay@example.test')
    product = Product.objects.create(name='Garden roses', price='50.00', stock=3)
    cart = Cart.objects.create(user=user)
    CartItem.objects.create(cart=cart, product=product, quantity=1)
    promo = PromoCode.objects.create(
        code='FULLGIFT',
        discount_type=PromoCode.DiscountType.PERCENT,
        discount_value='100.00',
        usage_limit=1,
    )
    payload = {
        'checkout_id': str(uuid4()),
        'delivery_address': 'Test address',
        'phone': '+998901234567',
        'delivery_date': (timezone.localdate() + timedelta(days=2)).isoformat(),
        'payment_method': Order.PaymentMethod.CARD,
        'promo_code': promo.code,
    }
    client = APIClient()
    client.force_authenticate(user)
    return client, user, cart, product, promo, payload


@pytest.mark.parametrize('method', [Order.PaymentMethod.CASH, Order.PaymentMethod.CARD])
def test_zero_total_checkout_waives_payment_and_can_be_fulfilled(checkout, settings, method):
    settings.PAYMENT_TEST_MODE_ENABLED = False
    client, user, cart, product, promo, payload = checkout
    response = client.post(
        reverse('order-create'), {**payload, 'payment_method': method}, format='json'
    )

    assert response.status_code == 201, response.data
    assert response.data['total_price'] == '0.00'
    assert response.data['payment_status'] == Order.PaymentStatus.NOT_REQUIRED
    assert response.data['latest_payment'] is None
    assert response.data['paid_at'] is None
    order = Order.objects.get(pk=response.data['id'])
    assert order.order_events.get().kind == OrderEvent.Kind.NO_PAYMENT_REQUIRED
    assert client.post(reverse('payment-initialize', args=[order.pk]), {}).status_code == 400
    assert not PaymentAttempt.objects.exists()
    assert not cart.items.exists()
    promo.refresh_from_db()
    product.refresh_from_db()
    assert (promo.used_count, product.stock) == (1, 2)

    change_order_status(order, Order.Status.DELIVERED)
    user.refresh_from_db()
    assert user.loyalty_points == 0


def test_checkout_replay_returns_original_order_and_preserves_later_cart(checkout):
    client, _, cart, product, promo, payload = checkout
    url = reverse('order-create')
    first = client.post(url, payload, format='json')
    assert first.status_code == 201, first.data
    CartItem.objects.create(cart=cart, product=product, quantity=2)

    retry = client.post(url, payload, format='json')
    assert retry.status_code == 200
    assert retry.data['id'] == first.data['id']
    conflict = client.post(url, {**payload, 'phone': '+998900000000'}, format='json')
    assert conflict.status_code == 409
    assert Order.objects.count() == 1
    assert OrderEvent.objects.count() == 1
    assert cart.items.get().quantity == 2
    promo.refresh_from_db()
    product.refresh_from_db()
    assert (promo.used_count, product.stock) == (1, 2)


def test_customer_cannot_replay_another_customers_checkout(checkout):
    client, _, _, _, _, payload = checkout
    url = reverse('order-create')
    assert client.post(url, payload, format='json').status_code == 201
    other = User.objects.create_user('replay-other', 'replay-other@example.test')
    client.force_authenticate(other)

    assert client.post(url, payload, format='json').status_code == 400
    assert Order.objects.count() == 1


@pytest.mark.parametrize('change', ['price', 'quantity', 'replacement'])
def test_checkout_requires_confirmation_when_the_reviewed_cart_changes(checkout, change):
    client, _, cart, product, _, payload = checkout
    payload.update(
        promo_code='',
        payment_method=Order.PaymentMethod.CASH,
        checkout_quote={'items': {product.slug: 1}, 'total': '50.00'},
    )
    if change == 'price':
        Product.objects.filter(pk=product.pk).update(price='55.00')
    elif change == 'quantity':
        cart.items.update(quantity=2)
    else:
        replacement = Product.objects.create(name='Orchids', price='50.00', stock=3)
        cart.items.update(product=replacement)

    response = client.post(reverse('order-create'), payload, format='json')
    assert response.status_code == 409, response.data
    assert 'checkout_quote' in response.data
    assert not Order.objects.exists()
    assert not PaymentAttempt.objects.exists()
    assert cart.items.exists()
    product.refresh_from_db()
    assert product.stock == 3

    item = cart.items.select_related('product').get()
    payload['checkout_quote'] = {
        'items': {item.product.slug: item.quantity},
        'total': str(item.product.price * item.quantity),
    }
    response = client.post(reverse('order-create'), payload, format='json')
    assert response.status_code == 201, response.data
    assert response.data['total_price'] == payload['checkout_quote']['total']


def test_checkout_query_count_is_bounded_as_cart_grows(checkout):
    client, _, cart, product, _, payload = checkout
    url = reverse('order-create')
    payload.update(promo_code='', payment_method=Order.PaymentMethod.CASH)
    counts = []
    for size in (1, 24):
        if size > 1:
            products = [
                Product.objects.create(name=f'Bouquet {index}', price=product.price, stock=3)
                for index in range(size)
            ]
            CartItem.objects.bulk_create(
                [CartItem(cart=cart, product=item, quantity=1) for item in products]
            )
        items = {item.product.slug: item.quantity for item in cart.items.select_related('product')}
        payload.update(
            checkout_id=str(uuid4()),
            checkout_quote={'items': items, 'total': f'{50 * size}.00'},
        )
        with CaptureQueriesContext(connection) as queries:
            response = client.post(url, payload, format='json')
        assert response.status_code == 201, response.data
        counts.append(len(queries))
    assert counts[1] <= counts[0] <= 21, counts
