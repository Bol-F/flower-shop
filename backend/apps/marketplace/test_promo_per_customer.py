"""Each customer may use a promo code once; a cancelled order keeps its counted use."""

from datetime import timedelta

import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.marketplace.models import PromoCode
from apps.orders.models import Order
from apps.products.models import Product
from apps.users.models import User


@pytest.fixture
def promo(db):
    return PromoCode.objects.create(
        code='WELCOME',
        discount_type=PromoCode.DiscountType.PERCENT,
        discount_value='20.00',
    )


class Shopper:
    def __init__(self, name):
        self.user = User.objects.create_user(username=name, email=f'{name}@example.test')
        self.cart = Cart.objects.create(user=self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def checkout(self, promo_code='welcome'):
        product, _ = Product.objects.get_or_create(
            name='Promo roses', defaults={'price': '50.00', 'stock': 20}
        )
        CartItem.objects.update_or_create(cart=self.cart, product=product, defaults={'quantity': 1})
        return self.client.post(
            reverse('order-create'),
            {
                'delivery_address': 'Test address',
                'phone': '+998901234567',
                'delivery_date': (timezone.localdate() + timedelta(days=2)).isoformat(),
                'payment_method': Order.PaymentMethod.CASH,
                'promo_code': promo_code,
            },
            format='json',
        )

    def quote(self):
        return quote(self.client)

    def cancel(self, response):
        cancelled = self.client.post(reverse('order-cancel', args=[response.data['id']]))
        assert cancelled.status_code == 200, cancelled.data


def quote(client):
    return client.post(
        reverse('promo-validate'), {'code': 'WELCOME', 'subtotal': '50.00'}, format='json'
    )


def used(promo):
    promo.refresh_from_db()
    return promo.used_count


def test_a_customer_cannot_use_the_same_code_twice(promo):
    buyer = Shopper('buyer')
    assert buyer.checkout().status_code == 201

    quoted, again = buyer.quote(), buyer.checkout()

    for response in (quoted, again):
        assert response.status_code == 400
        assert 'already used' in str(response.data['promo_code'])
    assert Order.objects.count() == 1
    assert used(promo) == 1
    assert buyer.checkout(promo_code='').status_code == 201


def test_other_customers_and_guests_are_not_affected(promo):
    assert Shopper('first').checkout().status_code == 201

    assert quote(APIClient()).status_code == 200
    assert Shopper('second').checkout().status_code == 201
    assert used(promo) == 2


def test_a_cancelled_order_lets_its_customer_reuse_that_one_use(promo):
    promo.usage_limit = 1
    promo.save()
    buyer, other = Shopper('buyer'), Shopper('other')
    buyer.cancel(buyer.checkout())

    assert 'limit reached' in str(other.checkout().data['promo_code'])
    assert buyer.quote().status_code == 200
    assert buyer.checkout().status_code == 201
    assert 'already used' in str(buyer.checkout().data['promo_code'])
    assert used(promo) == 1


def test_ordering_and_cancelling_repeatedly_cannot_use_up_a_limited_code(promo):
    promo.usage_limit = 3
    promo.save()
    buyer = Shopper('buyer')
    for _ in range(4):
        response = buyer.checkout()
        assert response.status_code == 201, response.data
        buyer.cancel(response)

    assert used(promo) == 1
    assert Shopper('other').checkout().status_code == 201
