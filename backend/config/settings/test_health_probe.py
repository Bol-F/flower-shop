"""Readiness must be observable by plain-HTTP platform probes."""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from django.test import Client
from django.urls import reverse

from .test_production_oauth import VALID_PRODUCTION_ENV

BACKEND_ROOT = Path(__file__).resolve().parents[2]

# Closed local ports: the probe must report the outage, not redirect.
UNREACHABLE_DEPENDENCIES = {
    'DATABASE_URL': 'postgres://probe:probe@127.0.0.1:1/probe?connect_timeout=2',
    'REDIS_URL': 'redis://127.0.0.1:1/0',
}

DEMO_ENV = {
    'DJANGO_SETTINGS_MODULE': 'config.settings.demo',
    'SECRET_KEY': 'demo-settings-test-key',
    'FLOWER_DEMO_MODE': 'acknowledged-test-payments',
    'ALLOWED_HOSTS': 'api.example.com',
    'FRONTEND_URL': 'https://shop.example.com',
    'CORS_ALLOWED_ORIGINS': 'https://shop.example.com',
    'PAYMENT_FRONTEND_RETURN_URL': 'https://shop.example.com/payment/return',
    'OAUTH_FRONTEND_CALLBACK_URL': 'https://shop.example.com/auth/callback',
    'DEMO_OAUTH_ENABLED': 'false',
    'RENDER_EXTERNAL_HOSTNAME': '',
}

PROBE = """
import django
django.setup()
from django.test import Client
client = Client()
for path in ('/health/ready/', '/api/products/'):
    response = client.get(path, HTTP_HOST='api.example.com')
    print(path, response.status_code, response.get('Location', ''))
"""


def _probe(settings_env):
    environment = os.environ.copy()
    environment.update(settings_env)
    environment.update(UNREACHABLE_DEPENDENCIES)
    result = subprocess.run(
        [sys.executable, '-c', PROBE],
        cwd=BACKEND_ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return dict(line.split(' ', 1) for line in result.stdout.splitlines())


@pytest.mark.parametrize(
    'settings_env', [VALID_PRODUCTION_ENV, DEMO_ENV], ids=['production', 'demo']
)
def test_plain_http_readiness_probe_sees_the_dependency_outage(settings_env):
    results = _probe(settings_env)

    # The probe reaches the view and gets the documented 503 ...
    assert results['/health/ready/'].split()[0] == '503'
    # ... while every other plain-HTTP request is still redirected to HTTPS.
    assert results['/api/products/'] == '301 https://api.example.com/api/products/'


@pytest.mark.django_db
def test_proxy_diagnostics_are_off_by_default(caplog):
    with caplog.at_level('INFO', logger='config.health'):
        response = Client().get(
            reverse('readiness'), REMOTE_ADDR='10.201.7.3', HTTP_X_FORWARDED_FOR='203.0.113.9'
        )

    assert response.status_code == 200
    assert 'Proxy diagnostics' not in caplog.text


@pytest.mark.django_db
def test_proxy_diagnostics_log_the_forwarding_chain_when_enabled(caplog, settings):
    settings.PROXY_DIAGNOSTICS_LOGGING = True
    with caplog.at_level('INFO', logger='config.health'):
        response = Client().get(
            reverse('readiness'),
            REMOTE_ADDR='10.201.7.3',
            HTTP_X_FORWARDED_FOR='203.0.113.250, 198.51.100.10\nforged log line',
        )

    assert response.status_code == 200
    assert "REMOTE_ADDR='10.201.7.3'" in caplog.text
    # repr() keeps a hostile header on one log line.
    assert "X-Forwarded-For='203.0.113.250, 198.51.100.10\\nforged log line'" in caplog.text
