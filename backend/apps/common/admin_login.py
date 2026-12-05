"""Attempt limiting for the Django admin sign-in form.

The admin login is a plain Django view, so it counts attempts with the shared
sign-in counters in ``login_limit``. Every POST that submits a username and
password uses one attempt from two fixed windows: one for the client address
and one for the submitted account. Once either window is spent, the form is
rejected before any password is checked, until that window expires.

The counters need the shared cache (Redis in production) to hold across
processes. While that cache is unreachable, attempts are counted in a
per-process memory cache instead, so the admin stays usable during an outage
and each process still enforces the limit.
"""

from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.utils.translation import gettext_lazy as _

from .login_limit import AttemptLimiter, count_attempt, fallback_cache

CACHE_KEY_PREFIX = 'admin-login-attempts'

# Used only while the shared cache fails.
_fallback_cache = fallback_cache('admin-login-attempts-fallback')

_limiter = AttemptLimiter(
    key_prefix=CACHE_KEY_PREFIX,
    limit_setting='ADMIN_LOGIN_ATTEMPT_LIMIT',
    window_setting='ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS',
    label='Admin sign-in',
    # Looked up on each call, so the shared cache can be swapped at runtime.
    primary=lambda: cache,
    fallback=_fallback_cache,
)


def attempt_limit() -> int:
    return _limiter.limit()


def attempt_window_seconds() -> int:
    return _limiter.window()


def _cache_key(scope: str, value: str) -> str:
    return _limiter.key(scope, value)


def _count_attempt(key: str, window: int, store=None) -> int:
    return count_attempt(key, window, cache if store is None else store)


def _count_attempts(keys, window: int) -> list[int]:
    return [attempts for attempts, _ in _limiter.count(keys, window)]


def register_admin_login_attempt(request, username: str) -> bool:
    """Count one sign-in attempt and return whether it is still within the limits."""
    limit = attempt_limit()
    buckets = _limiter.buckets(request, username)
    counts = _count_attempts(buckets.values(), attempt_window_seconds())
    exceeded = [scope for scope, count in zip(buckets, counts, strict=True) if count > limit]
    if exceeded:
        _limiter.refused(exceeded)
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
