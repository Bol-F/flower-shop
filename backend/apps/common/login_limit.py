"""Sign-in attempt counters shared by the Django admin and the API login.

Attempts are counted in the shared cache (Redis in production) in fixed
windows: the first counted attempt for one client address, or for one account,
opens a window of ``window`` seconds that ends when its cache entry expires.
The client address is resolved with the trusted-proxy rules in ``client_ip``;
keys hold SHA-256 digests, so raw addresses and emails never become cache keys.

Two policies use the counters:

* ``AttemptLimiter.count`` counts every attempt (the admin sign-in form).
* ``AttemptLimiter.reserve`` counts only failed attempts (the API login). It
  takes one attempt from each window before the password is checked, so
  concurrent requests cannot run more checks than the limit allows, and gives
  the attempt back when no password was checked or the password was right.
  A successful sign-in also clears the account's failures.

While the shared cache is unreachable, attempts are counted in a per-process
memory cache instead, so sign-in stays available during an outage and each
process still enforces the limit.
"""

from __future__ import annotations

import hashlib
import logging
import math
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

from django.conf import settings
from django.core.cache import cache
from django.core.cache.backends.locmem import LocMemCache

from .client_ip import get_client_ip

logger = logging.getLogger(__name__)

# Bounded per-process fallback. Recently used counters are culled last, so a
# client spraying account names keeps its own counter.
FALLBACK_MAX_ENTRIES = 10_000


def fallback_cache(name: str) -> LocMemCache:
    return LocMemCache(name, {'OPTIONS': {'MAX_ENTRIES': FALLBACK_MAX_ENTRIES}})


def count_attempt(key: str, window: int, store) -> int:
    """Add one attempt to the window stored at ``key`` and return its count."""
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


def _reset_key(key: str) -> str:
    return f'{key}:reset'


def _give_back(key: str, store) -> None:
    try:
        remaining = store.decr(key)
    except ValueError:
        return  # The window already expired.
    if remaining <= 0:
        # Nothing is left to count. Redis DECR also re-creates a key that
        # expired after its existence check, without expiry: never keep it.
        store.delete_many([key, _reset_key(key)])


def _clear(key: str, store) -> None:
    store.delete_many([key, _reset_key(key)])


@dataclass
class Reservation:
    """One attempt taken from every window that applies to a sign-in request."""

    limiter: AttemptLimiter
    entries: dict[str, tuple[str, Any]] = field(default_factory=dict)
    exceeded: tuple[str, ...] = ()
    retry_after: int = 0

    @property
    def allowed(self) -> bool:
        return not self.exceeded

    def release(self) -> None:
        """Give the attempt back: no password was checked."""
        entries, self.entries = self.entries, {}
        self.limiter._each_store(entries.values(), _give_back)

    def succeeded(self) -> None:
        """The password was right: clear the account's failures, refund the client."""
        account = self.entries.pop('account', None)
        if account is not None:
            self.limiter._each_store([account], _clear)
        self.release()

    def failed(self) -> None:
        """Keep the attempt: it was a wrong password."""
        self.entries = {}


class AttemptLimiter:
    def __init__(
        self,
        *,
        key_prefix: str,
        limit_setting: str,
        window_setting: str,
        label: str,
        primary: Callable[[], Any] | None = None,
        fallback=None,
        default_limit: int = 10,
        default_window: int = 15 * 60,
    ):
        self.key_prefix = key_prefix
        self.limit_setting = limit_setting
        self.window_setting = window_setting
        self.label = label
        # Resolved on every call so tests and outages see the current cache.
        self._primary = primary or (lambda: cache)
        self.fallback = fallback if fallback is not None else fallback_cache(f'{key_prefix}-fb')
        self.default_limit = default_limit
        self.default_window = default_window

    def limit(self) -> int:
        return int(getattr(settings, self.limit_setting, self.default_limit))

    def window(self) -> int:
        return int(getattr(settings, self.window_setting, self.default_window))

    def key(self, scope: str, value: str) -> str:
        digest = hashlib.sha256(value.encode('utf-8')).hexdigest()
        return f'{self.key_prefix}:{scope}:{digest}'

    def buckets(self, request, username) -> dict[str, str]:
        buckets = {}
        client_ip = get_client_ip(request) if request is not None else None
        if client_ip:
            buckets['client'] = self.key('ip', client_ip)
        account = username.strip().lower() if isinstance(username, str) else ''
        if account:
            buckets['account'] = self.key('account', account)
        return buckets

    def _unavailable(self, exc: Exception) -> None:
        # Redis raises its own ConnectionError/TimeoutError. Only the
        # exception type is logged, never connection details.
        logger.warning(
            '%s limit cache unavailable (%s); counting in this process.',
            self.label,
            type(exc).__name__,
        )

    def count(self, keys: Iterable[str], window: int) -> list[tuple[int, Any]]:
        """Count one attempt per key; return each count and the cache that holds it."""
        counted = []
        store = self._primary()
        for key in keys:
            if store is not self.fallback:
                try:
                    counted.append((count_attempt(key, window, store), store))
                    continue
                except Exception as exc:
                    # A cache outage must not turn sign-in into a 500; skip the
                    # shared cache for the rest of this request to avoid a
                    # second connection timeout.
                    self._unavailable(exc)
                    store = self.fallback
            counted.append((count_attempt(key, window, store), store))
        return counted

    def _each_store(self, entries, operation) -> None:
        for key, store in entries:
            try:
                operation(key, store)
            except Exception as exc:
                # Giving an attempt back is best effort: failing to do so only
                # makes the limit stricter until the window ends.
                self._unavailable(exc)

    def _retry_after(self, key: str, store, window: int) -> int:
        try:
            reset_at = store.get(_reset_key(key))
        except Exception as exc:
            self._unavailable(exc)
            reset_at = None
        if isinstance(reset_at, (int, float)) and not isinstance(reset_at, bool):
            return min(max(math.ceil(reset_at - time.time()), 1), window)
        return window

    def refused(self, exceeded: Iterable[str]) -> None:
        logger.warning('%s attempt refused: %s limit reached.', self.label, ' and '.join(exceeded))

    def reserve(self, request, username) -> Reservation:
        """Take one attempt before a password check, or refuse the request."""
        limit = self.limit()
        window = self.window()
        buckets = self.buckets(request, username)
        counted = self.count(buckets.values(), window)
        reservation = Reservation(self)
        for (scope, key), (attempts, store) in zip(buckets.items(), counted, strict=True):
            reservation.entries[scope] = (key, store)
            if attempts == 1:
                # A new window: remember when it ends for Retry-After.
                self._each_store(
                    [(key, store)],
                    lambda k, s: s.set(_reset_key(k), time.time() + window, timeout=window),
                )
            if attempts > limit:
                reservation.exceeded += (scope,)
        if reservation.exceeded:
            reservation.retry_after = max(
                self._retry_after(*reservation.entries[scope], window)
                for scope in reservation.exceeded
            )
            # A refused request checks no password, so it must not use an
            # attempt: otherwise one blocked client could keep every account
            # it names locked out.
            reservation.release()
            self.refused(reservation.exceeded)
        return reservation


api_login_limiter = AttemptLimiter(
    key_prefix='api-login-failures',
    limit_setting='LOGIN_ATTEMPT_LIMIT',
    window_setting='LOGIN_ATTEMPT_WINDOW_SECONDS',
    label='API sign-in',
)
