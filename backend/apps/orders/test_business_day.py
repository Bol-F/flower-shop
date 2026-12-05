"""Business dates follow the Tashkent calendar at the UTC/Tashkent day boundary.

TIME_ZONE is UTC. Between 19:00 and 24:00 UTC it is already the next day in
Tashkent (UTC+5): every "today", date filter and day grouping must use the
Tashkent date.
"""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from django.urls import reverse
from django.utils import timezone, translation

from apps.users.models import User

from .business_day import (
    BUSINESS_TIME_ZONE,
    business_day_bounds,
    business_now,
    business_today,
)
from .models import NotificationLog, Order, PaymentAttempt, PaymentEvent

# 20:30 UTC on 10 March is 01:30 on 11 March in Tashkent.
LATE_EVENING_UTC = datetime(2026, 3, 10, 20, 30, tzinfo=UTC)
TASHKENT_TODAY = date(2026, 3, 11)
UTC_TODAY = date(2026, 3, 10)


@pytest.fixture
def frozen(monkeypatch):
    monkeypatch.setattr(timezone, 'now', lambda: LATE_EVENING_UTC)


@pytest.fixture
def staff_client(client, db):
    manager = User.objects.create_superuser(
        'business-day-manager', 'business-day-manager@example.test', 'unused-password'
    )
    client.force_login(manager)
    with translation.override('en'):
        yield client


def make_order(**values):
    number = Order.objects.count()
    customer = User.objects.create_user(
        f'business-day-{number}', f'business-day-{number}@example.test', 'unused-password'
    )
    created_at = values.pop('created_at', None)
    order = Order.objects.create(
        user=customer,
        total_price=Decimal('25.00'),
        shipping_address='Flower Street 5',
        phone='+998901234567',
        **values,
    )
    if created_at is not None:
        # auto_now_add ignores an explicit value.
        Order.objects.filter(pk=order.pk).update(created_at=created_at)
    return order


def make_notification_log():
    return NotificationLog.objects.create(
        event_type=NotificationLog.Event.ORDER_CREATED,
        channel=NotificationLog.Channel.CONSOLE,
        status=NotificationLog.Status.SENT,
    )


def make_payment_attempt():
    order = make_order(payment_method=Order.PaymentMethod.ONLINE)
    return PaymentAttempt.objects.create(
        order=order, provider='click', amount=Decimal('25.00'), idempotency_key=f'bd-{order.pk}'
    )


def make_payment_event():
    return PaymentEvent.objects.create(
        payment=make_payment_attempt(),
        source=PaymentEvent.Source.SYSTEM,
        event_type='business_day_probe',
    )


def created_at(row, moment):
    """Back-date ``row``; auto_now_add ignores an explicit value."""
    type(row).objects.filter(pk=row.pk).update(created_at=moment)
    return row


# Admins of timestamped order records, besides OrderAdmin, that filter on created_at.
TIMESTAMPED_ADMINS = [
    pytest.param('orders_notificationlog', make_notification_log, id='notification-log'),
    pytest.param('orders_paymentattempt', make_payment_attempt, id='payment-attempt'),
    pytest.param('orders_paymentevent', make_payment_event, id='payment-event'),
]


def test_helpers_use_the_tashkent_day_at_the_boundary(frozen):
    assert business_now().tzinfo == BUSINESS_TIME_ZONE
    assert business_now().hour == 1
    assert business_today() == TASHKENT_TODAY
    assert business_today(datetime(2026, 3, 10, 18, 59, tzinfo=UTC)) == UTC_TODAY
    start, end = business_day_bounds(TASHKENT_TODAY)
    assert start == datetime(2026, 3, 10, 19, 0, tzinfo=UTC)
    assert end == datetime(2026, 3, 11, 19, 0, tzinfo=UTC)
    assert start <= LATE_EVENING_UTC < end


def test_admin_delivery_date_today_filter_is_the_tashkent_day(staff_client, frozen):
    response = staff_client.get(reverse('admin:orders_order_changelist'))

    assert response.status_code == 200
    spec = next(
        spec
        for spec in response.context['cl'].filter_specs
        if getattr(spec, 'field_path', '') == 'delivery_date'
    )
    links = {str(title): params for title, params in spec.links}
    assert links['Today'] == {
        'delivery_date__gte': TASHKENT_TODAY,
        'delivery_date__lt': date(2026, 3, 12),
    }


def test_admin_created_today_filter_is_the_tashkent_day(staff_client, frozen):
    after_midnight = make_order(created_at=datetime(2026, 3, 10, 19, 30, tzinfo=UTC))
    make_order(created_at=datetime(2026, 3, 10, 18, 30, tzinfo=UTC))  # 23:30 on the 10th

    response = staff_client.get(reverse('admin:orders_order_changelist'))
    spec = next(
        spec
        for spec in response.context['cl'].filter_specs
        if getattr(spec, 'field_path', '') == 'created_at'
    )
    today = {str(title): params for title, params in spec.links}['Today']
    filtered = staff_client.get(reverse('admin:orders_order_changelist'), today)

    assert [order.pk for order in filtered.context['cl'].result_list] == [after_midnight.pk]


@pytest.mark.parametrize(('admin_name', 'make_row'), TIMESTAMPED_ADMINS)
def test_record_admins_created_today_filter_is_the_tashkent_day(
    staff_client, frozen, admin_name, make_row
):
    after_midnight = created_at(make_row(), datetime(2026, 3, 10, 19, 30, tzinfo=UTC))
    created_at(make_row(), datetime(2026, 3, 10, 18, 30, tzinfo=UTC))  # 23:30 on the 10th
    url = reverse(f'admin:{admin_name}_changelist')

    response = staff_client.get(url)
    spec = next(
        spec
        for spec in response.context['cl'].filter_specs
        if getattr(spec, 'field_path', '') == 'created_at'
    )
    today = {str(title): params for title, params in spec.links}['Today']
    filtered = staff_client.get(url, today)

    assert today['created_at__gte'] == datetime(2026, 3, 11, tzinfo=BUSINESS_TIME_ZONE)
    assert [row.pk for row in filtered.context['cl'].result_list] == [after_midnight.pk]


@pytest.mark.parametrize(('admin_name', 'make_row'), TIMESTAMPED_ADMINS)
def test_record_admin_pages_show_times_on_the_tashkent_clock(
    staff_client, frozen, admin_name, make_row
):
    row = created_at(make_row(), datetime(2026, 3, 10, 19, 30, tzinfo=UTC))

    listing = staff_client.get(reverse(f'admin:{admin_name}_changelist')).content.decode()
    detail = staff_client.get(reverse(f'admin:{admin_name}_change', args=[row.pk]))

    assert detail.status_code == 200
    for content in (listing, detail.content.decode()):
        assert 'March 11, 2026, 12:30 a.m.' in content
        assert '7:30 p.m.' not in content


def test_admin_date_hierarchy_groups_orders_by_tashkent_day(staff_client, frozen):
    order = make_order(created_at=LATE_EVENING_UTC)
    url = reverse('admin:orders_order_changelist')

    month = staff_client.get(url, {'created_at__year': '2026', 'created_at__month': '3'})
    day = staff_client.get(
        url, {'created_at__year': '2026', 'created_at__month': '3', 'created_at__day': '11'}
    )

    content = month.content.decode()
    assert 'created_at__day=11' in content
    assert 'created_at__day=10' not in content
    assert [row.pk for row in day.context['cl'].result_list] == [order.pk]


def test_admin_overdue_filter_uses_the_tashkent_day(staff_client, frozen):
    overdue = make_order(delivery_date=UTC_TODAY)
    make_order(delivery_date=TASHKENT_TODAY)

    response = staff_client.get(reverse('admin:orders_order_changelist'), {'attention': 'overdue'})

    assert [order.pk for order in response.context['cl'].result_list] == [overdue.pk]


def test_admin_order_page_shows_times_on_the_tashkent_clock(staff_client, frozen):
    order = make_order(payment_method=Order.PaymentMethod.CASH)
    Order.objects.filter(pk=order.pk).update(paid_at=LATE_EVENING_UTC)

    response = staff_client.get(reverse('admin:orders_order_change', args=[order.pk]))

    content = response.content.decode()
    assert 'March 11, 2026, 1:30 a.m.' in content
    assert '8:30 p.m.' not in content


def make_product():
    from apps.products.models import Product

    number = Product.objects.count()
    return Product.objects.create(
        name=f'Business day bouquet {number}',
        slug=f'business-day-bouquet-{number}',
        description='Tulips',
        price=Decimal('25.00'),
    )


def make_support_message():
    from apps.contact.models import UserMessage

    order = make_order()
    return UserMessage.objects.create(user=order.user, subject='Delivery', body='When?')


def make_review():
    from apps.reviews.models import Review

    order = make_order()
    return Review.objects.create(product='tulips', user=order.user, rating=5)


# Admins outside the orders app whose date hierarchy groups rows by created_at.
DATE_HIERARCHY_ADMINS = [
    pytest.param('products_product', make_product, id='product'),
    pytest.param('contact_usermessage', make_support_message, id='support-message'),
    pytest.param('reviews_review', make_review, id='review'),
]


@pytest.mark.parametrize(('admin_name', 'make_row'), DATE_HIERARCHY_ADMINS)
def test_other_admin_date_hierarchies_group_by_tashkent_day(
    staff_client, frozen, admin_name, make_row
):
    row = created_at(make_row(), LATE_EVENING_UTC)
    url = reverse(f'admin:{admin_name}_changelist')

    month = staff_client.get(url, {'created_at__year': '2026', 'created_at__month': '3'})
    day = staff_client.get(
        url, {'created_at__year': '2026', 'created_at__month': '3', 'created_at__day': '11'}
    )

    content = month.content.decode()
    assert 'created_at__day=11' in content
    assert 'created_at__day=10' not in content
    assert [listed.pk for listed in day.context['cl'].result_list] == [row.pk]
