"""Resolve the client address with the same trusted-proxy model as DRF throttles.

``API_THROTTLE_PROXY_COUNT`` (``REST_FRAMEWORK['NUM_PROXIES']``) is the number of
reverse proxies that append to ``X-Forwarded-For`` in front of the application.
The client address is the entry that many positions from the right. Entries to
its left are supplied by the caller and must never be trusted, so this helper
never reads the left-most value unless it is also the trusted position.
"""

from django.conf import settings


def trusted_proxy_count() -> int:
    count = settings.REST_FRAMEWORK.get('NUM_PROXIES') or 0
    return max(int(count), 0)


def get_client_ip(request) -> str | None:
    """Return the address of the client as seen by the outermost trusted proxy."""
    remote_addr = request.META.get('REMOTE_ADDR') or None
    proxies = trusted_proxy_count()
    if proxies == 0:
        return remote_addr
    forwarded = request.META.get('HTTP_X_FORWARDED_FOR', '')
    addresses = [part.strip() for part in forwarded.split(',') if part.strip()]
    if not addresses:
        return remote_addr
    # Mirrors rest_framework.throttling.BaseThrottle.get_ident.
    return addresses[-min(proxies, len(addresses))]
