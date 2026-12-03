from unittest.mock import patch

import pytest
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from apps.orders.notification_services import NotificationPayload, send_notification
from apps.users.models import User


@pytest.mark.django_db
def test_readiness_hides_dependency_errors():
    client = APIClient()
    url = reverse('readiness')
    assert client.get(url).json() == {'status': 'ready'}
    with patch('config.health.cache.get', side_effect=RuntimeError('private detail')):
        response = client.get(url)
    assert response.status_code == 503
    assert response.json() == {'status': 'unavailable'}
    assert response['Cache-Control'] == 'no-store'


@pytest.mark.django_db
def test_authenticated_order_data_is_private():
    customer = User.objects.create_user('cache-check', 'cache-check@example.test')
    client = APIClient()
    client.force_authenticate(customer)

    response = client.get(reverse('order-list'))
    assert response.status_code == 200
    assert response['Cache-Control'] == 'private, no-store'


@pytest.mark.django_db
def test_checkout_applies_its_scoped_rate_limit():
    from django.core.cache import cache

    customer = User.objects.create_user('throttle-check', 'throttle@example.test')
    client = APIClient()
    client.force_authenticate(customer)
    key = f'throttle_order_create_{customer.pk}'
    cache.delete(key)
    with patch.object(ScopedRateThrottle, 'THROTTLE_RATES', {'order_create': '1/minute'}):
        assert client.post(reverse('order-create'), {}, format='json').status_code == 400
        response = client.post(reverse('order-create'), {}, format='json')
    cache.delete(key)

    assert response.status_code == 429
    assert int(response['Retry-After']) > 0


@pytest.mark.django_db
def test_console_notification_omits_customer_content(caplog, settings):
    settings.NOTIFICATIONS_ENABLED = True
    with caplog.at_level('INFO', logger='apps.orders.notification_services'):
        send_notification(
            NotificationPayload(
                'order_created', 'private@example.test', 'Private subject', 'Private body'
            )
        )

    assert 'event=order_created' in caplog.text
    for private in ('private@example.test', 'Private subject', 'Private body'):
        assert private not in caplog.text
