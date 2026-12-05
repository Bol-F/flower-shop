"""Contract C-A 6: failed API sign-ins are limited per account and per client address."""

import json
import os
import subprocess
import sys
import time
from unittest.mock import patch

import pytest
from django.core.cache import cache
from django.db import connection
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework_simplejwt import serializers as simplejwt_serializers

from apps.common import login_limit
from apps.common.login_limit import api_login_limiter
from config.settings.test_health_probe import BACKEND_ROOT
from config.settings.test_production_oauth import _import_production_settings

from .models import User

PASSWORD = 'Login-Limit-Pass-9'
LIMIT = 3
WINDOW = 900
LOGIN_SETTINGS = ('LOGIN_ATTEMPT_LIMIT', 'LOGIN_ATTEMPT_WINDOW_SECONDS')


@pytest.fixture(autouse=True)
def small_limit():
    cache.clear()
    api_login_limiter.fallback.clear()
    with override_settings(LOGIN_ATTEMPT_LIMIT=LIMIT, LOGIN_ATTEMPT_WINDOW_SECONDS=WINDOW):
        yield
    cache.clear()
    api_login_limiter.fallback.clear()


@pytest.fixture
def account(db):
    return User.objects.create_user('limited', 'limited@example.test', PASSWORD)


def sign_in(email, password, *, ip='198.51.100.20'):
    return APIClient().post(
        reverse('login'), {'email': email, 'password': password}, format='json', REMOTE_ADDR=ip
    )


def assert_limited(response):
    assert response.status_code == 429
    body = response.json()
    assert body['code'] == 'login_rate_limited'
    assert body['detail']
    assert 1 <= int(response['Retry-After']) <= WINDOW
    assert response['Cache-Control'] == 'no-store'
    assert 'access' not in body


@pytest.mark.django_db
def test_account_is_limited_across_client_addresses_before_the_password_is_checked(account):
    for number in range(LIMIT):
        assert sign_in(account.email, 'wrong', ip=f'203.0.113.{number}').status_code == 401

    with patch.object(
        simplejwt_serializers, 'authenticate', wraps=simplejwt_serializers.authenticate
    ) as authenticate:
        response = sign_in(account.email.upper(), PASSWORD, ip='203.0.113.200')

    assert_limited(response)
    authenticate.assert_not_called()


@pytest.mark.django_db
def test_the_frontend_origin_can_read_retry_after(account):
    for _ in range(LIMIT):
        sign_in(account.email, 'wrong')

    response = APIClient().post(
        reverse('login'),
        {'email': account.email, 'password': PASSWORD},
        format='json',
        REMOTE_ADDR='198.51.100.20',
        HTTP_ORIGIN='http://localhost:3000',
    )

    assert_limited(response)
    assert response['Access-Control-Allow-Origin'] == 'http://localhost:3000'
    exposed = [
        name.strip().lower() for name in response['Access-Control-Expose-Headers'].split(',')
    ]
    assert 'retry-after' in exposed


def _compare_upper(left, right):
    left, right = left.upper(), right.upper()
    return (left > right) - (left < right)


@pytest.fixture
def unicode_case_folding(db):
    """Match ``email__iexact`` the way a Unicode-aware database collation does.

    PostgreSQL compares UPPER(email) = UPPER(value). Under the collations
    production databases use (ICU, builtin C.UTF-8, libc xx_XX.UTF-8),
    UPPER('ſ') is 'S' and UPPER('ı') is 'I', letters Python's lower() keeps.
    SQLite's LIKE folds ASCII only, so there the same comparison is installed
    as a collation for this test.
    """
    if connection.vendor == 'postgresql':
        with connection.cursor() as cursor:
            cursor.execute("SELECT upper('ſ') = 'S' AND upper('ı') = 'I'")
            if not cursor.fetchone()[0]:
                pytest.skip('The test database collation folds ASCII letters only.')
        yield
        return
    if connection.vendor != 'sqlite':
        pytest.skip('No Unicode case folding available for this database.')
    connection.ensure_connection()
    connection.connection.create_collation('unicode_upper', _compare_upper)
    try:
        with pytest.MonkeyPatch.context() as patcher:
            # The test emails hold no LIKE wildcards, so the escaped value is unchanged.
            patcher.setitem(connection.operators, 'iexact', '= %s COLLATE unicode_upper')
            yield
    finally:
        connection.connection.create_collation('unicode_upper', None)


@pytest.mark.django_db
def test_every_spelling_of_an_account_shares_its_failure_budget(unicode_case_folding):
    victim = User.objects.create_user('sister', 'sister@example.test', PASSWORD)
    lookalikes = (
        'ſister@example.test',
        'sıster@example.test',
        'siſter@example.test',
        'sıſter@example.test',
    )
    for spelling in lookalikes:
        # The database resolves every spelling to the same account...
        assert User.objects.get(email__iexact=spelling) == victim
    # ...that Python's lower() keeps apart.
    assert len({spelling.lower() for spelling in lookalikes}) == len(lookalikes)

    for number, spelling in enumerate(lookalikes[:LIMIT]):
        assert sign_in(spelling, 'wrong', ip=f'203.0.113.{number}').status_code == 401

    with patch.object(
        simplejwt_serializers, 'authenticate', wraps=simplejwt_serializers.authenticate
    ) as authenticate:
        unused_spelling = sign_in(lookalikes[LIMIT], PASSWORD, ip='203.0.113.100')
        plain_spelling = sign_in(victim.email, PASSWORD, ip='203.0.113.101')

    assert_limited(unused_spelling)
    assert_limited(plain_spelling)
    authenticate.assert_not_called()


@pytest.mark.django_db
def test_client_address_is_limited_across_accounts(account):
    for number in range(LIMIT):
        assert sign_in(f'nobody-{number}@example.test', 'wrong').status_code == 401

    assert_limited(sign_in(account.email, PASSWORD))
    # The account itself is not locked: another client signs in normally.
    assert sign_in(account.email, PASSWORD, ip='198.51.100.99').status_code == 200


@pytest.mark.django_db
def test_successful_sign_in_clears_the_account_failures(account):
    for _ in range(LIMIT - 1):
        assert sign_in(account.email, 'wrong', ip='192.0.2.1').status_code == 401
    assert sign_in(account.email, PASSWORD, ip='192.0.2.2').status_code == 200

    for _ in range(LIMIT):
        assert sign_in(account.email, 'wrong', ip='192.0.2.3').status_code == 401
    assert_limited(sign_in(account.email, PASSWORD, ip='192.0.2.4'))


@pytest.mark.django_db
def test_successful_sign_ins_do_not_use_the_budget(account):
    for _ in range(LIMIT * 3):
        assert sign_in(account.email, PASSWORD).status_code == 200
    assert sign_in(account.email, 'wrong').status_code == 401


@pytest.mark.django_db
def test_refused_requests_cannot_lock_out_other_accounts(account):
    for number in range(LIMIT):
        sign_in(f'spray-{number}@example.test', 'wrong', ip='198.51.100.66')
    # The blocked client keeps naming the victim; none of it may count.
    for _ in range(LIMIT * 2):
        assert_limited(sign_in(account.email, 'wrong', ip='198.51.100.66'))

    assert sign_in(account.email, PASSWORD, ip='198.51.100.67').status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize(
    'body',
    (
        {'email': 'limited@example.test'},
        {'email': 'limited@example.test', 'password': ''},
        {'email': 'x' * 300, 'password': 'wrong'},
    ),
)
def test_invalid_requests_check_no_password_and_use_no_attempt(account, body):
    for _ in range(LIMIT + 2):
        response = APIClient().post(reverse('login'), body, format='json')
        assert response.status_code == 400
    for _ in range(LIMIT):
        assert sign_in(account.email, 'wrong', ip='127.0.0.1').status_code == 401
    assert_limited(sign_in(account.email, PASSWORD, ip='127.0.0.1'))


@pytest.mark.django_db
def test_inactive_accounts_count_as_failures(account):
    account.is_active = False
    account.save(update_fields=['is_active'])
    for _ in range(LIMIT):
        assert sign_in(account.email, PASSWORD).status_code == 401
    assert_limited(sign_in(account.email, PASSWORD))


@pytest.mark.django_db
def test_retry_after_counts_down_and_the_window_ends(account, monkeypatch):
    start = time.time()
    for _ in range(LIMIT):
        sign_in(account.email, 'wrong')

    monkeypatch.setattr(time, 'time', lambda: start + 600)
    response = sign_in(account.email, PASSWORD)
    assert_limited(response)
    assert WINDOW - 600 - 5 <= int(response['Retry-After']) <= WINDOW - 600 + 5

    monkeypatch.setattr(time, 'time', lambda: start + WINDOW + 1)
    assert sign_in(account.email, PASSWORD).status_code == 200


class UnreachableCache:
    """Every operation fails the way a Redis outage does."""

    def __init__(self):
        self.calls = 0

    def _fail(self, *args, **kwargs):
        self.calls += 1
        raise ConnectionError('Error 10061 connecting to redis:6379.')

    add = incr = decr = touch = get = set = delete_many = _fail


@pytest.mark.django_db
def test_limit_holds_in_this_process_while_the_shared_cache_is_down(account, monkeypatch, caplog):
    monkeypatch.setattr(login_limit, 'cache', UnreachableCache())

    assert sign_in(account.email, PASSWORD).status_code == 200
    for _ in range(LIMIT):
        assert sign_in(account.email, 'wrong').status_code == 401
    assert_limited(sign_in(account.email, PASSWORD))

    warnings = [record.getMessage() for record in caplog.records]
    assert any('API sign-in limit cache unavailable' in message for message in warnings)
    assert not any('redis' in message.lower() for message in warnings)


@pytest.mark.django_db
def test_counters_never_hold_raw_addresses_or_emails(account):
    sign_in(account.email, 'wrong', ip='198.51.100.77')
    keys = [key for key in cache._cache if 'api-login-failures' in key]
    assert keys
    assert not any(account.email in key or '198.51.100.77' in key for key in keys)


# --- Settings ----------------------------------------------------------------------


def test_login_limits_and_reuse_grace_have_documented_defaults():
    names = [*LOGIN_SETTINGS, 'REFRESH_TOKEN_REUSE_GRACE_SECONDS']
    environment = {key: value for key, value in os.environ.items() if key not in names}
    environment['SECRET_KEY'] = 'base-settings-test-key'
    script = (
        'import json, config.settings.base as s; '
        f'print(json.dumps({{name: getattr(s, name) for name in {names!r}}}))'
    )
    result = subprocess.run(
        [sys.executable, '-c', script],
        cwd=BACKEND_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        'LOGIN_ATTEMPT_LIMIT': 10,
        'LOGIN_ATTEMPT_WINDOW_SECONDS': 900,
        'REFRESH_TOKEN_REUSE_GRACE_SECONDS': 30,
    }


@pytest.mark.parametrize('setting_name', [*LOGIN_SETTINGS, 'REFRESH_TOKEN_REUSE_GRACE_SECONDS'])
@pytest.mark.parametrize('value', ['0', '-1'])
def test_production_rejects_non_positive_session_limits(setting_name, value):
    result = _import_production_settings(**{setting_name: value})
    assert result.returncode != 0
    assert f'{setting_name} must be greater than zero' in result.stderr


def test_production_accepts_explicit_session_limits():
    result = _import_production_settings(
        LOGIN_ATTEMPT_LIMIT='5',
        LOGIN_ATTEMPT_WINDOW_SECONDS='600',
        REFRESH_TOKEN_REUSE_GRACE_SECONDS='15',
    )
    assert result.returncode == 0, result.stderr
