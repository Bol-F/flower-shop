"""User admin: ledger-managed loyalty balances and removal of linked sign-in identities."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.contrib import admin
from django.contrib.auth.models import Permission
from django.test import RequestFactory
from django.urls import reverse
from django.utils import timezone
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken

from apps.marketplace.models import LoyaltyEntry
from apps.marketplace.services import award_loyalty_points_if_eligible
from apps.orders.models import Order
from apps.users.admin import SocialIdentityInline
from apps.users.models import OAuthExchangeCode, SocialIdentity, User


@pytest.fixture
def owner(db):
    return User.objects.create_superuser(
        username='accounts-owner', email='accounts-owner@example.test', password='unused-password'
    )


@pytest.fixture
def customer(db):
    return User.objects.create_user(
        username='accounts-customer',
        email='accounts-customer@example.test',
        password='unused-password',
    )


def admin_request(user, method='get', path='/admin/'):
    request = getattr(RequestFactory(), method)(path)
    request.user = user
    return request


def change_payload(user, **changes):
    return {
        'username': user.username,
        'email': user.email,
        'first_name': user.first_name,
        'last_name': user.last_name,
        'is_active': 'on',
        'phone': user.phone,
        'address': user.address,
        'city': user.city,
        'language': user.language,
        'currency': user.currency,
        'social_identities-TOTAL_FORMS': '0',
        'social_identities-INITIAL_FORMS': '0',
        'social_identities-MIN_NUM_FORMS': '0',
        'social_identities-MAX_NUM_FORMS': '1000',
        '_save': 'Save',
        **changes,
    }


def identity(user, provider=SocialIdentity.Provider.GITHUB, subject='backdoor'):
    return SocialIdentity.objects.create(
        user=user, provider=provider, issuer='https://github.com', subject=subject
    )


@pytest.mark.django_db
class TestLoyaltyBalanceIsLedgerManaged:
    def test_balance_and_debt_are_read_only_for_superusers(self, owner, customer):
        user_admin = admin.site._registry[User]
        request = admin_request(owner)

        readonly = set(user_admin.get_readonly_fields(request, customer))
        form_fields = set(user_admin.get_form(request, customer).base_fields)

        assert {'loyalty_points', 'loyalty_points_debt'} <= readonly
        assert not {'loyalty_points', 'loyalty_points_debt'} & form_fields

    def test_stale_change_form_keeps_points_awarded_after_it_was_opened(
        self, owner, customer, client
    ):
        client.force_login(owner)
        url = reverse('admin:users_user_change', args=[customer.pk])
        assert client.get(url).status_code == 200
        order = Order.objects.create(
            user=customer,
            total_price=Decimal('25.00'),
            shipping_address='Flower Street',
            phone='+998901234567',
            status=Order.Status.DELIVERED,
            payment_status=Order.PaymentStatus.PAID,
        )
        award_loyalty_points_if_eligible(order)

        response = client.post(
            url, change_payload(customer, phone='+998900000000', loyalty_points='0')
        )

        assert response.status_code == 302
        customer.refresh_from_db()
        assert customer.phone == '+998900000000'
        assert customer.loyalty_points == 25
        ledger = sum(
            entry.points if entry.kind == LoyaltyEntry.Kind.EARNED else -entry.points
            for entry in LoyaltyEntry.objects.filter(order__user=customer)
        )
        assert ledger == customer.loyalty_points - customer.loyalty_points_debt

    def test_forged_balance_post_from_superuser_is_ignored(self, owner, customer, client):
        client.force_login(owner)

        response = client.post(
            reverse('admin:users_user_change', args=[customer.pk]),
            change_payload(customer, loyalty_points='999999'),
        )

        assert response.status_code == 302
        customer.refresh_from_db()
        assert customer.loyalty_points == 0


@pytest.mark.django_db
class TestSocialIdentityRemoval:
    def test_only_superusers_may_delete_and_the_inline_stays_read_only(self, owner, customer):
        staff = User.objects.create_user(
            username='identity-staff',
            email='identity-staff@example.test',
            password='unused-password',
            is_staff=True,
        )
        staff.user_permissions.add(
            *Permission.objects.filter(
                content_type__app_label='users', codename__endswith='_socialidentity'
            )
        )
        linked = identity(customer)
        identity_admin = admin.site._registry[SocialIdentity]
        inline = SocialIdentityInline(User, admin.site)

        assert identity_admin.has_delete_permission(admin_request(owner), linked)
        assert not identity_admin.has_delete_permission(admin_request(staff), linked)
        assert not inline.has_delete_permission(admin_request(owner), customer)
        assert not inline.has_change_permission(admin_request(owner), customer)
        assert not inline.has_add_permission(admin_request(owner), customer)

    def test_delete_view_removes_identity_and_ends_its_sessions(self, owner, customer, client):
        linked = identity(customer)
        refresh = RefreshToken.for_user(customer)
        code = OAuthExchangeCode.objects.create(
            user=customer,
            token_digest='a' * 64,
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        client.force_login(owner)

        response = client.post(
            reverse('admin:users_socialidentity_delete', args=[linked.pk]), {'post': 'yes'}
        )

        assert response.status_code == 302
        assert not SocialIdentity.objects.filter(pk=linked.pk).exists()
        assert BlacklistedToken.objects.filter(token__jti=refresh['jti']).exists()
        code.refresh_from_db()
        assert code.expires_at <= timezone.now()

    def test_bulk_delete_revokes_each_affected_account(self, owner, customer, client):
        other = User.objects.create_user(
            username='accounts-other', email='accounts-other@example.test', password='unused'
        )
        identities = [identity(customer, subject='one'), identity(other, subject='two')]
        kept = identity(customer, provider=SocialIdentity.Provider.GOOGLE, subject='kept')
        RefreshToken.for_user(customer)
        RefreshToken.for_user(other)
        client.force_login(owner)

        response = client.post(
            reverse('admin:users_socialidentity_changelist'),
            {
                'action': 'delete_selected',
                '_selected_action': [str(item.pk) for item in identities],
                'post': 'yes',
            },
        )

        assert response.status_code == 302
        assert list(SocialIdentity.objects.values_list('pk', flat=True)) == [kept.pk]
        for user in (customer, other):
            outstanding = OutstandingToken.objects.filter(user=user)
            assert outstanding.exists()
            assert not outstanding.filter(blacklistedtoken__isnull=True).exists()

    def test_warns_when_the_account_is_left_without_a_sign_in_method(self, owner, client):
        passwordless = User.objects.create_user(
            username='oauth-only', email='oauth-only@example.test', password=None
        )
        linked = identity(passwordless)
        client.force_login(owner)

        response = client.post(
            reverse('admin:users_socialidentity_delete', args=[linked.pk]),
            {'post': 'yes'},
            follow=True,
        )

        shown = [str(message) for message in response.context['messages']]
        assert any('no remaining sign-in method' in message for message in shown), shown
