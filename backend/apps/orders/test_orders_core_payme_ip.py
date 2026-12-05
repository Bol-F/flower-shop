"""Payme allowlist behind the documented reverse proxy, with the production DEBUG=False branch.

An unknown JSON-RPC method answers -32601 once authentication (Basic credentials
and the source address) has passed, and -32504 when it has not, so these tests
need no payment data.
"""

import base64

import pytest
from django.conf import settings
from django.test import override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from .test_payments import PAYME_SETTINGS

PAYCOM_IPS = [f'185.234.113.{host}' for host in range(1, 16)]
AUTH_FAILED = -32504
REACHED_HANDLER = -32601


def _production(proxies, allowed_ips=None):
    return override_settings(
        **PAYME_SETTINGS,
        DEBUG=False,
        PAYME_ALLOWED_IPS=PAYCOM_IPS if allowed_ips is None else allowed_ips,
        REST_FRAMEWORK={**settings.REST_FRAMEWORK, 'NUM_PROXIES': proxies},
    )


def _call(remote_addr, forwarded_for=None):
    extra = {
        'HTTP_AUTHORIZATION': 'Basic ' + base64.b64encode(b'Paycom:payme-secret').decode(),
        'REMOTE_ADDR': remote_addr,
    }
    if forwarded_for is not None:
        extra['HTTP_X_FORWARDED_FOR'] = forwarded_for
    response = APIClient().post(
        reverse('payme-webhook'),
        {'id': 7, 'method': 'NoSuchMethod', 'params': {}},
        format='json',
        **extra,
    )
    assert response.status_code == 200
    return response.data['error']['code']


@pytest.mark.parametrize(
    'forwarded_for',
    [
        '185.234.113.1',
        # Anything the caller sent arrives left of the entry the proxy appended.
        '6.6.6.6, 185.234.113.7',
        ' 203.0.113.9 ,185.234.113.15 ',
    ],
)
def test_paycom_callback_through_one_proxy_is_accepted(forwarded_for):
    with _production(proxies=1):
        assert _call('10.201.4.7', forwarded_for) == REACHED_HANDLER


def test_spoofed_left_most_forwarded_entry_is_rejected():
    with _production(proxies=1):
        # The proxy appended the real client (203.0.113.9); the Paycom address
        # is caller-supplied and must not be trusted.
        assert _call('10.201.4.7', '185.234.113.1, 203.0.113.9') == AUTH_FAILED


def test_proxy_address_itself_is_not_a_paycom_source():
    with _production(proxies=1):
        assert _call('10.201.4.7', '10.201.4.1') == AUTH_FAILED


def test_missing_forwarded_header_behind_a_proxy_is_rejected():
    # REMOTE_ADDR is the proxy hop, so it is never compared with the allowlist,
    # even when it happens to be a listed address.
    with _production(proxies=1):
        assert _call('185.234.113.1') == AUTH_FAILED


def test_chain_shorter_than_trusted_hops_fails_closed():
    # DRF's throttle identity would clamp to the left-most entry here, which
    # the caller controls. The allowlist rejects instead.
    with _production(proxies=2):
        assert _call('10.0.0.5', '185.234.113.1') == AUTH_FAILED
        assert _call('10.0.0.5', '185.234.113.1, 172.16.0.2') == REACHED_HANDLER
        assert _call('10.0.0.5', '185.234.113.1, 203.0.113.9, 172.16.0.2') == AUTH_FAILED


def test_direct_exposure_without_proxies_uses_the_socket_peer():
    with _production(proxies=0):
        assert _call('185.234.113.1') == REACHED_HANDLER
        assert _call('10.201.4.7', '185.234.113.1') == AUTH_FAILED


def test_allowlist_accepts_networks_and_normalizes_addresses():
    with _production(proxies=1, allowed_ips=['185.234.113.0/28', 'not-an-ip']):
        assert _call('10.201.4.7', '185.234.113.14') == REACHED_HANDLER
        assert _call('10.201.4.7', '::ffff:185.234.113.2') == REACHED_HANDLER
        assert _call('10.201.4.7', '185.234.113.16') == AUTH_FAILED
        assert _call('10.201.4.7', 'garbage') == AUTH_FAILED


def test_wrong_credentials_are_rejected_from_a_paycom_address():
    with _production(proxies=1):
        response = APIClient().post(
            reverse('payme-webhook'),
            {'id': 7, 'method': 'NoSuchMethod', 'params': {}},
            format='json',
            HTTP_AUTHORIZATION='Basic ' + base64.b64encode(b'Paycom:wrong').decode(),
            REMOTE_ADDR='10.201.4.7',
            HTTP_X_FORWARDED_FOR='185.234.113.1',
        )
    assert response.data['error']['code'] == AUTH_FAILED


def test_empty_allowlist_leaves_basic_auth_as_the_only_check():
    with _production(proxies=1, allowed_ips=[]):
        assert _call('10.201.4.7', '203.0.113.9') == REACHED_HANDLER
