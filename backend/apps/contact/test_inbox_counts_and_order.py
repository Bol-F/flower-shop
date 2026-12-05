"""Support inbox: unread badge count and stable newest-first pagination."""

from datetime import timedelta

import pytest
from django.contrib.auth.models import Permission
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.contact.models import UserMessage
from apps.users.models import User


def make_user(name, **kwargs):
    return User.objects.create_user(
        username=name, email=f'{name}@example.test', password='unused-password', **kwargs
    )


def inbox_staff(name='inbox-viewer'):
    staff = make_user(name, is_staff=True)
    staff.user_permissions.add(
        Permission.objects.get(content_type__app_label='contact', codename='view_usermessage')
    )
    return staff


def client_for(user=None):
    client = APIClient()
    if user is not None:
        client.force_authenticate(user)
    return client


def messages_created_at_one_instant(user, total):
    created = [
        UserMessage.objects.create(user=user, subject='Same second', body=f'Message {index}')
        for index in range(total)
    ]
    UserMessage.objects.filter(pk__in=[message.pk for message in created]).update(
        created_at=timezone.now() - timedelta(minutes=1)
    )
    return sorted((message.pk for message in created), reverse=True)


def collect_pages(client, url, params=None):
    ids, page = [], 1
    while True:
        response = client.get(url, {**(params or {}), 'page': page, 'page_size': 2})
        assert response.status_code == 200
        ids.extend(item['id'] for item in response.data['results'])
        if not response.data['next']:
            return ids
        page += 1


@pytest.mark.django_db
class TestUnreadCount:
    url = '/api/contact/admin/messages/unread-count/'

    def test_route_name_resolves_to_contract_path(self):
        assert reverse('contact-admin-unread-count') == self.url

    def test_counts_only_unread_customer_messages(self):
        customer = make_user('unread-customer')
        UserMessage.objects.create(user=customer, subject='New', body='Unread one')
        UserMessage.objects.create(user=customer, subject='New', body='Unread two')
        UserMessage.objects.create(user=customer, subject='Seen', body='Read', is_read=True)
        UserMessage.objects.create(
            user=customer, subject='Reply', body='From support', is_from_admin=True
        )

        response = client_for(inbox_staff()).get(self.url)

        assert response.status_code == 200
        assert response.json() == {'unread_count': 2}
        assert 'no-store' in response['Cache-Control']

    def test_requires_the_inbox_view_permission(self):
        plain_staff = make_user('plain-staff', is_staff=True)
        customer = make_user('curious-customer')

        assert client_for().get(self.url).status_code == 401
        assert client_for(customer).get(self.url).status_code == 403
        assert client_for(plain_staff).get(self.url).status_code == 403


@pytest.mark.django_db
class TestStableOrdering:
    def test_customer_pages_are_newest_first_with_id_tie_break(self):
        customer = make_user('paging-customer')
        expected = messages_created_at_one_instant(customer, 5)

        ids = collect_pages(client_for(customer), reverse('contact-my-list'))

        assert ids == expected

    def test_admin_pages_are_newest_first_with_id_tie_break(self):
        customer = make_user('admin-paging-customer')
        expected = messages_created_at_one_instant(customer, 5)
        client = client_for(inbox_staff('paging-staff'))

        all_ids = collect_pages(client, reverse('contact-admin-list'))
        unread_ids = collect_pages(
            client,
            reverse('contact-admin-list'),
            {'is_read': 'false', 'user__email': customer.email},
        )

        assert all_ids == expected
        assert unread_ids == expected

    def test_newer_message_still_sorts_first(self):
        customer = make_user('newest-customer')
        older = messages_created_at_one_instant(customer, 2)
        newest = UserMessage.objects.create(user=customer, subject='Later', body='Newest')

        ids = collect_pages(client_for(customer), reverse('contact-my-list'))

        assert ids == [newest.pk, *older]
