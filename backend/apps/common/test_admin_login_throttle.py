"""The Django admin sign-in form limits password guesses per client and per account."""

import time

import pytest
from django.conf import settings
from django.contrib import admin
from django.core.cache import cache
from django.test import override_settings
from django.urls import reverse

from apps.users.models import User

from . import admin_login
from .admin_login import ThrottledAdminAuthenticationForm

PASSWORD = 'Correct-Horse-Battery-9'
LIMIT = 3


UNREACHABLE_REDIS = {
    'default': {
        'BACKEND': 'django.core.cache.backends.redis.RedisCache',
        # Nothing listens on port 1; fail fast instead of the production 2 s.
        'LOCATION': 'redis://127.0.0.1:1/0',
        'OPTIONS': {'socket_connect_timeout': 0.2, 'socket_timeout': 0.2},
    }
}


@pytest.fixture(autouse=True)
def small_limit():
    cache.clear()
    admin_login._fallback_cache.clear()
    with override_settings(ADMIN_LOGIN_ATTEMPT_LIMIT=LIMIT):
        yield
    cache.clear()
    admin_login._fallback_cache.clear()


class UnreachableCache:
    """Every operation fails the way a Redis outage does."""

    def __init__(self):
        self.calls = 0

    def _fail(self, *args, **kwargs):
        self.calls += 1
        raise ConnectionError('Error 10061 connecting to redis:6379.')

    add = incr = touch = _fail


@pytest.fixture
def staff(db):
    return User.objects.create_user(
        username='throttle-staff',
        email='throttle-staff@example.test',
        password=PASSWORD,
        is_staff=True,
    )


def sign_in(client, email, password, *, path='/admin/login/', ip='198.51.100.10', **extra):
    return client.post(
        path,
        {'username': email, 'password': password, 'next': '/admin/'},
        REMOTE_ADDR=ip,
        **extra,
    )


def assert_refused(response):
    assert response.status_code == 200
    # Checked by code: the message is translated on /ru/admin/ and /uz/admin/.
    errors = response.context['form'].non_field_errors().as_data()
    assert any(error.code == 'too_many_attempts' for error in errors), errors
    assert '_auth_user_id' not in response.wsgi_request.session


def test_admin_site_uses_the_throttled_form():
    reverse('admin:index')  # Loads the URLconf, which configures the admin site.
    assert admin.site.login_form is ThrottledAdminAuthenticationForm


@pytest.mark.django_db
def test_correct_password_within_the_limit_signs_in(client, staff):
    for _ in range(LIMIT - 1):
        assert sign_in(client, staff.email, 'wrong-password').status_code == 200

    response = sign_in(client, staff.email, PASSWORD)

    assert response.status_code == 302
    assert response.wsgi_request.session['_auth_user_id'] == str(staff.pk)


@pytest.mark.django_db
def test_one_client_is_refused_after_the_limit_even_with_the_right_password(client, staff):
    for number in range(LIMIT):
        sign_in(client, f'guess-{number}@example.test', 'wrong-password')

    assert_refused(sign_in(client, staff.email, PASSWORD))
    # A different client can still sign in to the same account.
    assert sign_in(client, staff.email, PASSWORD, ip='198.51.100.99').status_code == 302


@pytest.mark.django_db
def test_one_account_is_refused_after_the_limit_from_many_clients(client, staff):
    for number in range(LIMIT):
        sign_in(client, staff.email.upper(), 'wrong-password', ip=f'203.0.113.{number}')

    assert_refused(sign_in(client, staff.email, PASSWORD, ip='203.0.113.200'))


@pytest.mark.django_db
def test_language_prefixes_share_one_budget(client, staff):
    for path in ('/admin/login/', '/ru/admin/login/', '/uz/admin/login/'):
        sign_in(client, staff.email, 'wrong-password', path=path)

    assert_refused(sign_in(client, staff.email, PASSWORD, path='/ru/admin/login/'))


@pytest.mark.django_db
def test_spoofed_forwarded_for_header_does_not_reset_the_client_budget(client, staff):
    rest_framework = {**settings.REST_FRAMEWORK, 'NUM_PROXIES': 0}
    with override_settings(REST_FRAMEWORK=rest_framework):
        for number in range(LIMIT):
            sign_in(
                client,
                f'spoof-{number}@example.test',
                'wrong-password',
                HTTP_X_FORWARDED_FOR=f'192.0.2.{number}',
            )

        assert_refused(sign_in(client, staff.email, PASSWORD, HTTP_X_FORWARDED_FOR='192.0.2.250'))


@pytest.mark.django_db
def test_budget_returns_after_the_window(client, staff, monkeypatch):
    for _ in range(LIMIT):
        sign_in(client, staff.email, 'wrong-password')
    assert_refused(sign_in(client, staff.email, PASSWORD))

    later = time.time() + 15 * 60 + 1
    monkeypatch.setattr(time, 'time', lambda: later)

    assert sign_in(client, staff.email, PASSWORD).status_code == 302


@pytest.mark.django_db
def test_page_views_and_incomplete_posts_do_not_use_attempts(client, staff):
    for _ in range(LIMIT + 2):
        assert client.get('/admin/login/', REMOTE_ADDR='198.51.100.10').status_code == 200
        client.post('/admin/login/', {'username': staff.email}, REMOTE_ADDR='198.51.100.10')

    assert sign_in(client, staff.email, PASSWORD).status_code == 302


def test_counter_recreated_after_expiry_gets_a_new_window(monkeypatch):
    touched = []

    class ExpiredBetweenChecks:
        """Redis INCR re-creates a just-expired key with no expiry."""

        def add(self, key, value, timeout):
            return False

        def incr(self, key):
            return 1

        def touch(self, key, timeout):
            touched.append((key, timeout))
            return True

    monkeypatch.setattr(admin_login, 'cache', ExpiredBetweenChecks())

    assert admin_login._count_attempt('admin-login-attempts:ip:test', 900) == 1
    assert touched == [('admin-login-attempts:ip:test', 900)]


@pytest.mark.django_db
def test_admin_login_keeps_working_while_the_shared_cache_is_unreachable(client, staff, caplog):
    with override_settings(CACHES=UNREACHABLE_REDIS):
        response = sign_in(client, staff.email, PASSWORD)

    assert response.status_code == 302
    assert response.wsgi_request.session['_auth_user_id'] == str(staff.pk)
    warnings = [record.getMessage() for record in caplog.records]
    assert any('limit cache unavailable' in message for message in warnings)
    # Only the exception type is logged, never connection details.
    assert not any('127.0.0.1' in message for message in warnings)


@pytest.mark.django_db
def test_limit_still_applies_in_this_process_during_a_cache_outage(client, staff, monkeypatch):
    outage = UnreachableCache()
    monkeypatch.setattr(admin_login, 'cache', outage)

    for number in range(LIMIT):
        sign_in(client, f'outage-{number}@example.test', 'wrong-password')

    assert_refused(sign_in(client, staff.email, PASSWORD))
    # One failed call per request: the second bucket skips the dead cache.
    assert outage.calls == LIMIT + 1
    assert sign_in(client, staff.email, PASSWORD, ip='198.51.100.99').status_code == 302
