"""Contract C-A: session ids, immediate revocation and refresh-token reuse."""

import hashlib
import re
import threading
import time
from datetime import timedelta

import pytest
from django.core.management import call_command
from django.db import connection, transaction
from django.test import RequestFactory, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from .authentication import SessionJWTAuthentication
from .models import AuthSession, OAuthLinkExchangeCode, OAuthLoginAttempt, SocialIdentity, User
from .test_auth_security import pending_login_code, redeem_login_code
from .test_sessions import (
    PASSWORD,
    _run_concurrently,
    bearer,
    link_identity,
    login,
    now_seconds,
    refresh,
)
from .tokens import (
    AUTH_TIME_CLAIM,
    SESSION_ID_CLAIM,
    SessionRefreshToken,
    issue_token_pair,
    new_session_id,
)

SID = re.compile(r'[0-9a-f]{32}')
NEW_PASSWORD = 'AnotherStrongPass456!'


@pytest.fixture
def user(db):
    return User.objects.create_user('revocation-user', 'revocation@example.test', PASSWORD)


@pytest.fixture
def oauth_only_user(db):
    account = User(username='revocation-oauth', email='revocation-oauth@example.test')
    account.set_unusable_password()
    account.save()
    return account


def sid_of(token: str) -> str:
    return RefreshToken(token, verify=False)[SESSION_ID_CLAIM]


def profile(access):
    return bearer(access).get(reverse('profile'))


def assert_session_revoked(response):
    assert response.status_code == 401
    assert response.json()['code'] == 'session_revoked'


def legacy_pair(account):
    """Tokens issued before session ids existed: no sid, no auth_time."""
    token = RefreshToken.for_user(account)
    assert SESSION_ID_CLAIM not in token.payload
    return {'access': str(token.access_token), 'refresh': str(token)}


def age_blacklisting(token: str, seconds: int) -> None:
    jti = RefreshToken(token, verify=False)['jti']
    BlacklistedToken.objects.filter(token__jti=jti).update(
        blacklisted_at=timezone.now() - timedelta(seconds=seconds)
    )


# --- C-A 1: every token carries the session id -------------------------------


@pytest.mark.django_db
def test_password_login_starts_a_session_shared_by_both_tokens(user):
    first = login(APIClient(), user)
    second = login(APIClient(), user)

    sid = sid_of(first['refresh'])
    assert SID.fullmatch(sid)
    assert AccessToken(first['access'])[SESSION_ID_CLAIM] == sid
    assert sid_of(second['refresh']) != sid
    assert set(AuthSession.objects.filter(user=user).values_list('sid', flat=True)) == {
        sid,
        sid_of(second['refresh']),
    }
    assert not AuthSession.objects.filter(revoked_at__isnull=False).exists()


@pytest.mark.django_db
def test_rotation_keeps_the_session_id(user):
    pair = login(APIClient(), user)
    rotated = refresh(pair['refresh'])
    assert rotated.status_code == 200
    again = refresh(rotated.data['refresh'])
    assert again.status_code == 200

    sid = sid_of(pair['refresh'])
    for tokens in (rotated.data, again.data):
        assert sid_of(tokens['refresh']) == sid
        assert AccessToken(tokens['access'])[SESSION_ID_CLAIM] == sid
    assert AuthSession.objects.filter(user=user).count() == 1


@pytest.mark.django_db
def test_oauth_exchange_starts_a_new_session(user):
    previous = login(APIClient(), user)
    pending_login_code(user, 'session-exchange-code')

    response = redeem_login_code('session-exchange-code')

    assert response.status_code == 200
    sid = sid_of(response.data['refresh'])
    assert SID.fullmatch(sid) and sid != sid_of(previous['refresh'])
    assert AccessToken(response.data['access'])[SESSION_ID_CLAIM] == sid
    assert AuthSession.active_for(sid).filter(user=user).exists()


@pytest.mark.django_db
def test_session_row_outlives_every_token_of_the_session(user):
    auth_time = now_seconds() - 3600
    pair = issue_token_pair(user, auth_time=auth_time)
    claims = RefreshToken(pair['refresh'])
    session = AuthSession.objects.get(sid=claims[SESSION_ID_CLAIM])
    cap_ends = auth_time + 30 * 86400
    expected = max(claims['exp'], cap_ends) + api_settings.ACCESS_TOKEN_LIFETIME.total_seconds()
    assert session.expires_at.timestamp() == expected


# --- C-A 2 and 3: logout ends that session's access token at once ------------


@pytest.mark.django_db
def test_logout_ends_the_access_token_of_that_session_only(user):
    signed_out = login(APIClient(), user)
    other_device = login(APIClient(), user)

    response = APIClient().post(
        reverse('logout'), {'refresh': signed_out['refresh']}, format='json'
    )

    assert response.status_code == 200
    assert_session_revoked(profile(signed_out['access']))
    assert_session_revoked(refresh(signed_out['refresh']))
    assert profile(other_device['access']).status_code == 200
    session = AuthSession.objects.get(sid=sid_of(signed_out['refresh']))
    assert session.revoked_at is not None
    assert session.revocation_reason == AuthSession.RevocationReason.LOGOUT


@pytest.mark.django_db
def test_revoked_access_token_is_refused_on_public_endpoints_too(user):
    pair = login(APIClient(), user)
    APIClient().post(reverse('logout'), {'refresh': pair['refresh']}, format='json')
    # A revoked bearer token is an authentication failure everywhere, like an
    # expired one, so the client learns that its session ended.
    assert_session_revoked(bearer(pair['access']).get('/api/products/'))


def logout(token):
    return APIClient().post(reverse('logout'), {'refresh': token}, format='json')


@pytest.mark.django_db
def test_logout_with_a_token_rotated_moments_earlier_still_ends_the_session(user):
    # A refresh in flight in another tab rotated the token the sign-out sends.
    pair = login(APIClient(), user)
    rotated = refresh(pair['refresh'])
    assert rotated.status_code == 200

    response = logout(pair['refresh'])

    assert response.status_code == 200
    for tokens in (pair, rotated.data):
        assert_session_revoked(profile(tokens['access']))
    assert_session_revoked(refresh(rotated.data['refresh']))
    session = AuthSession.objects.get(sid=sid_of(pair['refresh']))
    assert session.revocation_reason == AuthSession.RevocationReason.LOGOUT
    # Once the session has ended, the replaced token is just an invalid token.
    again = logout(pair['refresh'])
    assert again.status_code == 401
    assert again.json()['code'] == 'token_not_valid'


@pytest.mark.django_db
def test_logout_with_a_rotated_token_without_a_session_id_is_refused(user):
    legacy = legacy_pair(user)
    assert refresh(legacy['refresh']).status_code == 200

    response = logout(legacy['refresh'])

    assert response.status_code == 401
    assert response.json()['code'] == 'token_not_valid'


# --- A revocation that commits while a request waits for the account lock ----------


def revoke_all_after_authentication(monkeypatch, method):
    """Commit "sign out everywhere" after authentication, before the view runs."""
    authenticate = SessionJWTAuthentication.authenticate

    def authenticate_then_revoke(self, request):
        result = authenticate(self, request)
        if result is not None and request.method == method:
            with transaction.atomic():
                User.objects.select_for_update().get(pk=result[0].pk).revoke_sessions()
        return result

    monkeypatch.setattr(SessionJWTAuthentication, 'authenticate', authenticate_then_revoke)


def assert_no_live_session(account):
    assert not AuthSession.objects.filter(user=account, revoked_at__isnull=True).exists()


@pytest.mark.django_db
def test_unlink_racing_sign_out_everywhere_gets_no_fresh_session(oauth_only_user, monkeypatch):
    link_identity(oauth_only_user, 'google')
    link_identity(oauth_only_user, 'github')
    # Recently issued: its auth_time satisfies the unlink step-up.
    stolen = issue_token_pair(oauth_only_user)
    revoke_all_after_authentication(monkeypatch, 'DELETE')

    response = bearer(stolen['access']).delete(
        reverse('oauth-unlink', args=['github']), {}, format='json'
    )

    assert_session_revoked(response)
    assert 'access' not in response.json()
    assert_no_live_session(oauth_only_user)
    assert set(
        SocialIdentity.objects.filter(user=oauth_only_user).values_list('provider', flat=True)
    ) == {'google', 'github'}


@pytest.mark.django_db
def test_account_link_racing_sign_out_everywhere_links_nothing(user, monkeypatch):
    caller = login(APIClient(), user)
    OAuthLinkExchangeCode.objects.create(
        linking_user=user,
        provider='google',
        issuer='https://accounts.google.com',
        subject='late-link-subject',
        email='late-link@example.test',
        email_verified=True,
        token_digest=hashlib.sha256(b'late-link-code').hexdigest(),
        expires_at=timezone.now() + timedelta(minutes=5),
    )
    revoke_all_after_authentication(monkeypatch, 'POST')

    response = bearer(caller['access']).post(
        reverse('oauth-link-exchange'), {'code': 'late-link-code'}, format='json'
    )

    assert_session_revoked(response)
    assert not SocialIdentity.objects.filter(user=user).exists()
    assert OAuthLinkExchangeCode.objects.get().used_at is None


@pytest.mark.django_db
def test_password_change_racing_sign_out_everywhere_issues_nothing(user, monkeypatch):
    caller = login(APIClient(), user)
    revoke_all_after_authentication(monkeypatch, 'POST')

    response = bearer(caller['access']).post(
        reverse('profile-password'),
        {
            'old_password': PASSWORD,
            'new_password': NEW_PASSWORD,
            'new_password_confirm': NEW_PASSWORD,
        },
        format='json',
    )

    assert_session_revoked(response)
    assert 'access' not in response.json()
    user.refresh_from_db()
    assert user.check_password(PASSWORD)
    assert_no_live_session(user)


# --- C-A 4: revoke-all -----------------------------------------------------------


@pytest.mark.django_db
def test_sign_out_everywhere_then_sign_in_again_works_at_once(user):
    pair = login(APIClient(), user)
    assert bearer(pair['access']).post(reverse('logout-all')).status_code == 204
    # Same second as the revocation: a new session must not be caught by it.
    fresh = login(APIClient(), user)
    assert profile(fresh['access']).status_code == 200
    assert refresh(fresh['refresh']).status_code == 200
    assert_session_revoked(profile(pair['access']))


@pytest.mark.django_db
def test_password_change_starts_a_new_session_and_ends_every_other(user):
    caller = login(APIClient(), user)
    other_device = login(APIClient(), user)

    response = bearer(caller['access']).post(
        reverse('profile-password'),
        {
            'old_password': PASSWORD,
            'new_password': NEW_PASSWORD,
            'new_password_confirm': NEW_PASSWORD,
        },
        format='json',
    )

    assert response.status_code == 200
    new_sid = sid_of(response.data['refresh'])
    assert new_sid not in {sid_of(caller['refresh']), sid_of(other_device['refresh'])}
    for ended in (caller, other_device):
        assert_session_revoked(profile(ended['access']))
        assert_session_revoked(refresh(ended['refresh']))
    assert profile(response.data['access']).status_code == 200


@pytest.mark.django_db
def test_admin_password_reset_ends_sessions_immediately(user):
    pair = login(APIClient(), user)
    user.set_password(NEW_PASSWORD)
    user.save()
    assert_session_revoked(profile(pair['access']))


@pytest.mark.django_db
def test_unlink_ends_every_session_and_pending_account_link(user):
    link_identity(user, 'github')
    caller = login(APIClient(), user)
    other_device = issue_token_pair(user)
    expiry = timezone.now() + timedelta(minutes=5)
    link_code = OAuthLinkExchangeCode.objects.create(
        linking_user=user,
        provider='google',
        subject='pending-google-subject',
        token_digest='d' * 64,
        expires_at=expiry,
    )
    link_attempt = OAuthLoginAttempt.objects.create(
        linking_user=user,
        provider='google',
        state_digest='e' * 64,
        code_verifier='verifier',
        nonce='nonce',
        expires_at=expiry,
    )

    response = bearer(caller['access']).delete(
        reverse('oauth-unlink', args=['github']), {'password': PASSWORD}, format='json'
    )

    assert response.status_code == 200
    assert sid_of(response.data['refresh']) != sid_of(caller['refresh'])
    for ended in (caller, other_device):
        assert_session_revoked(profile(ended['access']))
    assert profile(response.data['access']).status_code == 200
    for pending in (link_code, link_attempt):
        pending.refresh_from_db()
        assert pending.expires_at <= timezone.now()


@pytest.mark.django_db
def test_an_instance_loaded_before_sign_out_everywhere_cannot_undo_it(user):
    legacy = legacy_pair(user)
    stale = User.objects.get(pk=user.pk)
    current = User.objects.get(pk=user.pk)
    current.revoke_sessions()

    stale.first_name = 'Full save of an old snapshot'
    stale.save()

    user.refresh_from_db()
    assert user.sessions_revoked_at == current.sessions_revoked_at
    assert_session_revoked(profile(legacy['access']))


# --- C-A 2: tokens issued before session ids ----------------------------------


@pytest.mark.django_db
def test_legacy_tokens_work_until_revoke_all_ends_them(user):
    legacy = legacy_pair(user)
    assert profile(legacy['access']).status_code == 200
    # Logout blacklists the legacy refresh token; without a sid its access
    # token can only be ended by revoke-all.
    assert (
        APIClient().post(reverse('logout'), {'refresh': legacy['refresh']}, format='json')
    ).status_code == 200
    assert profile(legacy['access']).status_code == 200

    other = legacy_pair(user)
    current = login(APIClient(), user)
    assert bearer(current['access']).post(reverse('logout-all')).status_code == 204

    assert_session_revoked(profile(legacy['access']))
    assert_session_revoked(profile(other['access']))
    assert_session_revoked(refresh(other['refresh']))


@pytest.mark.django_db
def test_rotating_a_legacy_token_starts_a_session(user):
    legacy = legacy_pair(user)

    rotated = refresh(legacy['refresh'])

    assert rotated.status_code == 200
    sid = sid_of(rotated.data['refresh'])
    assert SID.fullmatch(sid)
    assert AccessToken(rotated.data['access'])[SESSION_ID_CLAIM] == sid
    assert AUTH_TIME_CLAIM not in RefreshToken(rotated.data['refresh']).payload
    session = AuthSession.objects.get(sid=sid)
    assert session.user == user
    # From now on the session can be signed out like any other.
    APIClient().post(reverse('logout'), {'refresh': rotated.data['refresh']}, format='json')
    assert_session_revoked(profile(rotated.data['access']))


@pytest.mark.django_db
def test_replayed_legacy_refresh_token_is_simply_invalid(user):
    legacy = legacy_pair(user)
    assert refresh(legacy['refresh']).status_code == 200
    age_blacklisting(legacy['refresh'], 3600)

    replay = refresh(legacy['refresh'])

    assert replay.status_code == 401
    assert replay.json()['code'] == 'token_not_valid'


# --- C-A 5: refresh responses ---------------------------------------------------


@pytest.mark.django_db
def test_refresh_after_sign_out_everywhere_is_session_revoked(user):
    pair = login(APIClient(), user)
    rotated = refresh(pair['refresh']).data
    assert bearer(rotated['access']).post(reverse('logout-all')).status_code == 204
    assert_session_revoked(refresh(rotated['refresh']))
    assert_session_revoked(refresh(pair['refresh']))


@pytest.mark.django_db
def test_replay_within_the_grace_window_is_token_rotated_and_revokes_nothing(user):
    pair = login(APIClient(), user)
    rotated = refresh(pair['refresh'])
    assert rotated.status_code == 200

    replay = refresh(pair['refresh'])

    assert replay.status_code == 401
    assert replay.json()['code'] == 'token_rotated'
    assert replay['Cache-Control'] == 'no-store'
    assert profile(rotated.data['access']).status_code == 200
    assert refresh(rotated.data['refresh']).status_code == 200
    assert AuthSession.active_for(sid_of(pair['refresh'])).exists()


@pytest.mark.django_db
def test_replay_after_the_grace_window_ends_the_whole_session(user):
    pair = login(APIClient(), user)
    other_device = login(APIClient(), user)
    rotated = refresh(pair['refresh']).data
    age_blacklisting(pair['refresh'], 31)

    replay = refresh(pair['refresh'])

    assert replay.status_code == 401
    assert replay.json()['code'] == 'token_reused'
    session = AuthSession.objects.get(sid=sid_of(pair['refresh']))
    assert session.revoked_at is not None
    assert session.revocation_reason == AuthSession.RevocationReason.TOKEN_REUSE
    # The newest token of the session, whoever holds it, ends too.
    assert_session_revoked(refresh(rotated['refresh']))
    assert_session_revoked(profile(rotated['access']))
    assert profile(other_device['access']).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize(('grace', 'expected'), ((120, 'token_rotated'), (5, 'token_reused')))
def test_reuse_grace_window_follows_settings(user, grace, expected):
    pair = login(APIClient(), user)
    assert refresh(pair['refresh']).status_code == 200
    age_blacklisting(pair['refresh'], 60)
    with override_settings(REFRESH_TOKEN_REUSE_GRACE_SECONDS=grace):
        replay = refresh(pair['refresh'])
    assert replay.json()['code'] == expected


@pytest.mark.django_db
@pytest.mark.parametrize('change', ('deactivate', 'delete', 'password_written_directly'))
def test_refresh_of_an_unavailable_account_still_answers_with_a_code(user, change):
    """Every refresh 401 carries a code, so clients can tell why (C-A 5)."""
    pair = login(APIClient(), user)
    if change == 'deactivate':
        User.objects.filter(pk=user.pk).update(is_active=False)
    elif change == 'delete':
        user.delete()
    else:
        # A hash written without User.save(), which would also end the session.
        User.objects.filter(pk=user.pk).update(password='md5$other$hash')

    response = refresh(pair['refresh'])

    assert response.status_code == 401
    assert response.json() == {
        'detail': 'This sign-in session is no longer available.',
        'code': 'token_not_valid',
    }


@pytest.mark.django_db
def test_tokens_of_an_unknown_session_are_refused(user):
    pair = issue_token_pair(user)
    AuthSession.objects.filter(sid=sid_of(pair['refresh'])).delete()
    assert_session_revoked(profile(pair['access']))
    assert_session_revoked(refresh(pair['refresh']))


@pytest.mark.django_db
def test_a_malformed_session_id_is_refused_not_treated_as_legacy(user):
    token = SessionRefreshToken.for_user(user)
    token[SESSION_ID_CLAIM] = 'not-a-session-id'
    assert_session_revoked(profile(str(token.access_token)))
    assert_session_revoked(refresh(str(token)))


# --- Pruning ---------------------------------------------------------------------


def session_row(account, *, expired, revoked=False):
    now = timezone.now()
    return AuthSession.objects.create(
        sid=f'{AuthSession.objects.count():032x}',
        user=account,
        expires_at=now + (timedelta(seconds=-1) if expired else timedelta(days=1)),
        revoked_at=now if revoked else None,
    )


@pytest.mark.django_db
def test_purge_deletes_finished_sessions_and_keeps_live_ones(user, oauth_only_user):
    finished = [
        session_row(user, expired=True),
        session_row(oauth_only_user, expired=True, revoked=True),
    ]
    live = [session_row(user, expired=False), session_row(user, expired=False, revoked=True)]

    call_command('purge_expired_oauth', verbosity=0)

    assert not AuthSession.objects.filter(pk__in=[row.pk for row in finished]).exists()
    assert AuthSession.objects.filter(pk__in=[row.pk for row in live]).count() == 2


@pytest.mark.django_db
def test_signing_in_prunes_the_accounts_finished_sessions(user, oauth_only_user):
    own = session_row(user, expired=True)
    others = session_row(oauth_only_user, expired=True)
    kept = session_row(user, expired=False, revoked=True)

    login(APIClient(), user)

    assert not AuthSession.objects.filter(pk=own.pk).exists()
    assert AuthSession.objects.filter(pk__in=[others.pk, kept.pk]).count() == 2


# --- Performance: the session check rides on the user lookup ----------------------


def authenticate(access):
    request = RequestFactory().get('/', HTTP_AUTHORIZATION=f'Bearer {access}')
    with CaptureQueriesContext(connection) as queries:
        result = SessionJWTAuthentication().authenticate(request)
    return result, [query['sql'] for query in queries.captured_queries]


@pytest.mark.django_db
def test_session_check_is_part_of_the_single_user_query(user):
    pair = login(APIClient(), user)

    (authenticated, _), queries = authenticate(pair['access'])

    assert authenticated == user
    assert len(queries) == 1
    assert '"users_user"' in queries[0] and '"users_authsession"' in queries[0]

    (legacy_user, _), legacy_queries = authenticate(legacy_pair(user)['access'])
    assert legacy_user == user
    assert len(legacy_queries) == 1


@pytest.mark.django_db
def test_bearer_requests_cost_only_the_user_lookup(user):
    pair = login(APIClient(), user)
    forced = APIClient()
    forced.force_authenticate(user)
    with CaptureQueriesContext(connection) as baseline:
        assert forced.get(reverse('profile')).status_code == 200
    with CaptureQueriesContext(connection) as with_token:
        assert profile(pair['access']).status_code == 200
    assert len(with_token) == len(baseline) + 1


# --- Concurrency (PostgreSQL row locks) ------------------------------------------


@pytest.mark.django_db(transaction=True)
def test_concurrent_refreshes_rotate_once_and_keep_the_session():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-rotate', 'race-rotate@example.test', PASSWORD)
    pair = issue_token_pair(account)

    responses = _run_concurrently(
        lambda: refresh(pair['refresh']),
        lambda: refresh(pair['refresh']),
    )

    assert sorted(response.status_code for response in responses) == [200, 401]
    winner = next(response for response in responses if response.status_code == 200)
    loser = next(response for response in responses if response.status_code == 401)
    # The second request saw a token rotated moments ago, not a stolen one.
    assert loser.json()['code'] == 'token_rotated'
    assert AuthSession.active_for(sid_of(pair['refresh'])).exists()
    assert profile(winner.data['access']).status_code == 200
    assert refresh(winner.data['refresh']).status_code == 200


@pytest.mark.django_db(transaction=True)
def test_concurrent_logout_and_refresh_leave_no_usable_token_behind():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-logout-one', 'race-logout-one@example.test', PASSWORD)
    pair = issue_token_pair(account)

    rotated, logged_out = _run_concurrently(
        lambda: refresh(pair['refresh']),
        lambda: logout(pair['refresh']),
    )

    # The account lock orders them. Either way the sign-out wins: a refresh
    # that ran first only rotated a token of the session the logout ends.
    assert logged_out.status_code == 200
    assert_session_revoked(profile(pair['access']))
    if rotated.status_code == 200:
        assert_session_revoked(profile(rotated.data['access']))
        assert_session_revoked(refresh(rotated.data['refresh']))
    else:
        assert_session_revoked(rotated)
    assert_no_live_session(account)


@pytest.mark.django_db(transaction=True)
def test_concurrent_replays_after_the_grace_window_revoke_the_session_once():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-reuse', 'race-reuse@example.test', PASSWORD)
    pair = issue_token_pair(account)
    rotated = refresh(pair['refresh']).data
    age_blacklisting(pair['refresh'], 60)

    responses = _run_concurrently(
        lambda: refresh(pair['refresh']),
        lambda: refresh(rotated['refresh']),
    )

    codes = sorted(response.json().get('code', '') for response in responses)
    statuses = sorted(response.status_code for response in responses)
    # Whatever the order, the session ends and no token of it survives.
    assert 'token_reused' in codes
    assert statuses in ([200, 401], [401, 401])
    session = AuthSession.objects.get(sid=sid_of(pair['refresh']))
    assert session.revocation_reason == AuthSession.RevocationReason.TOKEN_REUSE
    for response in responses:
        if response.status_code == 200:
            assert_session_revoked(profile(response.data['access']))
            assert_session_revoked(refresh(response.data['refresh']))


@pytest.mark.django_db(transaction=True)
def test_sign_in_and_sign_out_everywhere_cannot_deadlock(monkeypatch):
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-deadlock', 'race-deadlock@example.test', PASSWORD)
    current = issue_token_pair(account)
    # Finished, never revoked sessions: the sign-in prunes them while
    # revoke-all marks every unrevoked row of the account.
    for _ in range(3):
        AuthSession.objects.create(
            sid=new_session_id(),
            user=account,
            expires_at=timezone.now() - timedelta(minutes=1),
        )
    pruned = threading.Event()
    prune = AuthSession.prune_expired.__func__

    def prune_then_pause(cls, **kwargs):
        deleted = prune(cls, **kwargs)
        pruned.set()
        # Revoke-all takes its locks now, inside the sign-in transaction.
        time.sleep(0.5)
        return deleted

    monkeypatch.setattr(AuthSession, 'prune_expired', classmethod(prune_then_pause))

    def sign_out_everywhere():
        assert pruned.wait(timeout=10)
        return bearer(current['access']).post(reverse('logout-all'))

    signed_in, signed_out = _run_concurrently(
        lambda: APIClient().post(
            reverse('login'), {'email': account.email, 'password': PASSWORD}, format='json'
        ),
        sign_out_everywhere,
    )

    assert (signed_in.status_code, signed_out.status_code) == (200, 204)
    assert not AuthSession.objects.filter(user=account, revoked_at__isnull=True).exists()


@pytest.mark.django_db(transaction=True)
def test_unlink_queued_behind_sign_out_everywhere_gets_no_fresh_session(monkeypatch):
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User(username='race-unlink-revoke', email='race-unlink-revoke@example.test')
    account.set_unusable_password()
    account.save()
    link_identity(account, 'google')
    link_identity(account, 'github')
    stolen = issue_token_pair(account)
    victim = issue_token_pair(account)
    unlink_authenticated = threading.Event()
    revocation_holds_lock = threading.Event()

    authenticate = SessionJWTAuthentication.authenticate

    def authenticate_then_wait(self, request):
        result = authenticate(self, request)
        if request.method == 'DELETE':
            unlink_authenticated.set()
            # The stolen session passed authentication; sign-out-everywhere
            # now takes the account lock before the unlink view does.
            revocation_holds_lock.wait(timeout=10)
        return result

    revoke_sessions = User.revoke_sessions

    def revoke_then_hold_the_lock(self, database=None):
        revoked_at = revoke_sessions(self, database)
        revocation_holds_lock.set()
        # The unlink queues on the account lock until this commits.
        time.sleep(0.5)
        return revoked_at

    monkeypatch.setattr(SessionJWTAuthentication, 'authenticate', authenticate_then_wait)
    monkeypatch.setattr(User, 'revoke_sessions', revoke_then_hold_the_lock)

    def sign_out_everywhere():
        assert unlink_authenticated.wait(timeout=10)
        return bearer(victim['access']).post(reverse('logout-all'))

    unlinked, signed_out = _run_concurrently(
        lambda: bearer(stolen['access']).delete(
            reverse('oauth-unlink', args=['github']), {}, format='json'
        ),
        sign_out_everywhere,
    )

    assert signed_out.status_code == 204
    assert_session_revoked(unlinked)
    assert_no_live_session(account)
    assert SocialIdentity.objects.filter(user=account).count() == 2
