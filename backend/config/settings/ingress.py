"""Startup validation of the reverse-proxy topology in front of the API.

DRF throttles and the Payme IP allowlist resolve the client from the socket
peer (``REMOTE_ADDR``) and ``REST_FRAMEWORK['NUM_PROXIES']``, which is set by
``API_THROTTLE_PROXY_COUNT``. On a PaaS every request arrives through the
platform's HTTP proxy, so a proxy count of 0 makes the proxy itself look like
the client.
"""

import os
from collections.abc import Iterable, Mapping

from django.core.exceptions import ImproperlyConfigured

# Variables the platforms set on every service they run behind their proxy.
PAAS_PROXY_MARKERS = (
    'RENDER',
    'RENDER_EXTERNAL_HOSTNAME',
    'RAILWAY_ENVIRONMENT',
    'RAILWAY_ENVIRONMENT_NAME',
    'FLY_APP_NAME',
)


def detected_paas_markers(environ: Mapping[str, str] | None = None) -> list[str]:
    source = os.environ if environ is None else environ
    return [name for name in PAAS_PROXY_MARKERS if str(source.get(name, '')).strip()]


def validate_payme_ingress(
    *,
    payment_provider: str,
    payme_allowed_ips: Iterable[str],
    proxy_count: int,
    allow_direct_ingress: bool,
    environ: Mapping[str, str] | None = None,
) -> None:
    """Refuse a Payme allowlist that can only ever see the platform proxy.

    ``allow_direct_ingress`` is the operator's statement that Paycom connects to
    this process without any proxy. In that topology nothing trustworthy
    appends to X-Forwarded-For, so it is only coherent with a proxy count of 0.
    """
    if payment_provider != 'payme':
        return
    if not any(str(address).strip() for address in payme_allowed_ips):
        return

    if allow_direct_ingress:
        if proxy_count > 0:
            raise ImproperlyConfigured(
                'ALLOW_DIRECT_PAYME_INGRESS=true requires API_THROTTLE_PROXY_COUNT=0: '
                'with no proxy in front of the API, any X-Forwarded-For entry is '
                'client-controlled and would let callers spoof a Paycom address.'
            )
        return

    if proxy_count > 0:
        return
    markers = detected_paas_markers(environ)
    if markers:
        raise ImproperlyConfigured(
            f'PAYME_ALLOWED_IPS is enabled behind a platform proxy ({", ".join(markers)} '
            'is set) but API_THROTTLE_PROXY_COUNT is 0, so every Payme callback would be '
            'checked against the proxy address and rejected. Set API_THROTTLE_PROXY_COUNT '
            'to the number of proxies that append to X-Forwarded-For (docs/DEPLOYMENT.md, '
            '"Trusted proxy count"). Set ALLOW_DIRECT_PAYME_INGRESS=true only if Paycom '
            'connects to this process directly.'
        )
