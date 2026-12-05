"""Reverse-proxy topology: startup guard, shipped blueprint and throttle identity."""

import re
from pathlib import Path
from unittest.mock import patch

import pytest
from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from .ingress import PAAS_PROXY_MARKERS, detected_paas_markers, validate_payme_ingress
from .test_production_oauth import _import_production_settings

REPO_ROOT = Path(__file__).resolve().parents[3]
PAYCOM_IPS = ['185.234.113.1', '185.234.113.2']
DEMO_SETTINGS_GROUP = 'flower-shop-demo-settings'


def _validate(**overrides):
    arguments = {
        'payment_provider': 'payme',
        'payme_allowed_ips': PAYCOM_IPS,
        'proxy_count': 0,
        'allow_direct_ingress': False,
        'environ': {'RENDER': 'true'},
    }
    arguments.update(overrides)
    validate_payme_ingress(**arguments)


# --- startup guard -----------------------------------------------------------


@pytest.mark.parametrize('marker', PAAS_PROXY_MARKERS)
def test_payme_allowlist_behind_a_paas_proxy_requires_a_proxy_count(marker):
    with pytest.raises(ImproperlyConfigured, match='API_THROTTLE_PROXY_COUNT is 0') as error:
        _validate(environ={marker: 'shop-api'})
    assert marker in str(error.value)


@pytest.mark.parametrize(
    'overrides',
    [
        {'proxy_count': 1},
        {'proxy_count': 2},
        {'payme_allowed_ips': []},
        {'payme_allowed_ips': ['', ' ']},
        {'payment_provider': 'click'},
        {'environ': {}},
        {'environ': {'RENDER': '', 'FLY_APP_NAME': '  '}},
        {'allow_direct_ingress': True},
    ],
)
def test_payme_ingress_configurations_that_can_work_are_accepted(overrides):
    _validate(**overrides)


def test_direct_ingress_override_rejects_a_forwarded_chain():
    # Nothing trusted appends X-Forwarded-For without a proxy; counting a hop
    # would let a caller choose the address the allowlist sees.
    with pytest.raises(ImproperlyConfigured, match='requires API_THROTTLE_PROXY_COUNT=0'):
        _validate(allow_direct_ingress=True, proxy_count=1, environ={})


def test_detected_markers_ignore_blank_values():
    environ = {'RENDER': 'true', 'RENDER_EXTERNAL_HOSTNAME': '', 'FLY_APP_NAME': 'shop'}
    assert detected_paas_markers(environ) == ['RENDER', 'FLY_APP_NAME']


def test_production_refuses_payme_allowlist_behind_render_without_proxy_count():
    result = _import_production_settings(
        RENDER='true',
        RENDER_EXTERNAL_HOSTNAME='api.example.com',
        API_THROTTLE_PROXY_COUNT='0',
    )
    assert result.returncode != 0
    assert 'ImproperlyConfigured' in result.stderr
    assert 'API_THROTTLE_PROXY_COUNT is 0' in result.stderr


@pytest.mark.parametrize(
    'overrides',
    [
        {'API_THROTTLE_PROXY_COUNT': '1'},
        {'ALLOW_DIRECT_PAYME_INGRESS': 'true'},
        {'PAYME_ALLOWED_IPS': ''},
        {
            'PAYMENT_PROVIDER': 'click',
            'CLICK_SERVICE_ID': 'service',
            'CLICK_MERCHANT_ID': 'merchant',
            'CLICK_SECRET_KEY': 'click-secret',
        },
    ],
)
def test_production_on_render_starts_with_a_coherent_payme_ingress(overrides):
    result = _import_production_settings(
        RENDER='true', RENDER_EXTERNAL_HOSTNAME='api.example.com', **overrides
    )
    assert result.returncode == 0, result.stderr


def test_production_without_a_paas_marker_keeps_the_direct_default():
    # Mirrors the CI `check --deploy` environment: payme, default allowlist and
    # no API_THROTTLE_PROXY_COUNT outside any platform proxy.
    result = _import_production_settings(API_THROTTLE_PROXY_COUNT='0')
    assert result.returncode == 0, result.stderr


def test_production_rejects_direct_ingress_override_with_a_proxy_count():
    result = _import_production_settings(
        ALLOW_DIRECT_PAYME_INGRESS='true', API_THROTTLE_PROXY_COUNT='1'
    )
    assert result.returncode != 0
    assert 'ALLOW_DIRECT_PAYME_INGRESS=true requires' in result.stderr


# --- shipped deployment files -------------------------------------------------


def _without_comments(text):
    return '\n'.join(line for line in text.splitlines() if not line.lstrip().startswith('#'))


def _blueprint():
    return _without_comments((REPO_ROOT / 'render.yaml').read_text(encoding='utf-8'))


def _blueprint_services():
    services = _blueprint().split('\nservices:\n', 1)[1]
    return [block for block in re.split(r'\n(?=  - type: )', services) if block.strip()]


def _field(block, name):
    indent = '  - ' if name == 'type' else ' ' * 4
    match = re.search(rf'^{indent}{name}: (.+)$', block, re.MULTILINE)
    assert match, f'{name} missing from render.yaml service'
    return match.group(1).strip().strip('"\'')


def _blueprint_proxy_count():
    group = _blueprint().split('\nservices:\n', 1)[0]
    match = re.search(r'- key: API_THROTTLE_PROXY_COUNT\n\s+value: "?(\d+)"?', group, re.MULTILINE)
    assert match, 'render.yaml must set API_THROTTLE_PROXY_COUNT in the shared settings group'
    return int(match.group(1))


def test_blueprint_trusts_the_render_proxy_hop_for_every_service():
    assert f'- name: {DEMO_SETTINGS_GROUP}' in _blueprint()
    assert _blueprint_proxy_count() >= 1
    services = _blueprint_services()
    assert {_field(block, 'type') for block in services} == {'web', 'cron'}
    for block in services:
        assert f'- fromGroup: {DEMO_SETTINGS_GROUP}' in block, _field(block, 'name')


def test_blueprint_schedules_reservation_release_with_the_web_service_settings():
    services = {_field(block, 'type'): block for block in _blueprint_services()}
    web, cron = services['web'], services['cron']

    assert _field(cron, 'schedule') == '*/5 * * * *'
    assert _field(cron, 'startCommand') == 'python manage.py release_expired_reservations'
    for name in ('runtime', 'rootDir', 'region', 'branch'):
        assert _field(cron, name) == _field(web, name)
    web_name = _field(web, 'name')
    for key in ('SECRET_KEY', 'DATABASE_URL'):
        assert re.search(
            rf'- key: {key}\n\s+fromService:\n\s+type: web\n\s+name: {web_name}\n'
            rf'\s+envVarKey: {key}',
            cron,
        ), key


def test_no_shipped_start_command_trusts_forwarded_address_headers():
    dockerfile = _without_comments(
        (REPO_ROOT / 'backend' / 'Dockerfile').read_text(encoding='utf-8')
    )
    assert 'daphne' in dockerfile
    assert '--proxy-headers' not in dockerfile
    for block in _blueprint_services():
        assert '--proxy-headers' not in _field(block, 'startCommand')


@pytest.mark.django_db
def test_blueprint_proxy_count_gives_each_forwarded_client_its_own_login_bucket():
    rates = {**ScopedRateThrottle.THROTTLE_RATES, 'auth_login': '2/minute'}
    client = APIClient()

    def login(email, forwarded_for):
        return client.post(
            reverse('login'),
            {'email': email, 'password': 'not-the-password'},
            format='json',
            REMOTE_ADDR='10.201.7.3',
            HTTP_X_FORWARDED_FOR=forwarded_for,
        ).status_code

    def attack_then_visit(proxy_count):
        cache.clear()
        rest_framework = {**settings.REST_FRAMEWORK, 'NUM_PROXIES': proxy_count}
        with (
            patch.object(ScopedRateThrottle, 'THROTTLE_RATES', rates),
            override_settings(REST_FRAMEWORK=rest_framework),
        ):
            attacker = [login('victim@example.test', '203.0.113.66') for _ in range(3)]
            visitor = login('visitor@example.test', '198.51.100.10')
        cache.clear()
        return attacker, visitor

    attacker, visitor = attack_then_visit(_blueprint_proxy_count())
    assert attacker[-1] == 429
    assert visitor == 401

    # Control: the zero-hop default keys everyone on the proxy address.
    _, shared_visitor = attack_then_visit(0)
    assert shared_visitor == 429
