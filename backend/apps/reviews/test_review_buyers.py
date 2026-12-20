"""Only customers who received a product may add a review of it."""

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from apps.orders.models import Order
from apps.products.models import Product
from apps.reviews.models import Review
from apps.users.models import User

PRODUCT = 'buyer-roses'
OTHER_PRODUCT = 'other-roses'


@pytest.fixture(autouse=True)
def catalog(db):
    for slug in (PRODUCT, OTHER_PRODUCT):
        Product.objects.create(name=slug, slug=slug, description='Flowers', price='25.00')


@pytest.fixture
def shopper(db):
    return User.objects.create_user(username='shopper', email='shopper@example.test')


@pytest.fixture
def client(shopper):
    client = APIClient()
    client.force_authenticate(shopper)
    return client


def post_review(client, rating=1):
    return client.post(reverse('product-review', args=[PRODUCT]), {'rating': rating}, format='json')


def can_review(client):
    return client.get(reverse('product-social', args=[PRODUCT])).data['can_review']


def test_shopper_without_an_order_cannot_review(client):
    response = post_review(client)

    assert can_review(client) is False
    assert response.status_code == 403
    assert 'after your order' in response.data['detail']
    assert not Review.objects.exists()


@pytest.mark.parametrize(
    'status', [choice for choice in Order.Status.values if choice != Order.Status.DELIVERED]
)
def test_an_undelivered_order_does_not_allow_a_review(client, shopper, order_product, status):
    order_product(shopper, PRODUCT, status)

    assert can_review(client) is False
    assert post_review(client).status_code == 403


def test_a_delivered_order_allows_a_review(client, shopper, order_product):
    order_product(shopper, PRODUCT)

    assert can_review(client) is True
    assert post_review(client, rating=5).status_code == 201


def test_another_product_or_another_customers_order_does_not_count(client, shopper, order_product):
    neighbour = User.objects.create_user(username='neighbour', email='neighbour@example.test')
    order_product(shopper, OTHER_PRODUCT)
    order_product(neighbour, PRODUCT)

    assert can_review(client) is False
    assert post_review(client).status_code == 403


def test_author_of_an_earlier_review_can_edit_and_remove_but_not_replace_it(client, shopper):
    Review.objects.create(product=PRODUCT, user=shopper, rating=3, body='Before the rule')

    assert can_review(client) is True
    assert post_review(client, rating=4).data['my_review']['rating'] == 4
    deleted = client.delete(reverse('product-review', args=[PRODUCT]))
    assert deleted.status_code == 200
    assert deleted.data['can_review'] is False
    assert post_review(client).status_code == 403


def test_guests_read_reviews_but_cannot_review():
    assert can_review(APIClient()) is False
