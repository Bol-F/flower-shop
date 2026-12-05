from uuid import uuid4

import pytest
from django.contrib import admin
from django.test import RequestFactory
from django.urls import reverse
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.products.models import Product
from apps.users.models import User

from .models import Cart, CartItem
from .services import add_item_to_cart, merge_guest_selections, update_cart_item

pytestmark = pytest.mark.django_db

LIMIT_MESSAGE = 'You can order at most 10 of one item at a time.'


@pytest.fixture
def user():
    return User.objects.create_user('quantity-cap', 'quantity-cap@example.test', 'pw')


@pytest.fixture
def client(user):
    result = APIClient()
    result.force_authenticate(user)
    return result


@pytest.fixture
def lilies():
    return Product.objects.create(name='Lilies', slug='lilies', price='15.00', stock=45)


def line_quantity(user, product):
    return CartItem.objects.get(cart__user=user, product=product).quantity


def test_add_above_the_cap_is_rejected_with_a_field_error(client, user, lilies):
    response = client.post(
        reverse('cart-items'), {'product_id': lilies.pk, 'quantity': 11}, format='json'
    )

    assert response.status_code == 400
    assert response.data == {'quantity': [LIMIT_MESSAGE]}
    assert not CartItem.objects.exists()


def test_add_up_to_the_cap_is_accepted(client, user, lilies):
    response = client.post(
        reverse('cart-items'), {'product_id': lilies.pk, 'quantity': 10}, format='json'
    )

    assert response.status_code == 201, response.data
    assert line_quantity(user, lilies) == 10


def test_repeated_adds_cannot_accumulate_past_the_cap(client, user, lilies):
    url = reverse('cart-items')
    assert (
        client.post(url, {'product_id': lilies.pk, 'quantity': 6}, format='json').status_code == 201
    )

    response = client.post(url, {'product_id': lilies.pk, 'quantity': 5}, format='json')

    assert response.status_code == 400
    assert response.data == {'quantity': ['You can order at most 10 of "Lilies" at a time.']}
    assert line_quantity(user, lilies) == 6


def test_update_above_the_cap_is_rejected(client, user, lilies):
    add_item_to_cart(user, lilies.pk, 2)

    response = client.patch(
        reverse('cart-item-detail', kwargs={'product_id': lilies.pk}),
        {'quantity': 11},
        format='json',
    )

    assert response.status_code == 400
    assert response.data == {'quantity': [LIMIT_MESSAGE]}
    assert line_quantity(user, lilies) == 2


def test_service_layer_enforces_the_cap_for_every_caller(user, lilies):
    with pytest.raises(ValidationError) as add_error:
        add_item_to_cart(user, lilies.pk, 11)
    assert 'quantity' in add_error.value.detail

    add_item_to_cart(user, lilies.pk, 3)
    with pytest.raises(ValidationError) as update_error:
        update_cart_item(user, lilies.pk, 11)
    assert 'quantity' in update_error.value.detail
    assert line_quantity(user, lilies) == 3


def test_stock_error_still_wins_when_stock_is_lower_than_the_cap(client, lilies):
    Product.objects.filter(pk=lilies.pk).update(stock=4)

    response = client.post(
        reverse('cart-items'), {'product_id': lilies.pk, 'quantity': 5}, format='json'
    )

    assert response.status_code == 400
    assert response.data == ['Only 4 item(s) available for "Lilies".']


def test_cap_follows_the_setting(client, user, lilies, settings):
    settings.CART_MAX_ITEM_QUANTITY = 2

    response = client.post(
        reverse('cart-items'), {'product_id': lilies.pk, 'quantity': 3}, format='json'
    )

    assert response.status_code == 400
    assert response.data == {'quantity': ['You can order at most 2 of one item at a time.']}


def test_guest_merge_clamps_to_the_cap_and_reports_it(client, user, lilies):
    add_item_to_cart(user, lilies.pk, 4)

    response = client.post(
        reverse('cart-merge'),
        {
            'merge_id': str(uuid4()),
            'items': [
                {'product_slug': 'lilies', 'quantity': 5},
                {'product_slug': 'lilies', 'quantity': 5},
            ],
        },
        format='json',
    )

    assert response.status_code == 200, response.data
    assert response.data['adjusted_products'] == ['lilies']
    assert line_quantity(user, lilies) == 10


def test_guest_merge_within_the_cap_is_not_adjusted(user, lilies):
    result = merge_guest_selections(
        user=user,
        merge_id=uuid4(),
        items=[{'product_slug': 'lilies', 'quantity': 10}],
        wishlist=[],
    )

    assert result['adjusted_products'] == []
    assert line_quantity(user, lilies) == 10


def test_admin_cannot_save_a_quantity_above_the_cap(user, lilies):
    user.is_staff = user.is_superuser = True
    user.save(update_fields=['is_staff', 'is_superuser'])
    cart = Cart.objects.create(user=user)
    item = CartItem.objects.create(cart=cart, product=lilies, quantity=1)
    request = RequestFactory().get('/admin/cart/cart/')
    request.user = user
    inline = admin.site._registry[Cart].get_inline_instances(request, cart)[0]
    form_class = inline.get_formset(request, cart).form

    too_many = form_class(
        data={'cart': cart.pk, 'product': lilies.pk, 'quantity': 11}, instance=item
    )
    at_cap = form_class(data={'cart': cart.pk, 'product': lilies.pk, 'quantity': 10}, instance=item)

    assert not too_many.is_valid()
    assert too_many.errors['quantity'] == [LIMIT_MESSAGE]
    assert at_cap.is_valid(), at_cap.errors
