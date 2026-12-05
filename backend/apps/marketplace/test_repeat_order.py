import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.marketplace.services import repeat_order_to_cart
from apps.orders.models import Order, OrderItem
from apps.products.models import Product
from apps.users.models import User


@pytest.mark.django_db
@pytest.mark.parametrize('existing_quantity,expected_added', [(3, 2), (5, 0)])
def test_repeat_order_adds_only_remaining_stock(existing_quantity, expected_added):
    user = User.objects.create_user(username='repeat-user', email='repeat@example.test')
    product = Product.objects.create(name='Repeat roses', description='Flowers', price=25, stock=5)
    order = Order.objects.create(
        user=user, total_price=100, shipping_address='Tashkent', phone='+998901234567'
    )
    OrderItem.objects.create(
        order=order, product=product, product_name=product.name, quantity=4, product_price=25
    )
    cart = Cart.objects.create(user=user)
    item = CartItem.objects.create(cart=cart, product=product, quantity=existing_quantity)

    result = repeat_order_to_cart(order, user)

    item.refresh_from_db()
    assert item.quantity == 5
    assert result['added'] == (
        [{'product': product.name, 'quantity': expected_added}] if expected_added else []
    )
    assert result['skipped'] == ([] if expected_added else [product.name])


def _order_with_line(user, product, quantity):
    order = Order.objects.create(
        user=user, total_price=100, shipping_address='Tashkent', phone='+998901234567'
    )
    OrderItem.objects.create(
        order=order,
        product=product,
        product_name=product.name,
        quantity=quantity,
        product_price=product.price,
    )
    return order


@pytest.mark.django_db
def test_repeat_order_is_clamped_to_the_cart_quantity_cap_instead_of_failing():
    user = User.objects.create_user(username='repeat-cap', email='repeat-cap@example.test')
    product = Product.objects.create(name='Cap roses', description='x', price='5.00', stock=50)
    order = _order_with_line(user, product, 8)
    cart = Cart.objects.create(user=user)
    CartItem.objects.create(cart=cart, product=product, quantity=5)

    client = APIClient()
    client.force_authenticate(user)
    response = client.post(reverse('order-repeat', args=[order.pk]))

    assert response.status_code == 200, response.data
    assert CartItem.objects.get(cart=cart, product=product).quantity == 10
    assert response.data['added'] == [{'product': product.name, 'quantity': 5}]
    assert response.data['adjusted'] == [product.name]
    assert response.data['skipped'] == []


@pytest.mark.django_db
def test_repeat_of_a_legacy_order_line_above_the_cap_is_clamped():
    user = User.objects.create_user(username='repeat-legacy', email='repeat-legacy@example.test')
    product = Product.objects.create(name='Legacy tulips', description='x', price='5.00', stock=50)
    order = _order_with_line(user, product, 12)

    client = APIClient()
    client.force_authenticate(user)
    response = client.post(reverse('order-repeat', args=[order.pk]))

    assert response.status_code == 200, response.data
    assert CartItem.objects.get(cart__user=user, product=product).quantity == 10
    assert response.data['adjusted'] == [product.name]


@pytest.mark.django_db
def test_repeat_skips_a_line_whose_cart_quantity_is_already_at_the_cap(settings):
    settings.CART_MAX_ITEM_QUANTITY = 3
    user = User.objects.create_user(username='repeat-full', email='repeat-full@example.test')
    full = Product.objects.create(name='Full peonies', description='x', price='5.00', stock=50)
    other = Product.objects.create(name='Other lilies', description='x', price='5.00', stock=50)
    order = _order_with_line(user, full, 2)
    OrderItem.objects.create(
        order=order, product=other, product_name=other.name, quantity=2, product_price=5
    )
    cart = Cart.objects.create(user=user)
    CartItem.objects.create(cart=cart, product=full, quantity=3)

    result = repeat_order_to_cart(order, user)

    assert CartItem.objects.get(cart=cart, product=full).quantity == 3
    assert CartItem.objects.get(cart=cart, product=other).quantity == 2
    assert result['skipped'] == [full.name]
    assert result['added'] == [{'product': other.name, 'quantity': 2}]
    assert result['adjusted'] == []
