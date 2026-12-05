from django.test import RequestFactory, override_settings
from django.conf import settings

from .client_ip import get_client_ip


def _rest(proxies):
    return {**settings.REST_FRAMEWORK, 'NUM_PROXIES': proxies}


def test_without_trusted_proxies_uses_the_socket_peer():
    request = RequestFactory().get(
        '/', REMOTE_ADDR='10.0.0.5', HTTP_X_FORWARDED_FOR='185.234.113.1'
    )
    with override_settings(REST_FRAMEWORK=_rest(0)):
        assert get_client_ip(request) == '10.0.0.5'


def test_one_trusted_proxy_reads_the_entry_it_appended():
    request = RequestFactory().get(
        '/', REMOTE_ADDR='10.0.0.5', HTTP_X_FORWARDED_FOR='185.234.113.1'
    )
    with override_settings(REST_FRAMEWORK=_rest(1)):
        assert get_client_ip(request) == '185.234.113.1'


def test_spoofed_left_most_entry_is_ignored():
    request = RequestFactory().get(
        '/',
        REMOTE_ADDR='10.0.0.5',
        HTTP_X_FORWARDED_FOR='185.234.113.1, 203.0.113.9',
    )
    with override_settings(REST_FRAMEWORK=_rest(1)):
        assert get_client_ip(request) == '203.0.113.9'


def test_two_trusted_proxies_skip_the_inner_hop():
    request = RequestFactory().get(
        '/',
        REMOTE_ADDR='10.0.0.5',
        HTTP_X_FORWARDED_FOR='198.51.100.7, 185.234.113.1, 172.16.0.2',
    )
    with override_settings(REST_FRAMEWORK=_rest(2)):
        assert get_client_ip(request) == '185.234.113.1'


def test_missing_header_falls_back_to_the_socket_peer():
    request = RequestFactory().get('/', REMOTE_ADDR='10.0.0.5')
    with override_settings(REST_FRAMEWORK=_rest(1)):
        assert get_client_ip(request) == '10.0.0.5'
