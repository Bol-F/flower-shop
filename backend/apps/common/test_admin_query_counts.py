"""Admin pages must issue a constant number of queries as rows grow.

Each test renders a page at a small size, grows the data, renders it again and
expects the same query count. A per-row (N+1) lookup shows up as a difference.
"""

from decimal import Decimal
from itertools import count

import pytest
from django.contrib import admin
from django.db import connection
from django.test import RequestFactory
from django.test.utils import CaptureQueriesContext
from django.urls import reverse

from apps.categories.models import Category
from apps.marketplace.models import City, Courier, Vendor
from apps.orders.models import (
    DeliveryZone,
    NotificationLog,
    Order,
    OrderEvent,
    OrderItem,
    PaymentAttempt,
    PaymentEvent,
)
from apps.products.models import Product
from apps.users.models import User

SMALL = 2
LARGE = 12
_sequence = count()


def _user(prefix):
    number = next(_sequence)
    return User.objects.create_user(
        username=f'{prefix}-{number}',
        email=f'{prefix}-{number}@example.test',
        password='unused-password',
    )


def _courier(city):
    return Courier.objects.create(
        user=_user('courier'), city=city, current_status=Courier.Status.AVAILABLE
    )


def _order(**kwargs):
    return Order.objects.create(
        user=kwargs.pop('user', None) or _user('customer'),
        total_price=Decimal('25.00'),
        shipping_address='Flower Street 1',
        phone='+998901234567',
        **kwargs,
    )


def _captured(client, url):
    with CaptureQueriesContext(connection) as queries:
        response = client.get(url)
    assert response.status_code == 200
    return [query['sql'] for query in queries.captured_queries]


@pytest.fixture
def owner(db, client):
    user = User.objects.create_superuser(
        username='query-owner', email='query-owner@example.test', password='unused-password'
    )
    client.force_login(user)
    return user


@pytest.fixture
def city(db):
    return City.objects.create(name='Query City')


@pytest.mark.django_db
def test_order_queryset_has_no_item_join_or_grouping(owner):
    request = RequestFactory().get('/admin/orders/order/')
    request.user = owner
    sql = str(admin.site._registry[Order].get_queryset(request).query)

    assert 'orders_orderitem' not in sql
    assert 'GROUP BY' not in sql


@pytest.mark.django_db
def test_order_changelist_query_count_is_constant(owner, client, city):
    vendor = Vendor.objects.create(name='Query Vendor', city=city)
    zone = DeliveryZone.objects.create(name='Query Zone', city=city)
    url = reverse('admin:orders_order_changelist')

    def add_orders(total):
        while Order.objects.count() < total:
            _order(city=city, vendor=vendor, delivery_zone=zone, assigned_courier=_courier(city))

    add_orders(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_orders(LARGE)
    # Couriers without orders still appear in the courier filter.
    for _ in range(LARGE):
        _courier(city)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)
    assert not [sql for sql in large if 'orders_orderitem' in sql or 'GROUP BY' in sql]
    assert Courier.objects.count() == 2 * LARGE


@pytest.mark.django_db
def test_order_change_page_query_count_is_constant(owner, client, city):
    category = Category.objects.create(name='Query bouquets', slug='query-bouquets')
    order = _order(city=city, assigned_courier=_courier(city))
    url = reverse('admin:orders_order_change', args=[order.pk])

    def add_lines_and_history(total):
        while order.order_events.count() < total:
            OrderEvent.objects.create(
                order=order,
                kind=OrderEvent.Kind.STATUS_CHANGED,
                source=OrderEvent.Source.ADMIN,
                actor=_user('order-actor'),
            )
        while order.items.count() < total:
            product = Product.objects.create(
                name=f'Query rose {next(_sequence)}',
                description='Rose',
                price=Decimal('10.00'),
                category=category,
                stock=5,
            )
            OrderItem.objects.create(
                order=order,
                product=product,
                product_name=product.name,
                product_price=product.price,
                quantity=1,
            )

    add_lines_and_history(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_lines_and_history(LARGE)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)


@pytest.mark.django_db
def test_notification_log_changelist_query_count_is_constant(owner, client):
    url = reverse('admin:orders_notificationlog_changelist')

    def add_logs(total):
        while NotificationLog.objects.count() < total:
            NotificationLog.objects.create(
                related_order=_order(),
                event_type=NotificationLog.Event.ORDER_CREATED,
                channel=NotificationLog.Channel.CONSOLE,
                status=NotificationLog.Status.SENT,
            )

    add_logs(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_logs(LARGE)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)


@pytest.mark.django_db
def test_payment_attempt_changelist_query_count_is_constant(owner, client):
    url = reverse('admin:orders_paymentattempt_changelist')

    def add_payments(total):
        while PaymentAttempt.objects.count() < total:
            PaymentAttempt.objects.create(
                order=_order(),
                provider='payme',
                amount=Decimal('25.00'),
                idempotency_key=f'query-{next(_sequence)}',
            )

    add_payments(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_payments(LARGE)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)


@pytest.mark.django_db
def test_payment_attempt_change_page_query_count_is_constant(owner, client):
    payment = PaymentAttempt.objects.create(
        order=_order(), provider='payme', amount=Decimal('25.00'), idempotency_key='events'
    )
    url = reverse('admin:orders_paymentattempt_change', args=[payment.pk])

    def add_events(total):
        while payment.events.count() < total:
            PaymentEvent.objects.create(
                payment=payment,
                source=PaymentEvent.Source.ADMIN,
                event_type='admin_status_change',
                actor=_user('payment-actor'),
            )

    add_events(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_events(LARGE)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)


@pytest.mark.django_db
def test_delivery_zone_changelist_query_count_is_constant(owner, client, city):
    url = reverse('admin:orders_deliveryzone_changelist')

    def add_zones(total):
        while DeliveryZone.objects.count() < total:
            DeliveryZone.objects.create(name=f'Zone {next(_sequence)}', city=city)

    add_zones(SMALL)
    client.get(url)
    small = _captured(client, url)
    add_zones(LARGE)
    large = _captured(client, url)

    assert len(large) == len(small), '\n'.join(large)


@pytest.mark.django_db
def test_delivery_zone_inline_city_edit_still_saves(owner, client, city):
    other_city = City.objects.create(name='Other Query City')
    zone = DeliveryZone.objects.create(name='Editable Zone', city=city, fee=Decimal('5.00'))
    url = reverse('admin:orders_deliveryzone_changelist')

    page = client.get(url)
    assert f'value="{other_city.pk}"' in page.content.decode()

    response = client.post(
        url,
        {
            'form-TOTAL_FORMS': '1',
            'form-INITIAL_FORMS': '1',
            'form-MIN_NUM_FORMS': '0',
            'form-MAX_NUM_FORMS': '1000',
            'form-0-id': str(zone.pk),
            'form-0-city': str(other_city.pk),
            'form-0-fee': '7.50',
            'form-0-is_active': 'on',
            '_save': 'Save',
        },
    )

    assert response.status_code == 302
    zone.refresh_from_db()
    assert zone.city_id == other_city.pk
    assert zone.fee == Decimal('7.50')
