"""Contract C-B 1-5, 8 and 9: verified email addresses and registration."""

import base64
import json
import logging
import os
import subprocess
import sys
import time
from importlib import import_module
from smtplib import SMTPRecipientsRefused
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

import pytest
from django.conf import settings
from django.contrib import admin
from django.core import mail, signing
from django.core.cache import cache
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import RequestFactory, override_settings
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle, SimpleRateThrottle

from apps.marketplace.models import City
from config.settings.test_health_probe import BACKEND_ROOT
from config.settings.test_production_oauth import _import_production_settings

from .admin import UserAdmin
from .email_verification import (
    email_delivery_configured,
    make_token,
    send_verification_email,
)
from .models import SocialIdentity, User
from .test_sessions import PASSWORD, bearer, login
from .tokens import issue_token_pair
from .views import EmailVerificationDailyThrottle

FRONTEND = 'https://shop.example.test'
SENDER = 'Bloom & Petal <hello@shop.example.test>'
LOCMEM = 'django.core.mail.backends.locmem.EmailBackend'
SMTP = 'django.core.mail.backends.smtp.EmailBackend'
HOURS = 3600


@pytest.fixture
def email_configured():
    with override_settings(DEFAULT_FROM_EMAIL=SENDER, EMAIL_BACKEND=LOCMEM, FRONTEND_URL=FRONTEND):
        yield


@pytest.fixture
def email_not_configured():
    with override_settings(DEFAULT_FROM_EMAIL='', EMAIL_BACKEND=LOCMEM, FRONTEND_URL=FRONTEND):
        yield


@pytest.fixture
def user(db):
    return User.objects.create_user('verify-user', 'verify@example.test', PASSWORD)


def registration(**overrides):
    return {
        'username': 'new-customer',
        'email': 'New.Customer@Example.test',
        'password': PASSWORD,
        'password_confirm': PASSWORD,
        **overrides,
    }


def register(**overrides):
    return APIClient().post(reverse('register'), registration(**overrides), format='json')


def token_from(message) -> str:
    link = next(line for line in message.body.splitlines() if '/verify-email' in line)
    parts = urlsplit(link.strip())
    assert f'{parts.scheme}://{parts.netloc}' == FRONTEND
    assert parts.path == '/verify-email'
    assert parts.query == ''
    assert parts.fragment.startswith('token=')
    return parts.fragment.removeprefix('token=')


def verify(token, client=None):
    return (client or APIClient()).post(reverse('email-verify'), {'token': token}, format='json')


def request_link(access):
    return bearer(access).post(reverse('email-verification'), {}, format='json')


def token_issued_hours_ago(account, hours):
    with patch('django.core.signing.time.time', return_value=time.time() - hours * HOURS):
        return make_token(account)


# --- C-B 1: every representation of the current user -------------------------


@pytest.mark.django_db
def test_profile_reports_email_verified_and_clients_cannot_set_it(user):
    tokens = login(APIClient(), user)
    profile = bearer(tokens['access']).get(reverse('profile'))
    assert profile.data['email_verified'] is False
    assert profile.data['has_password'] is True

    patched = bearer(tokens['access']).patch(
        reverse('profile'), {'email_verified': True, 'bio': 'Roses'}, format='json'
    )
    assert patched.status_code == 200
    assert patched.data['email_verified'] is False
    assert patched.data['bio'] == 'Roses'
    user.refresh_from_db()
    assert user.email_verified is False

    User.objects.filter(pk=user.pk).update(email_verified=True)
    assert bearer(tokens['access']).get(reverse('profile')).data['email_verified'] is True


@pytest.mark.django_db
def test_login_and_registration_responses_include_email_verified(user, email_not_configured):
    User.objects.filter(pk=user.pk).update(email_verified=True)
    assert login(APIClient(), user)['user']['email_verified'] is True

    # Registration cannot mark its own address verified.
    created = register(email_verified=True)
    assert created.status_code == 201
    assert created.data['email_verified'] is False
    assert created.data['has_password'] is True
    assert User.objects.get(email='new.customer@example.test').email_verified is False


# --- C-B 2: registration sends a link after commit ---------------------------


@pytest.mark.django_db
def test_registration_without_email_delivery_creates_an_unverified_account(
    email_not_configured, django_capture_on_commit_callbacks
):
    with django_capture_on_commit_callbacks(execute=True):
        response = register()
    assert response.status_code == 201
    account = User.objects.get(email='new.customer@example.test')
    assert account.email_verified is False
    assert mail.outbox == []


@pytest.mark.django_db
def test_registration_sends_the_verification_link_only_after_commit(
    email_configured, django_capture_on_commit_callbacks
):
    with django_capture_on_commit_callbacks(execute=False) as callbacks:
        response = register()
    assert response.status_code == 201
    # Nothing is sent while the account could still be rolled back.
    assert mail.outbox == []
    assert len(callbacks) == 1

    callbacks[0]()
    assert len(mail.outbox) == 1
    message = mail.outbox[0]
    assert message.to == ['new.customer@example.test']
    assert message.from_email == SENDER
    assert message.subject == 'Confirm your email address for Bloom & Petal'
    assert message.content_subtype == 'plain'
    assert not message.alternatives

    verified = verify(token_from(message))
    assert verified.status_code == 200
    assert verified.data == {'email_verified': True}
    assert User.objects.get(email='new.customer@example.test').email_verified is True


@pytest.mark.django_db
def test_verification_email_never_repeats_account_supplied_text(
    email_configured, django_capture_on_commit_callbacks
):
    # Someone registering another person's address must not be able to put
    # their own words (a link, a phone number) into the email that person gets.
    with django_capture_on_commit_callbacks(execute=True):
        response = register(username='call-0000-or-visit-evil.example', bio='Visit evil.example')
    assert response.status_code == 201
    body = mail.outbox[0].body
    assert 'evil.example' not in body
    assert 'call-0000' not in body
    assert '&amp;' not in body + mail.outbox[0].subject


@pytest.mark.django_db
def test_registration_succeeds_when_the_email_cannot_be_sent(
    email_configured, django_capture_on_commit_callbacks, caplog
):
    address = 'new.customer@example.test'
    refused = SMTPRecipientsRefused({address: (550, b'mailbox unavailable')})
    with (
        patch('apps.users.email_verification.send_mail', side_effect=refused),
        caplog.at_level(logging.INFO, logger='apps.users'),
        django_capture_on_commit_callbacks(execute=True),
    ):
        response = register()
    assert response.status_code == 201
    account = User.objects.get(email=address)
    assert account.email_verified is False
    assert 'SMTPRecipientsRefused' in caplog.text
    assert address not in caplog.text.lower()
    assert all(record.exc_info is None for record in caplog.records)


@pytest.mark.django_db
def test_verification_email_is_never_logged(user, email_configured, caplog):
    with caplog.at_level(logging.DEBUG):
        assert send_verification_email(user) is True
        token = token_from(mail.outbox[0])
        assert verify(token).status_code == 200
    assert token not in caplog.text
    assert user.email not in caplog.text


@pytest.mark.parametrize(
    'overrides, configured',
    [
        ({'DEFAULT_FROM_EMAIL': '', 'EMAIL_BACKEND': LOCMEM}, False),
        ({'DEFAULT_FROM_EMAIL': '   ', 'EMAIL_BACKEND': LOCMEM}, False),
        ({'DEFAULT_FROM_EMAIL': SENDER, 'EMAIL_BACKEND': SMTP, 'EMAIL_HOST': ''}, False),
        (
            {
                'DEFAULT_FROM_EMAIL': SENDER,
                'EMAIL_BACKEND': 'django.core.mail.backends.dummy.EmailBackend',
            },
            False,
        ),
        ({'DEFAULT_FROM_EMAIL': SENDER, 'EMAIL_BACKEND': SMTP, 'EMAIL_HOST': 'smtp.test'}, True),
        ({'DEFAULT_FROM_EMAIL': SENDER, 'EMAIL_BACKEND': LOCMEM}, True),
    ],
)
def test_email_delivery_needs_a_sender_and_a_delivering_backend(overrides, configured):
    with override_settings(**overrides):
        assert email_delivery_configured() is configured


# --- C-B 3 and 4: signed, expiring tokens bound to the account and address ---


@pytest.mark.django_db
def test_verification_is_idempotent(user):
    token = make_token(user)
    first = verify(token)
    second = verify(token)
    assert first.status_code == second.status_code == 200
    assert first.data == second.data == {'email_verified': True}
    assert first['Cache-Control'] == 'no-store'
    user.refresh_from_db()
    assert user.email_verified is True


@pytest.mark.django_db
def test_token_stops_working_when_the_email_changes(user):
    token = make_token(user)
    User.objects.filter(pk=user.pk).update(email='changed@example.test')
    response = verify(token)
    assert response.status_code == 400
    assert response.data['code'] == 'invalid_token'
    assert User.objects.get(pk=user.pk).email_verified is False

    # A different spelling of the same address is the same address.
    User.objects.filter(pk=user.pk).update(email='Verify@Example.test')
    assert verify(token).status_code == 200


@pytest.mark.django_db
def test_token_is_bound_to_its_account(user):
    other = User.objects.create_user('other', 'other@example.test', PASSWORD)
    payload = signing.loads(make_token(user), salt='apps.users.email_verification')
    forged = signing.dumps({**payload, 'u': other.pk}, salt='apps.users.email_verification')
    response = verify(forged)
    assert response.status_code == 400
    assert response.data['code'] == 'invalid_token'
    assert not User.objects.filter(email_verified=True).exists()


@pytest.mark.django_db
def test_token_expires_after_the_configured_hours(user):
    expired = verify(token_issued_hours_ago(user, 49))
    assert expired.status_code == 400
    assert expired.data['code'] == 'expired_token'
    assert User.objects.get(pk=user.pk).email_verified is False

    with override_settings(EMAIL_VERIFICATION_TTL_HOURS=1):
        short = verify(token_issued_hours_ago(user, 2))
    assert short.data['code'] == 'expired_token'

    assert verify(token_issued_hours_ago(user, 47)).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize(
    'body',
    [
        {},
        {'token': ''},
        {'token': 'not-a-token'},
        {'token': ['list']},
        {'token': 'x' * 513},
    ],
)
def test_malformed_tokens_are_invalid(body):
    response = APIClient().post(reverse('email-verify'), body, format='json')
    assert response.status_code == 400
    assert response.data['code'] == 'invalid_token'


@pytest.mark.django_db
def test_tampered_foreign_and_orphaned_tokens_are_invalid(user):
    token = make_token(user)
    tampered = token[:-2] + ('AA' if not token.endswith('AA') else 'BB')
    other_purpose = signing.dumps(signing.loads(token, salt='apps.users.email_verification'))
    for candidate in (tampered, other_purpose):
        response = verify(candidate)
        assert response.status_code == 400
        assert response.data['code'] == 'invalid_token'

    inactive = make_token(user)
    User.objects.filter(pk=user.pk).update(is_active=False)
    assert verify(inactive).data['code'] == 'invalid_token'

    orphan = make_token(user)
    User.objects.filter(pk=user.pk).delete()
    assert verify(orphan).data['code'] == 'invalid_token'


@pytest.mark.django_db
def test_token_does_not_reveal_the_address(user):
    encoded = make_token(user).split(':', 1)[0]
    payload = base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)).decode()
    assert 'verify' not in payload.lower()
    assert 'example' not in payload.lower()
    assert json.loads(payload)['u'] == user.pk


@pytest.mark.django_db
def test_verification_ignores_a_signed_out_bearer_token(user):
    tokens = login(APIClient(), user)
    user.revoke_sessions()
    client = bearer(tokens['access'])
    assert client.get(reverse('profile')).status_code == 401
    assert verify(make_token(user), client).status_code == 200


# --- C-B 5: asking for a new link --------------------------------------------


@pytest.mark.django_db
def test_requesting_a_new_link_sends_one(user, email_configured):
    response = request_link(issue_token_pair(user)['access'])
    assert response.status_code == 202
    assert response.data == {}
    assert response['Cache-Control'] == 'no-store'
    assert [message.to for message in mail.outbox] == [[user.email]]
    assert verify(token_from(mail.outbox[0])).status_code == 200


@pytest.mark.django_db
def test_requesting_a_link_without_email_delivery_is_unavailable(user, email_not_configured):
    response = request_link(issue_token_pair(user)['access'])
    assert response.status_code == 503
    assert response.data['code'] == 'email_unavailable'
    assert mail.outbox == []


@pytest.mark.django_db
def test_requesting_a_link_when_sending_fails_is_unavailable(user, email_configured, caplog):
    with (
        patch('apps.users.email_verification.send_mail', side_effect=OSError(user.email)),
        caplog.at_level(logging.INFO),
    ):
        response = request_link(issue_token_pair(user)['access'])
    assert response.status_code == 503
    assert response.data['code'] == 'email_unavailable'
    assert user.email not in caplog.text


@pytest.mark.django_db
@pytest.mark.parametrize('configured', [True, False])
def test_verified_accounts_cannot_request_a_link(user, configured):
    User.objects.filter(pk=user.pk).update(email_verified=True)
    with override_settings(DEFAULT_FROM_EMAIL=SENDER if configured else '', EMAIL_BACKEND=LOCMEM):
        response = request_link(issue_token_pair(user)['access'])
    assert response.status_code == 409
    assert response.data['code'] == 'already_verified'
    assert mail.outbox == []


@pytest.mark.django_db
def test_requesting_a_link_needs_a_current_session(user, email_configured):
    assert APIClient().post(reverse('email-verification'), {}, format='json').status_code == 401
    tokens = issue_token_pair(user)
    user.revoke_sessions()
    response = request_link(tokens['access'])
    assert response.status_code == 401
    assert response.json()['code'] == 'session_revoked'
    assert mail.outbox == []


@pytest.mark.django_db
def test_verification_endpoints_are_throttled(user, email_configured):
    rates = {
        **ScopedRateThrottle.THROTTLE_RATES,
        'auth_email_verification': '1/hour',
        'auth_email_verify': '2/hour',
    }
    access = issue_token_pair(user)['access']
    cache.clear()
    try:
        with patch.object(ScopedRateThrottle, 'THROTTLE_RATES', rates):
            assert request_link(access).status_code == 202
            limited = request_link(access)
            assert verify('first').status_code == 400
            assert verify('second').status_code == 400
            verify_limited = verify(make_token(user))
    finally:
        cache.clear()
    assert limited.status_code == 429
    assert int(limited['Retry-After']) > 0
    assert len(mail.outbox) == 1
    assert verify_limited.status_code == 429
    assert User.objects.get(pk=user.pk).email_verified is False


def test_default_throttle_rates_cover_the_new_endpoints():
    rates = settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']
    assert 'auth_email_verify' in rates
    assert 'auth_email_verification' in rates
    assert 'auth_email_verification_daily' in rates


SENDING_RATES = {'auth_email_verification': '3/hour', 'auth_email_verification_daily': '5/day'}


def _base_settings_value(expression):
    """Evaluate ``expression`` against config.settings.base in a fresh interpreter."""
    environment = {
        key: value for key, value in os.environ.items() if key != 'EMAIL_VERIFICATION_TTL_HOURS'
    }
    environment['SECRET_KEY'] = 'base-settings-test-key'
    result = subprocess.run(
        [
            sys.executable,
            '-c',
            f'import json, config.settings.base as s; print(json.dumps({expression}))',
        ],
        cwd=BACKEND_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_verification_emails_default_to_three_an_hour_and_five_a_day():
    rates = _base_settings_value("s.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']")
    assert {scope: rates[scope] for scope in SENDING_RATES} == SENDING_RATES


@pytest.mark.django_db
def test_verification_emails_stop_at_the_daily_cap(user, email_configured):
    """Whoever registered an address must not be able to mail its owner without end."""
    access = issue_token_pair(user)['access']
    start = time.time()
    clock = Mock(return_value=start)

    def send_at(hours):
        clock.return_value = start + hours * HOURS
        return request_link(access)

    rates = {**SimpleRateThrottle.THROTTLE_RATES, **SENDING_RATES}
    cache.clear()
    try:
        with (
            # Both throttles read the rates and the clock of their base class.
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', rates),
            patch.object(SimpleRateThrottle, 'timer', clock),
        ):
            # Within the hourly rate every time, five sends in a few hours.
            sent = [send_at(0).status_code for _ in range(3)]
            sent += [send_at(2).status_code for _ in range(2)]
            capped = send_at(4)
            still_capped = send_at(23)
            next_day = send_at(24.5)
    finally:
        cache.clear()
    assert sent == [202] * 5
    assert capped.status_code == 429
    assert int(capped['Retry-After']) > 19 * HOURS
    assert still_capped.status_code == 429
    # One day after the first sends, the account can ask again.
    assert next_day.status_code == 202
    assert len(mail.outbox) == 6
    assert EmailVerificationDailyThrottle.scope == 'auth_email_verification_daily'


# --- C-B 8: registration validates the city like the profile -----------------


@pytest.mark.django_db
@pytest.mark.parametrize('city', ['SAMARKAND', 'samarkand-city'])
def test_registration_stores_the_served_city_name(city, email_not_configured):
    City.objects.create(name='Samarkand', slug='samarkand-city')
    response = register(city=city)
    assert response.status_code == 201
    assert response.data['city'] == 'Samarkand'
    assert User.objects.get(email='new.customer@example.test').city == 'Samarkand'


@pytest.mark.django_db
@pytest.mark.parametrize('city', ['Atlantis', 'Bukhara', '   ', ''])
def test_registration_rejects_cities_the_shop_does_not_serve(city, email_not_configured):
    City.objects.create(name='Bukhara', slug='bukhara', is_active=False)
    response = register(city=city)
    assert response.status_code == 400
    assert list(response.data) == ['city']
    assert not User.objects.filter(email='new.customer@example.test').exists()


@pytest.mark.django_db
def test_registration_without_a_city_keeps_the_default(email_not_configured):
    response = register()
    assert response.status_code == 201
    assert response.data['city'] == 'Tashkent'


# --- C-B 9: existing accounts ------------------------------------------------


def run_backfill():
    migration = import_module('apps.users.migrations.0017_user_email_verified')
    historical_apps = MigrationExecutor(connection).loader.project_state().apps
    migration.mark_provider_verified_emails(historical_apps, SimpleNamespace(connection=connection))


def identity(account, provider, *, email, verified):
    return SocialIdentity.objects.create(
        user=account,
        provider=provider,
        issuer=f'https://{provider}.example',
        subject=f'{provider}-{account.pk}',
        email=email,
        email_verified=verified,
    )


@pytest.mark.django_db
def test_backfill_trusts_only_provider_verified_matching_addresses():
    def account(name):
        return User.objects.create_user(name, f'{name}@example.test', PASSWORD)

    matching = account('matching')
    identity(matching, 'google', email='MATCHING@example.test', verified=True)
    second_method = account('second-method')
    identity(second_method, 'github', email='elsewhere@example.test', verified=True)
    identity(second_method, 'google', email='second-method@example.test', verified=True)
    other_address = account('other-address')
    identity(other_address, 'google', email='someone-else@example.test', verified=True)
    unverified = account('unverified')
    identity(unverified, 'microsoft', email='unverified@example.test', verified=False)
    lookalike = User.objects.create_user('lookalike', 'sam@example.test', PASSWORD)
    identity(lookalike, 'github', email='ſam@example.test', verified=True)
    without_identity = account('without-identity')
    User.objects.update(email_verified=False)

    run_backfill()

    verified = set(User.objects.filter(email_verified=True).values_list('pk', flat=True))
    assert verified == {matching.pk, second_method.pk}
    for unchanged in (other_address, unverified, lookalike, without_identity):
        assert unchanged.pk not in verified


# --- Admin: a new address is not verified ------------------------------------


@pytest.mark.django_db
@pytest.mark.parametrize(
    'new_email, still_verified',
    [('replacement@example.test', False), ('VERIFY@example.test', True)],
)
def test_admin_email_change_resets_verification(user, new_email, still_verified):
    User.objects.filter(pk=user.pk).update(email_verified=True)
    user.refresh_from_db()
    operator = User.objects.create_superuser('operator', 'operator@example.test', PASSWORD)
    request = RequestFactory().post('/admin/users/user/')
    request.user = operator
    model_admin = UserAdmin(User, admin.site)
    form = model_admin.get_form(request, user)(
        data={
            'username': user.username,
            'email': new_email,
            'first_name': '',
            'last_name': '',
            'is_active': 'on',
            'city': 'Tashkent',
            'language': 'EN',
            'currency': 'USD',
        },
        instance=user,
    )
    assert form.is_valid(), form.errors
    assert 'email_verified' not in form.fields
    model_admin.save_model(request, form.save(commit=False), form, change=True)
    user.refresh_from_db()
    assert user.email == new_email
    assert user.email_verified is still_verified


# --- Settings ----------------------------------------------------------------


def test_verification_lifetime_defaults_to_48_hours():
    environment = {
        key: value for key, value in os.environ.items() if key != 'EMAIL_VERIFICATION_TTL_HOURS'
    }
    environment['SECRET_KEY'] = 'base-settings-test-key'
    result = subprocess.run(
        [
            sys.executable,
            '-c',
            'import config.settings.base as s; print(s.EMAIL_VERIFICATION_TTL_HOURS)',
        ],
        cwd=BACKEND_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == '48'


@pytest.mark.parametrize('value', ['0', '-1'])
def test_production_rejects_a_non_positive_verification_lifetime(value):
    result = _import_production_settings(EMAIL_VERIFICATION_TTL_HOURS=value)
    assert result.returncode != 0
    assert 'EMAIL_VERIFICATION_TTL_HOURS must be greater than zero' in result.stderr


def test_production_accepts_an_explicit_verification_lifetime():
    result = _import_production_settings(EMAIL_VERIFICATION_TTL_HOURS='24')
    assert result.returncode == 0, result.stderr
