"""Staff dashboard analytics are consolidated, cached until orders change, and index-backed."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest import mock

import pytest
from django.contrib.auth.models import Permission
from django.core.cache import cache
from django.db import connection
from django.db.models import Max
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone, translation
from rest_framework.test import APIClient

from apps.marketplace.models import City
from apps.users.models import User

from . import views
from .fulfillment import change_order_status
from .models import ACTIVE_FULFILLMENT_STATUSES, NotificationLog, Order, OrderItem

S = Order.Status
P = Order.PaymentStatus

DASHBOARD_KEYS = [
    'today_orders',
    'pending_orders',
    'confirmed_orders',
    'preparing_orders',
    'delivered_orders',
    'total_revenue_today',
    'total_revenue_month',
    'low_stock_products',
    'out_of_stock_products',
    'unavailable_products',
    'best_selling_products',
    'revenue_by_day',
    'orders_by_status',
    'payment_status_summary',
    'city_order_summary',
    'top_customers',
    'delivery_queue',
]


@pytest.fixture(autouse=True)
def clear_cache():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def customer(db):
    return User.objects.create_user('dash-customer', 'dash-customer@example.test', 'pw')


def staff_user(username, *permissions):
    user = User.objects.create_user(username, f'{username}@example.test', 'pw', is_staff=True)
    for name in ('orders.view_order', 'products.view_product', *permissions):
        app_label, codename = name.split('.')
        user.user_permissions.add(
            Permission.objects.get(content_type__app_label=app_label, codename=codename)
        )
    return User.objects.get(pk=user.pk)


def make_order(customer, **values):
    return Order.objects.create(
        user=customer,
        total_price=values.pop('total_price', Decimal('25.00')),
        shipping_address='Flower Street 4',
        phone='+998901234567',
        **values,
    )


def get_dashboard(user):
    client = APIClient()
    client.force_authenticate(user)
    user.has_perms(('orders.view_order', 'products.view_product'))  # warm the perm cache
    with CaptureQueriesContext(connection) as queries:
        response = client.get(reverse('order-dashboard'))
    assert response.status_code == 200
    return response.data, len(queries)


@pytest.mark.django_db
def test_unchanged_orders_reuse_cached_analytics(customer):
    staff = staff_user('dash-cache')
    make_order(customer, payment_status=P.PAID, status=S.DELIVERED)
    make_order(customer)

    first, cold_queries = get_dashboard(staff)
    second, warm_queries = get_dashboard(staff)

    assert second == first
    assert list(first) == DASHBOARD_KEYS
    # Cold: marker + 5 analytics + queue (3) + products (3). Warm skips analytics.
    assert cold_queries <= 12
    assert warm_queries == cold_queries - 5


@pytest.mark.django_db
def test_any_saved_order_change_refreshes_the_figures(customer):
    staff = staff_user('dash-fresh')
    order = make_order(customer)
    before, _ = get_dashboard(staff)
    assert (before['pending_orders'], before['confirmed_orders']) == (1, 0)

    change_order_status(order, S.CONFIRMED)
    after_status, _ = get_dashboard(staff)
    assert (after_status['pending_orders'], after_status['confirmed_orders']) == (0, 1)

    make_order(customer)
    after_create, _ = get_dashboard(staff)
    assert after_create['today_orders'] == 2


@pytest.mark.django_db
def test_cache_entries_use_the_configured_timeout(customer, settings):
    settings.ORDER_DASHBOARD_CACHE_SECONDS = 60
    staff = staff_user('dash-ttl')
    make_order(customer)
    with mock.patch.object(views, '_cache_set', wraps=views._cache_set) as cache_set:
        get_dashboard(staff)
    assert cache_set.call_args.args[2] == 60


@pytest.mark.django_db
def test_analytics_are_shared_but_the_queue_follows_each_viewer(customer):
    order = make_order(customer)
    NotificationLog.objects.create(
        related_order=order,
        event_type=NotificationLog.Event.ORDER_CREATED,
        channel=NotificationLog.Channel.CONSOLE,
        status=NotificationLog.Status.SENT,
    )
    with_logs, _ = get_dashboard(staff_user('dash-logs', 'orders.view_notificationlog'))
    without_logs, _ = get_dashboard(staff_user('dash-nologs'))

    assert len(with_logs['delivery_queue'][0]['notification_logs']) == 1
    assert without_logs['delivery_queue'][0]['notification_logs'] == []
    for key in DASHBOARD_KEYS[:-1]:
        assert with_logs[key] == without_logs[key]


@pytest.mark.django_db
def test_cached_city_summary_labels_orders_without_a_city_in_each_viewers_language(customer):
    staff = staff_user('dash-languages')
    city, _ = City.objects.get_or_create(name='Samarkand')
    make_order(customer, city=city)
    make_order(customer)
    make_order(customer)
    client = APIClient()
    client.force_authenticate(staff)

    summaries = {}
    with (
        translation.override('en'),  # restores the test's language after the requests
        mock.patch.object(
            views, '_compute_dashboard_analytics', wraps=views._compute_dashboard_analytics
        ) as compute,
    ):
        for language in ('ru', 'uz', 'en'):
            response = client.get(reverse('order-dashboard'), HTTP_ACCEPT_LANGUAGE=language)
            assert response.status_code == 200
            summaries[language] = response.data['city_order_summary']

    # Computed once for the Russian viewer; Uzbek and English came from the cache.
    assert compute.call_count == 1
    assert summaries == {
        'ru': [{'city': 'Без города', 'count': 2}, {'city': 'Samarkand', 'count': 1}],
        'uz': [{'city': 'Shahar ko‘rsatilmagan', 'count': 2}, {'city': 'Samarkand', 'count': 1}],
        'en': [{'city': 'Unassigned', 'count': 2}, {'city': 'Samarkand', 'count': 1}],
    }


@pytest.mark.django_db
def test_consolidated_breakdowns_match_the_orders(customer):
    staff = staff_user('dash-breakdown')
    yesterday = timezone.now() - timedelta(days=1)
    paid_today = make_order(customer, payment_status=P.PAID, status=S.DELIVERED)
    OrderItem.objects.create(
        order=paid_today, product_name='Tulips', product_price='12.50', quantity=2
    )
    old = make_order(customer, payment_status=P.PAID, total_price=Decimal('10.00'))
    Order.objects.filter(pk=old.pk).update(paid_at=yesterday, created_at=yesterday)
    make_order(customer, status=S.PREPARING)
    make_order(customer, status=S.CANCELLED, payment_status=P.FAILED)

    data, _ = get_dashboard(staff)

    assert data['today_orders'] == 2
    assert (data['pending_orders'], data['preparing_orders'], data['delivered_orders']) == (1, 1, 1)
    assert data['total_revenue_today'] == '25.00'
    assert data['orders_by_status'] == [
        {'status': S.PENDING, 'count': 1},
        {'status': S.PREPARING, 'count': 1},
        {'status': S.DELIVERED, 'count': 1},
    ]
    assert data['payment_status_summary'] == [
        {'payment_status': P.UNPAID, 'count': 1},
        {'payment_status': P.PAID, 'count': 2},
    ]
    assert data['best_selling_products'] == [
        {'product_name': 'Tulips', 'quantity_sold': 2, 'revenue': '25.00'}
    ]
    assert [row['revenue'] for row in data['revenue_by_day']] == ['25.00', '10.00']


@pytest.mark.django_db
def test_today_and_month_figures_follow_the_tashkent_business_day(customer):
    """02:30 in Tashkent is still the previous day in UTC; the dashboard must not be."""
    staff = staff_user('dash-tashkent')
    now = datetime(2026, 3, 10, 21, 30, tzinfo=UTC)  # 2026-03-11 02:30 in Tashkent
    placed = {
        'today': (now, Decimal('25.00')),
        'late_last_night': (datetime(2026, 3, 10, 18, 30, tzinfo=UTC), Decimal('10.00')),
        'first_hour_of_month': (datetime(2026, 2, 28, 20, 0, tzinfo=UTC), Decimal('7.00')),
        'last_month': (datetime(2026, 2, 28, 18, 0, tzinfo=UTC), Decimal('3.00')),
    }
    for moment, total in placed.values():
        order = make_order(customer, payment_status=P.PAID, total_price=total)
        Order.objects.filter(pk=order.pk).update(created_at=moment, paid_at=moment)

    with mock.patch('django.utils.timezone.now', return_value=now):
        data, _ = get_dashboard(staff)

    assert data['today_orders'] == 1
    assert data['total_revenue_today'] == '25.00'
    assert data['total_revenue_month'] == '42.00'
    assert data['revenue_by_day'] == [
        {'date': '2026-03-11', 'revenue': '25.00', 'orders': 1},
        {'date': '2026-03-10', 'revenue': '10.00', 'orders': 1},
        {'date': '2026-03-01', 'revenue': '7.00', 'orders': 1},
        {'date': '2026-02-28', 'revenue': '3.00', 'orders': 1},
    ]


@pytest.mark.django_db
def test_dashboard_survives_an_unreachable_cache(customer):
    staff = staff_user('dash-down')
    make_order(customer)
    with (
        mock.patch.object(views.cache, 'get', side_effect=ConnectionError('redis down')),
        mock.patch.object(views.cache, 'set', side_effect=ConnectionError('redis down')),
    ):
        data, _ = get_dashboard(staff)
    assert data['pending_orders'] == 1


@pytest.mark.django_db
def test_orders_with_equal_timestamps_list_newest_id_first(customer):
    staff = staff_user('dash-ties')
    created = timezone.now()
    first, second = make_order(customer), make_order(customer)
    Order.objects.filter(pk__in=[first.pk, second.pk]).update(created_at=created)
    client = APIClient()
    client.force_authenticate(staff)
    results = client.get(reverse('order-list')).data['results']
    assert [row['id'] for row in results] == [second.pk, first.pk]


@pytest.mark.django_db
def test_order_list_indexes_exist_in_the_database():
    with connection.cursor() as cursor:
        constraints = connection.introspection.get_constraints(cursor, Order._meta.db_table)
    for name, columns in (
        ('order_created_desc_idx', ['created_at', 'id']),
        ('order_active_queue_idx', ['created_at', 'id']),
        ('order_updated_at_idx', ['updated_at']),
    ):
        assert constraints[name]['index'] is True
        assert constraints[name]['columns'] == columns


def _explain(queryset):
    sql, params = queryset.query.sql_with_params()
    with connection.cursor() as cursor:
        cursor.execute(f'EXPLAIN {sql}', params)
        return '\n'.join(row[0] for row in cursor.fetchall())


@pytest.mark.django_db
def test_postgres_uses_the_indexes_for_staff_reads(customer):
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL planner required')
    statuses = [S.DELIVERED] * 97 + [S.CANCELLED, S.PENDING, S.PREPARING]
    Order.objects.bulk_create(
        Order(
            user=customer,
            total_price=Decimal('5.00'),
            shipping_address='Bulk',
            phone='+998901234567',
            status=statuses[i % len(statuses)],
        )
        for i in range(20000)
    )
    with connection.cursor() as cursor:
        # auto_now fields ignore explicit values; spread the history over time.
        cursor.execute(
            "UPDATE orders_order SET created_at = %s + id * interval '1 minute', "
            "updated_at = %s + id * interval '1 minute'",
            [timezone.now() - timedelta(days=30)] * 2,
        )
        cursor.execute('ANALYZE orders_order')
    with CaptureQueriesContext(connection) as marker_query:
        Order.objects.aggregate(last_id=Max('id'), last_change=Max('updated_at'))

    staff_page = _explain(Order.objects.all()[:100])
    queue = _explain(Order.objects.filter(status__in=ACTIVE_FULFILLMENT_STATUSES)[:10])
    with connection.cursor() as cursor:
        cursor.execute(f'EXPLAIN {marker_query[0]["sql"]}')
        marker = '\n'.join(row[0] for row in cursor.fetchall())

    assert 'order_created_desc_idx' in staff_page and 'Seq Scan' not in staff_page
    assert 'order_active_queue_idx' in queue and 'Seq Scan' not in queue
    assert 'order_updated_at_idx' in marker and 'Seq Scan' not in marker
