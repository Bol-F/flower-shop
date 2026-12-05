"""The admin dashboard's "today" follows the Tashkent delivery calendar."""

from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import pytest
from django.contrib.auth.models import Permission
from django.test import RequestFactory
from django.utils import translation

from apps.orders.models import Order
from apps.users.models import User
from apps.users.templatetags.flower_admin import flower_dashboard

# 20:30 UTC is already 01:30 the next morning in Tashkent (UTC+5).
LATE_EVENING_UTC = datetime(2026, 3, 10, 20, 30, tzinfo=UTC)
TASHKENT_TODAY = date(2026, 3, 11)
UTC_TODAY = date(2026, 3, 10)


def make_order(user, delivery_date):
    return Order.objects.create(
        user=user,
        total_price=Decimal('125000.00'),
        shipping_address='Flower Street 12',
        phone='+998900000000',
        delivery_date=delivery_date,
    )


@pytest.mark.django_db
def test_deliveries_today_counts_the_tashkent_date_after_utc_evening():
    staff = User.objects.create_user(
        username='dashboard-staff',
        email='dashboard-staff@example.test',
        password='x',
        is_staff=True,
    )
    staff.user_permissions.add(
        Permission.objects.get(content_type__app_label='orders', codename='view_order')
    )
    customer = User.objects.create_user(
        username='dashboard-customer', email='dashboard-customer@example.test', password='x'
    )
    make_order(customer, TASHKENT_TODAY)
    make_order(customer, TASHKENT_TODAY)
    make_order(customer, UTC_TODAY)
    request = RequestFactory().get('/admin/')
    request.user = staff

    with (
        translation.override('en-us'),
        patch('django.utils.timezone.now', return_value=LATE_EVENING_UTC),
    ):
        dashboard = flower_dashboard({'request': request})

    assert dashboard['today'] == TASHKENT_TODAY
    card = next(card for card in dashboard['cards'] if card['label'] == 'Deliveries today')
    assert card['value'] == 2
    query = parse_qs(urlsplit(card['url']).query)
    assert query['delivery_date__exact'] == [TASHKENT_TODAY.isoformat()]
