"""The shared sign-in counters behind the admin and API login limits."""

import time

import pytest
from django.test import RequestFactory, override_settings

from . import login_limit
from .login_limit import AttemptLimiter, fallback_cache

LIMIT = 2
WINDOW = 600


@pytest.fixture
def store():
    shared = fallback_cache('login-limit-test-shared')
    shared.clear()
    return shared


@pytest.fixture
def limiter(store):
    with override_settings(TEST_ATTEMPT_LIMIT=LIMIT, TEST_ATTEMPT_WINDOW=WINDOW):
        yield AttemptLimiter(
            key_prefix='test-attempts',
            limit_setting='TEST_ATTEMPT_LIMIT',
            window_setting='TEST_ATTEMPT_WINDOW',
            label='Test sign-in',
            primary=lambda: store,
            fallback=fallback_cache('login-limit-test-fallback'),
        )


def request_from(ip='198.51.100.1'):
    return RequestFactory().post('/login/', REMOTE_ADDR=ip)


def counts(limiter, store, username, ip='198.51.100.1'):
    return {
        scope: store.get(key, 0)
        for scope, key in limiter.buckets(request_from(ip), username).items()
    }


def test_limits_come_from_settings_with_defaults(limiter):
    assert (limiter.limit(), limiter.window()) == (LIMIT, WINDOW)
    unset = AttemptLimiter(
        key_prefix='unset', limit_setting='UNSET_LIMIT', window_setting='UNSET_WINDOW', label='x'
    )
    assert (unset.limit(), unset.window()) == (10, 900)


def test_buckets_hash_the_address_and_normalized_account(limiter):
    buckets = limiter.buckets(request_from('203.0.113.5'), '  Person@Example.TEST ')
    assert set(buckets) == {'client', 'account'}
    assert buckets['account'] == limiter.key('account', 'person@example.test')
    assert not any('203.0.113.5' in key or 'person' in key.lower() for key in buckets.values())
    assert set(limiter.buckets(None, '')) == set()


def test_failed_attempts_are_kept(limiter, store):
    reservation = limiter.reserve(request_from(), 'one@example.test')
    assert reservation.allowed
    reservation.failed()
    assert counts(limiter, store, 'one@example.test') == {'client': 1, 'account': 1}


def test_release_gives_the_attempt_back(limiter, store):
    limiter.reserve(request_from(), 'one@example.test').failed()
    limiter.reserve(request_from(), 'one@example.test').release()
    assert counts(limiter, store, 'one@example.test') == {'client': 1, 'account': 1}


def test_success_clears_the_account_and_refunds_the_client(limiter, store):
    limiter.reserve(request_from(), 'one@example.test').failed()
    limiter.reserve(request_from('203.0.113.9'), 'other@example.test').failed()

    success = limiter.reserve(request_from(), 'one@example.test')
    assert success.allowed
    success.succeeded()

    assert counts(limiter, store, 'one@example.test') == {'client': 1, 'account': 0}
    assert counts(limiter, store, 'other@example.test', '203.0.113.9') == {
        'client': 1,
        'account': 1,
    }


def test_refusal_reports_scopes_and_uses_no_attempt(limiter, store):
    for _ in range(LIMIT):
        limiter.reserve(request_from(), 'one@example.test').failed()

    refused = limiter.reserve(request_from(), 'fresh@example.test')

    assert not refused.allowed
    assert refused.exceeded == ('client',)
    assert 1 <= refused.retry_after <= WINDOW
    assert counts(limiter, store, 'fresh@example.test') == {'client': LIMIT, 'account': 0}
    # Settling a refused reservation is harmless.
    refused.failed()
    refused.succeeded()
    assert counts(limiter, store, 'fresh@example.test') == {'client': LIMIT, 'account': 0}


def test_retry_after_is_the_time_left_in_the_window(limiter, monkeypatch):
    start = time.time()
    monkeypatch.setattr(time, 'time', lambda: start)
    for _ in range(LIMIT):
        limiter.reserve(request_from(), 'one@example.test').failed()

    monkeypatch.setattr(time, 'time', lambda: start + 450)
    assert limiter.reserve(request_from(), 'one@example.test').retry_after == WINDOW - 450

    monkeypatch.setattr(time, 'time', lambda: start + WINDOW + 1)
    assert limiter.reserve(request_from(), 'one@example.test').allowed


def test_retry_after_falls_back_to_the_whole_window(limiter, store):
    for _ in range(LIMIT):
        limiter.reserve(request_from(), 'one@example.test').failed()
    store.delete_many(
        [f'{key}:reset' for key in limiter.buckets(request_from(), 'one@example.test').values()]
    )
    assert limiter.reserve(request_from(), 'one@example.test').retry_after == WINDOW


class RecreatingStore:
    """Redis DECR re-creates a key that expired after its existence check."""

    def __init__(self):
        self.deleted = []

    def decr(self, key):
        return -1

    def delete_many(self, keys):
        self.deleted.extend(keys)


def test_a_counter_recreated_by_a_refund_is_deleted(limiter):
    recreating = RecreatingStore()
    reservation = login_limit.Reservation(limiter, {'client': ('test-key', recreating)})
    reservation.release()
    assert recreating.deleted == ['test-key', 'test-key:reset']


class Unreachable:
    def __init__(self):
        self.calls = 0

    def _fail(self, *args, **kwargs):
        self.calls += 1
        raise ConnectionError('Error 10061 connecting to redis:6379.')

    add = incr = decr = touch = get = set = delete_many = _fail


def test_outage_falls_back_to_this_process_and_refunds_there(caplog):
    outage = Unreachable()
    fallback = fallback_cache('login-limit-test-outage')
    with override_settings(TEST_ATTEMPT_LIMIT=1, TEST_ATTEMPT_WINDOW=WINDOW):
        limiter = AttemptLimiter(
            key_prefix='outage',
            limit_setting='TEST_ATTEMPT_LIMIT',
            window_setting='TEST_ATTEMPT_WINDOW',
            label='Outage sign-in',
            primary=lambda: outage,
            fallback=fallback,
        )
        limiter.reserve(request_from(), 'one@example.test').succeeded()
        limiter.reserve(request_from(), 'one@example.test').failed()
        refused = limiter.reserve(request_from(), 'one@example.test')

    assert not refused.allowed
    # One failed call per request: the second bucket skips the dead cache.
    assert outage.calls == 3
    messages = [record.getMessage() for record in caplog.records]
    assert any('Outage sign-in limit cache unavailable' in message for message in messages)


def test_failed_refund_is_logged_not_raised(limiter, store, caplog):
    reservation = limiter.reserve(request_from(), 'one@example.test')
    reservation.entries = {'client': ('key', Unreachable())}
    reservation.release()
    assert any('limit cache unavailable' in record.getMessage() for record in caplog.records)
