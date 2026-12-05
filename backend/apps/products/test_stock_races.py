"""Real PostgreSQL contention checks; SQLite cannot verify row locks."""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event

import pytest
from django.db import close_old_connections, connection, transaction
from django.test import Client
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.orders.models import Order
from apps.orders.services import create_order_from_cart
from apps.products.models import Product
from apps.users.models import User

from .test_stock_integrity import BrowserForm

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def postgres_only():
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row locks required')


def isolated_connection(fn):
    def run(*args):
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET statement_timeout = '10s'")
            return fn(*args)
        finally:
            connection.close()

    return run


def run_with_open_checkout(product, quantity, staff_request):
    """Run ``staff_request`` while a checkout of ``quantity`` holds the product lock."""
    buyer = User.objects.create_user(username='race-buyer', email='race-buyer@example.test')
    cart = Cart.objects.create(user=buyer)
    CartItem.objects.create(cart=cart, product=product, quantity=quantity)
    reserved = Event()

    @isolated_connection
    def checkout():
        with transaction.atomic():
            create_order_from_cart(
                user=buyer,
                shipping_address='Flower street',
                phone='+998901234567',
                delivery_address='Flower street',
                delivery_date=timezone.localdate() + timedelta(days=1),
                delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
                recipient_name='Recipient',
                recipient_phone='+998901234567',
            )
            reserved.set()
            # Keep the row lock while the staff request starts.
            time.sleep(0.5)

    @isolated_connection
    def staff():
        assert reserved.wait(timeout=5)
        return staff_request()

    with ThreadPoolExecutor(max_workers=2) as pool:
        checkout_done = pool.submit(checkout)
        response = pool.submit(staff).result(timeout=15)
        checkout_done.result(timeout=15)
    return response


def test_api_adjustment_waits_for_the_checkout_and_keeps_its_reservation():
    product = Product.objects.create(name='Race roses', description='Fresh', price='20', stock=10)
    staff = User.objects.create_superuser(username='race-api', email='race-api@example.test')

    def adjust():
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=staff.pk))
        return client.patch(
            reverse('product-detail', args=[product.slug]), {'stock_adjustment': 5}, format='json'
        )

    response = run_with_open_checkout(product, 6, adjust)

    assert response.status_code == 200, response.data
    assert response.data['stock'] == 9
    product.refresh_from_db()
    assert product.stock == 9


def test_api_compare_and_set_sees_the_committed_checkout():
    product = Product.objects.create(name='Race lilies', description='Fresh', price='20', stock=10)
    staff = User.objects.create_superuser(username='race-cas', email='race-cas@example.test')

    def overwrite():
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=staff.pk))
        return client.patch(
            reverse('product-detail', args=[product.slug]),
            {'stock': 12, 'expected_stock': 10},
            format='json',
        )

    response = run_with_open_checkout(product, 6, overwrite)

    assert response.status_code == 409
    assert response.json()['code'] == 'stock_conflict'
    product.refresh_from_db()
    assert product.stock == 4


def test_admin_save_from_an_older_page_waits_for_the_checkout_and_keeps_it():
    product = Product.objects.create(name='Race tulips', description='Fresh', price='20', stock=10)
    staff = User.objects.create_superuser(
        username='race-admin', email='race-admin@example.test', password='test-only-password'
    )
    client = Client()
    client.force_login(staff)
    url = reverse('admin:products_product_change', args=[product.pk])
    data = BrowserForm(client.get(url).content.decode(), 'product_form').data

    def save():
        return client.post(
            url, {**data, 'description': 'New copy', 'stock_adjustment': '5', '_save': 'Save'}
        )

    response = run_with_open_checkout(product, 6, save)

    assert response.status_code == 302
    product.refresh_from_db()
    assert product.description == 'New copy'
    assert product.stock == 9
