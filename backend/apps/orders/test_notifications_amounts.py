"""Notification amounts match what the customer pays, in the right currency."""

from datetime import timedelta
from decimal import Decimal
from unittest.mock import Mock, patch

import pytest
from django.core import mail
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.cart.models import Cart, CartItem
from apps.marketplace.models import City
from apps.products.models import Product
from apps.users.models import User

from .models import NotificationLog, Order
from .notification_services import format_order_amount, notify_order_status_changed
from .payments import calculate_payment_amount
from .pricing import price_units_to_uzs

pytestmark = pytest.mark.django_db


@pytest.fixture
def channels(settings):
    settings.NOTIFICATIONS_ENABLED = True
    settings.EMAIL_NOTIFICATIONS_ENABLED = True
    settings.TELEGRAM_NOTIFICATIONS_ENABLED = True
    settings.EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
    settings.EMAIL_HOST = 'smtp.example.test'
    settings.EMAIL_HOST_USER = 'orders@example.test'
    settings.EMAIL_HOST_PASSWORD = 'not-a-real-password'
    settings.DEFAULT_FROM_EMAIL = 'orders@example.test'
    settings.TELEGRAM_BOT_TOKEN = 'fake-token'
    settings.TELEGRAM_ADMIN_CHAT_ID = '123'
    settings.PAYMENT_UZS_PER_PRICE_UNIT = '12650'


@pytest.fixture
def tashkent():
    city, _ = City.objects.update_or_create(
        slug='tashkent',
        defaults={
            'name': 'Tashkent',
            'currency': City.Currency.UZS,
            'is_active': True,
            'default_delivery_fee': Decimal('2.37'),
            'free_delivery_threshold': Decimal('39.53'),
        },
    )
    return city


def place_cash_order(capture_on_commit, city_slug: str) -> tuple[Order, str, str]:
    user = User.objects.create_user(f'amounts-{city_slug}', f'amounts-{city_slug}@example.test')
    product = Product.objects.create(name=f'Peonies {city_slug}', price='20.00', stock=5)
    CartItem.objects.create(cart=Cart.objects.create(user=user), product=product, quantity=1)
    client = APIClient()
    client.force_authenticate(user)
    telegram_ok = Mock(status_code=200, text='{"ok": true}')
    telegram_ok.json.return_value = {'ok': True}
    with (
        patch('apps.orders.notification_services.requests.post', return_value=telegram_ok) as post,
        capture_on_commit(execute=True),
    ):
        response = client.post(
            reverse('order-create'),
            {
                'delivery_address': 'Amir Temur 1',
                'phone': '+998901234567',
                'delivery_date': (timezone.localdate() + timedelta(days=2)).isoformat(),
                'payment_method': Order.PaymentMethod.CASH,
                'city_slug': city_slug,
            },
            format='json',
        )
    assert response.status_code == 201, response.data
    order = Order.objects.get(pk=response.data['id'])
    assert order.total_price == Decimal('22.37')
    assert order.delivery_fee == Decimal('2.37')
    assert len(mail.outbox) == 1
    post.assert_called_once()
    return order, mail.outbox[0].body, post.call_args.kwargs['json']['text']


def test_uzs_order_notifications_show_the_amount_the_customer_pays(
    channels, tashkent, django_capture_on_commit_callbacks
):
    order, email_body, telegram_text = place_cash_order(
        django_capture_on_commit_callbacks, 'tashkent'
    )

    assert calculate_payment_amount(order) == Decimal('282980.50')
    assert 'Total: 282 980.50 UZS' in email_body
    assert 'Delivery fee: 29 980.50 UZS' in telegram_text
    assert 'Total: 282 980.50 UZS' in telegram_text
    for text in (email_body, telegram_text):
        assert '22.37' not in text
        assert '2.37 UZS' not in text
    logged = NotificationLog.objects.get(
        related_order=order, channel=NotificationLog.Channel.TELEGRAM
    )
    assert logged.message == telegram_text


def test_uzs_amount_follows_the_configured_payment_rate(channels, tashkent, settings):
    settings.PAYMENT_UZS_PER_PRICE_UNIT = '13000.5'
    order = Order.objects.create(
        user=User.objects.create_user('rate', 'rate@example.test'),
        city=tashkent,
        total_price=Decimal('22.37'),
        delivery_fee=Decimal('2.37'),
        shipping_address='Street',
        phone='+998901234567',
    )

    # 22.37 * 13000.5 = 290821.185, rounded half-up exactly as the provider charge.
    assert calculate_payment_amount(order) == Decimal('290821.19')
    assert format_order_amount(order, order.total_price) == '290 821.19 UZS'
    assert format_order_amount(order, order.delivery_fee) == '30 811.19 UZS'


def test_uzs_conversion_rounds_half_up_to_the_tiyin():
    # Payments and notifications share this conversion; banker's rounding would
    # give 0.00 and 0.02 here.
    assert price_units_to_uzs(Decimal('0.01'), Decimal('0.5')) == Decimal('0.01')
    assert price_units_to_uzs(Decimal('0.05'), Decimal('0.5')) == Decimal('0.03')
    assert price_units_to_uzs(Decimal('22.37'), Decimal('12650')) == Decimal('282980.50')


def test_usd_city_shows_base_unit_amounts(channels, django_capture_on_commit_callbacks):
    City.objects.create(
        name='Remote',
        slug='remote',
        currency=City.Currency.USD,
        default_delivery_fee=Decimal('2.37'),
        free_delivery_threshold=Decimal('39.53'),
    )

    _, email_body, telegram_text = place_cash_order(django_capture_on_commit_callbacks, 'remote')

    assert 'Total: 22.37 USD' in email_body
    assert 'Delivery fee: 2.37 USD' in telegram_text
    assert 'Total: 22.37 USD' in telegram_text
    assert 'UZS' not in email_body + telegram_text


@pytest.mark.parametrize(
    ('user_currency', 'expected'),
    [('UZS', '1 265 000.00 UZS'), ('USD', '100.00 USD')],
)
def test_order_without_city_uses_the_customer_currency(user_currency, expected, settings):
    settings.PAYMENT_UZS_PER_PRICE_UNIT = '12650'
    user = User.objects.create_user(
        f'no-city-{user_currency}', f'no-city-{user_currency}@example.test'
    )
    user.currency = user_currency
    user.save(update_fields=['currency'])
    order = Order.objects.create(
        user=user, total_price='100.00', shipping_address='Street', phone='+998901234567'
    )

    assert format_order_amount(order, order.total_price) == expected


def test_status_and_payment_messages_use_the_same_formatter(channels, tashkent):
    order = Order.objects.create(
        user=User.objects.create_user('status-amounts', 'status-amounts@example.test'),
        city=tashkent,
        total_price=Decimal('22.37'),
        delivery_fee=Decimal('2.37'),
        shipping_address='Street',
        phone='+998901234567',
        status=Order.Status.CONFIRMED,
    )
    telegram_ok = Mock(status_code=200, text='{"ok": true}')
    telegram_ok.json.return_value = {'ok': True}

    with patch('apps.orders.notification_services.requests.post', return_value=telegram_ok):
        logs = notify_order_status_changed(order)

    telegram = next(log for log in logs if log.channel == NotificationLog.Channel.TELEGRAM)
    assert telegram.message.endswith('total 282 980.50 UZS')
    email = next(log for log in logs if log.channel == NotificationLog.Channel.EMAIL)
    assert 'Total: 282 980.50 UZS' in email.message


def test_invalid_payment_rate_falls_back_to_an_honest_base_unit_label(tashkent, settings):
    settings.PAYMENT_UZS_PER_PRICE_UNIT = 'not-a-number'
    order = Order(city=tashkent, total_price=Decimal('22.37'))

    assert format_order_amount(order, order.total_price) == '22.37 USD'
