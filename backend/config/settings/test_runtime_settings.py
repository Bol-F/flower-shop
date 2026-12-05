"""Operational settings shared by every environment."""

import json
import os
import subprocess
import sys

import pytest
from django.conf import settings
from django.core.mail import get_connection

from .test_health_probe import BACKEND_ROOT
from .test_production_oauth import _import_production_settings

DOCUMENTED_DEFAULTS = {
    'EMAIL_TIMEOUT': 10,
    'AUTH_SESSION_MAX_AGE_DAYS': 30,
    'OAUTH_LINK_REAUTH_SECONDS': 600,
    'PROXY_DIAGNOSTICS_LOGGING': False,
    'CART_MAX_ITEM_QUANTITY': 10,
    'MAX_OPEN_CASH_ORDERS_PER_CUSTOMER': 3,
    'ORDER_DASHBOARD_CACHE_SECONDS': 60,
    'ADMIN_LOGIN_ATTEMPT_LIMIT': 10,
    'ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS': 900,
    'LOGIN_ATTEMPT_LIMIT': 10,
    'LOGIN_ATTEMPT_WINDOW_SECONDS': 900,
    'REFRESH_TOKEN_REUSE_GRACE_SECONDS': 30,
    'EMAIL_VERIFICATION_TTL_HOURS': 48,
    'NOTIFICATIONS_ASYNC': False,
}
OPERATOR_LIMITS = [name for name, value in DOCUMENTED_DEFAULTS.items() if type(value) is int]


def test_documented_defaults_apply_when_the_environment_is_silent():
    environment = {
        key: value for key, value in os.environ.items() if key not in DOCUMENTED_DEFAULTS
    }
    environment['SECRET_KEY'] = 'base-settings-test-key'
    script = (
        'import json, config.settings.base as s; '
        f'print(json.dumps({{name: getattr(s, name) for name in {list(DOCUMENTED_DEFAULTS)!r}}}))'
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
    assert json.loads(result.stdout) == DOCUMENTED_DEFAULTS


def test_smtp_connections_time_out_instead_of_hanging():
    connection = get_connection('django.core.mail.backends.smtp.EmailBackend')
    assert connection.timeout == settings.EMAIL_TIMEOUT
    assert connection.timeout is not None and connection.timeout > 0


def test_production_accepts_explicit_session_and_mail_limits():
    result = _import_production_settings(
        EMAIL_TIMEOUT='5', AUTH_SESSION_MAX_AGE_DAYS='14', OAUTH_LINK_REAUTH_SECONDS='300'
    )
    assert result.returncode == 0, result.stderr


def test_operators_can_tune_shop_limits_from_the_environment():
    overrides = {name: str(DOCUMENTED_DEFAULTS[name] + 7) for name in OPERATOR_LIMITS}
    environment = {**os.environ, **overrides, 'SECRET_KEY': 'base-settings-test-key'}
    script = (
        'import json, config.settings.base as s; '
        f'print(json.dumps({{name: getattr(s, name) for name in {OPERATOR_LIMITS!r}}}))'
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
    assert json.loads(result.stdout) == {name: int(value) for name, value in overrides.items()}


@pytest.mark.parametrize('setting_name', OPERATOR_LIMITS)
@pytest.mark.parametrize('value', ['0', '-1'])
def test_production_rejects_non_positive_limits(setting_name, value):
    result = _import_production_settings(**{setting_name: value})
    assert result.returncode != 0
    assert f'{setting_name} must be greater than zero' in result.stderr
