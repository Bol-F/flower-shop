"""Attempt limiting for the Django admin sign-in form.

The API login has a DRF throttle; the admin login is a plain Django view, so it
counts attempts in the shared cache instead. Every POST that submits a username
and password uses one attempt from two fixed windows: one for the client
address (resolved with the trusted-proxy rules in ``client_ip``) and one for
the submitted account. Once either window is spent, the form is rejected
before any password is checked, until that window expires.

The counters need the shared cache (Redis in production) to hold across
processes. While that cache is unreachable, attempts are counted in a
per-process memory cache instead, so the admin stays usable during an outage
and each process still enforces the limit.
"""

import hashlib
import logging

from django.conf import settings
from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.cache import cache
from django.core.cache.backends.locmem import LocMemCache
from django.core.exceptions import ValidationError
from django.utils.translation import gettext_lazy as _

from .client_ip import get_client_ip

logger = logging.getLogger(__name__)

CACHE_KEY_PREFIX = 'admin-login-attempts'

# Used only while the shared cache fails. Recently used counters are culled
# last, so a client spraying account names keeps its own counter.
_fallback_cache = LocMemCache('admin-login-attempts-fallback', {'OPTIONS': {'MAX_ENTRIES': 10_000}})


def attempt_limit() -> int:
    return int(getattr(settings, 'ADMIN_LOGIN_ATTEMPT_LIMIT', 10))


def attempt_window_seconds() -> int:
    return int(getattr(settings, 'ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS', 15 * 60))


def _cache_key(scope: str, value: str) -> str:
    # Hash so raw addresses and emails never become cache keys.
    digest = hashlib.sha256(value.encode('utf-8')).hexdigest()
    return f'{CACHE_KEY_PREFIX}:{scope}:{digest}'


def _count_attempt(key: str, window: int, store=None) -> int:
    store = cache if store is None else store
    if store.add(key, 1, timeout=window):
        return 1
    try:
        attempts = store.incr(key)
    except ValueError:
        # The window expired between add() and incr(); start a new one.
        store.add(key, 1, timeout=window)
        return 1
    if attempts == 1:
        # Redis re-creates a key that expired after its existence check
        # without any expiry; give that new window its timeout.
        store.touch(key, window)
    return attempts


def _count_attempts(keys, window: int) -> list[int]:
    counts = []
    store = cache
    for key in keys:
        if store is cache:
            try:
                counts.append(_count_attempt(key, window))
                continue
            except Exception as exc:
                # Redis raises its own ConnectionError/TimeoutError. A cache
                # outage must not turn the admin login into a 500; skip the
                # shared cache for the rest of this request to avoid a second
                # connection timeout.
                logger.warning(
                    'Admin sign-in limit cache unavailable (%s); counting in this process.',
                    type(exc).__name__,
                )
                store = _fallback_cache
        counts.append(_count_attempt(key, window, store))
    return counts


def register_admin_login_attempt(request, username: str) -> bool:
    """Count one sign-in attempt and return whether it is still within the limits."""
    limit = attempt_limit()
    window = attempt_window_seconds()
    buckets = {}
    client_ip = get_client_ip(request) if request is not None else None
    if client_ip:
        buckets['client'] = _cache_key('ip', client_ip)
    account = (username or '').strip().lower()
    if account:
        buckets['account'] = _cache_key('account', account)
    counts = _count_attempts(buckets.values(), window)
    exceeded = [scope for scope, count in zip(buckets, counts, strict=True) if count > limit]
    if exceeded:
        logger.warning('Admin sign-in attempt refused: %s limit reached.', ' and '.join(exceeded))
    return not exceeded


class ThrottledAdminAuthenticationForm(AdminAuthenticationForm):
    error_messages = {
        **AdminAuthenticationForm.error_messages,
        'too_many_attempts': _(
            'Too many sign-in attempts. Wait up to %(minutes)d minutes, then try again.'
        ),
    }

    def clean(self):
        username = self.cleaned_data.get('username')
        password = self.cleaned_data.get('password')
        if username is not None and password:
            if not register_admin_login_attempt(self.request, username):
                raise ValidationError(
                    self.error_messages['too_many_attempts'],
                    code='too_many_attempts',
                    params={'minutes': max(attempt_window_seconds() // 60, 1)},
                )
        return super().clean()
