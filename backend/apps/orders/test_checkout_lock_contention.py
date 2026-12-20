"""Checkout must not keep shared rows locked longer than its own writes need.

Real PostgreSQL contention checks; SQLite cannot verify row locks.
"""

from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import timedelta
from decimal import Decimal
from threading import Event
from unittest.mock import patch

import pytest
from django.db import DatabaseError, close_old_connections, connection, transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.cart.models import Cart, CartItem
from apps.cart.services import add_item_to_cart
from apps.marketplace.models import City, PromoCode
from apps.marketplace.services import mark_promo_used
from apps.products.models import Product
from apps.users.models import User

from .models import DeliveryZone, Order
from .services import create_order_from_cart

pytestmark = pytest.mark.django_db(transaction=True)
WAIT_SECONDS = 10


@pytest.fixture(autouse=True)
def postgres_only():
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row locks required')


def isolated_connection(fn):
    def run(*args):
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET statement_timeout = '15s'")
            return fn(*args)
        finally:
            connection.close()

    return run


@pytest.fixture
def scene(settings):
    settings.NOTIFICATIONS_ENABLED = False
    city = City.objects.create(
        name='Lock City',
        slug='lock-city',
        currency=City.Currency.UZS,
        default_delivery_fee=Decimal('2.37'),
        free_delivery_threshold=Decimal('39.53'),
    )
    zone = DeliveryZone.objects.create(name='Lock City centre', city=city, fee='2.37')
    promo = PromoCode.objects.create(
        code='SHARED10', discount_type=PromoCode.DiscountType.PERCENT, discount_value='10.00'
    )
    rose = Product.objects.create(name='Contended rose', price='20.00', stock=10)
    tulip = Product.objects.create(name='Other tulip', price='20.00', stock=10)
    users = {}
    for name, product in (('alice', rose), ('bob', tulip), ('carol', None)):
        user = User.objects.create_user(f'lock-{name}', f'lock-{name}@example.test')
        cart = Cart.objects.create(user=user)
        if product is not None:
            CartItem.objects.create(cart=cart, product=product, quantity=1)
        users[name] = user
    return users, zone, promo, rose, tulip


def checkout_in_zone(zone, promo_code=''):
    @isolated_connection
    def run(user):
        return create_order_from_cart(
            user=user,
            shipping_address='Amir Temur 1',
            phone='+998901234567',
            delivery_address='Amir Temur 1',
            delivery_date=timezone.localdate() + timedelta(days=2),
            delivery_time_slot=Order.DeliveryTimeSlot.MIDDAY,
            recipient_name='Recipient',
            recipient_phone='+998901234567',
            delivery_zone=zone,
            city_slug=zone.city.slug,
            promo_code=promo_code,
        ).pk

    return run


@isolated_connection
def rows_locked_by_others(querysets):
    busy = []
    with transaction.atomic():
        for label, queryset in querysets:
            try:
                with transaction.atomic():
                    list(queryset.select_for_update(nowait=True))
            except DatabaseError:
                busy.append(label)
    return busy


def test_order_notification_runs_after_checkout_released_its_locks(scene):
    users, zone, promo, rose, _ = scene
    alice, bob = users['alice'], users['bob']
    alice_notifying = Event()
    release = Event()

    def notify(order):
        if order.user_id == alice.pk:
            alice_notifying.set()
            # Stands in for a stalled SMTP relay or Telegram call.
            release.wait(timeout=WAIT_SECONDS * 2)
        return []

    checkout = checkout_in_zone(zone, promo.code)
    with (
        patch('apps.orders.notification_services.notify_order_created', side_effect=notify),
        ThreadPoolExecutor(max_workers=3) as pool,
    ):
        alice_order = pool.submit(checkout, alice)
        try:
            assert alice_notifying.wait(timeout=WAIT_SECONDS), alice_order.exception(timeout=1)
            busy = pool.submit(
                rows_locked_by_others,
                [
                    ('product', Product.objects.filter(pk=rose.pk)),
                    ('cart', Cart.objects.filter(user=alice)),
                    ('promo', PromoCode.objects.filter(pk=promo.pk)),
                    ('zone', DeliveryZone.objects.filter(pk=zone.pk)),
                ],
            ).result(timeout=WAIT_SECONDS)
            # Alice's order is committed and visible while her notification is pending.
            committed = Order.objects.filter(user=alice).exists()
            bob_order_id = pool.submit(checkout, bob).result(timeout=WAIT_SECONDS)
        finally:
            release.set()
        alice_order_id = alice_order.result(timeout=WAIT_SECONDS * 2)

    assert busy == []
    assert committed
    assert set(Order.objects.values_list('pk', flat=True)) == {alice_order_id, bob_order_id}
    promo.refresh_from_db()
    assert promo.used_count == 2


def test_in_flight_checkout_does_not_block_its_zone_or_other_carts(scene):
    users, zone, _, rose, tulip = scene
    alice, bob, carol = users['alice'], users['bob'], users['carol']
    alice_inside = Event()
    release = Event()

    def hold_transaction_open(order):
        # The first caller is Alice; she still holds every checkout lock here.
        if not alice_inside.is_set():
            alice_inside.set()
            release.wait(timeout=WAIT_SECONDS * 2)
        return mark_promo_used(order)

    checkout = checkout_in_zone(zone)
    with (
        patch('apps.orders.services.mark_promo_used', side_effect=hold_transaction_open),
        ThreadPoolExecutor(max_workers=3) as pool,
    ):
        alice_order = pool.submit(checkout, alice)
        try:
            assert alice_inside.wait(timeout=WAIT_SECONDS), alice_order.exception(timeout=1)
            # Same delivery zone, different bouquet.
            bob_order_id = pool.submit(checkout, bob).result(timeout=WAIT_SECONDS)
            # Another customer adds the bouquet Alice is checking out.
            pool.submit(isolated_connection(add_item_to_cart), carol, rose.pk, 1).result(
                timeout=WAIT_SECONDS
            )
            alice_still_open = not alice_order.done()
        finally:
            release.set()
        alice_order_id = alice_order.result(timeout=WAIT_SECONDS * 2)

    assert alice_still_open
    assert Order.objects.get(pk=alice_order_id).delivery_zone_id == zone.pk
    assert Order.objects.get(pk=bob_order_id).delivery_zone_id == zone.pk
    assert CartItem.objects.get(cart__user=carol).product_id == rose.pk
    rose.refresh_from_db()
    tulip.refresh_from_db()
    assert (rose.stock, tulip.stock) == (9, 9)


def test_simultaneous_checkouts_of_one_customer_use_a_code_once(scene):
    users, zone, promo, _, tulip = scene
    alice = users['alice']
    first_inside = Event()
    release = Event()

    def refill_cart_and_hold(order):
        # Without another item the second checkout would stop at the empty cart
        # and never reach the promo code.
        CartItem.objects.create(cart=alice.cart, product=tulip, quantity=1)
        first_inside.set()
        release.wait(timeout=WAIT_SECONDS * 2)
        return mark_promo_used(order)

    checkout = checkout_in_zone(zone, promo.code)
    with (
        patch('apps.orders.services.mark_promo_used', side_effect=refill_cart_and_hold),
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        first = pool.submit(checkout, alice)
        try:
            assert first_inside.wait(timeout=WAIT_SECONDS), first.exception(timeout=1)
            second = pool.submit(checkout, alice)
            with pytest.raises(TimeoutError):
                second.result(timeout=1)
        finally:
            release.set()
        first_id = first.result(timeout=WAIT_SECONDS * 2)
        with pytest.raises(ValidationError, match='already used'):
            second.result(timeout=WAIT_SECONDS * 2)

    assert Order.objects.get(user=alice).pk == first_id
    promo.refresh_from_db()
    assert promo.used_count == 1
