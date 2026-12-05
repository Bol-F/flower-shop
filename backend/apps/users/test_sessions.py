import hashlib
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest
from django.db import close_old_connections, connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken, UntypedToken

from .models import OAuthExchangeCode, OAuthLoginAttempt, SocialIdentity, User
from .oauth import ProviderIdentity, resolve_social_user
from .tokens import AUTH_TIME_CLAIM, issue_token_pair

PASSWORD = 'StrongSessionPass123!'
OAUTH_SETTINGS = {
    provider: {
        'client_id': f'{provider}-client',
        'client_secret': f'{provider}-secret',
        'redirect_uri': f'http://testserver/api/auth/oauth/{provider}/callback/',
        **({'tenant': 'common'} if provider == 'microsoft' else {}),
    }
    for provider in ('google', 'github', 'microsoft')
}


@pytest.fixture
def password_user(db):
    return User.objects.create_user('session-user', 'session@example.test', PASSWORD)


@pytest.fixture
def oauth_only_user(db):
    user = User(username='oauth-only', email='oauth-only@example.test')
    user.set_unusable_password()
    user.save()
    return user


@pytest.fixture
def oauth_settings():
    with override_settings(OAUTH_PROVIDERS=OAUTH_SETTINGS):
        yield


def link_identity(user, provider='github', subject=None):
    return SocialIdentity.objects.create(
        user=user,
        provider=provider,
        issuer=f'https://{provider}.example',
        subject=subject or f'{provider}-{user.pk}',
        email=user.email,
        email_verified=True,
    )


def login(client, user, password=PASSWORD):
    response = client.post(
        reverse('login'),
        {'email': user.email, 'password': password},
        format='json',
    )
    assert response.status_code == 200
    return response.data


def bearer(access):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
    return client


def refresh(token):
    return APIClient().post(reverse('token-refresh'), {'refresh': token}, format='json')


def now_seconds():
    return int(timezone.now().timestamp())


def pending_exchange_code(user, raw_code='pending-sign-in-code'):
    return OAuthExchangeCode.objects.create(
        user=user,
        token_digest=hashlib.sha256(raw_code.encode()).hexdigest(),
        client_challenge='c' * 43,
        expires_at=timezone.now() + timedelta(minutes=1),
    )


# --- C1: logout ------------------------------------------------------------


@pytest.mark.django_db
def test_logout_revokes_the_presented_refresh_token(password_user):
    tokens = login(APIClient(), password_user)
    # No Authorization is needed, and a stale one must not block sign-out.
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION='Bearer expired-or-garbage')
    response = client.post(reverse('logout'), {'refresh': tokens['refresh']}, format='json')
    assert response.status_code == 200
    assert response.data == {}
    assert response['Cache-Control'] == 'no-store'
    assert refresh(tokens['refresh']).status_code == 401
    again = APIClient().post(reverse('logout'), {'refresh': tokens['refresh']}, format='json')
    assert again.status_code == 401
    assert again['Cache-Control'] == 'no-store'


@pytest.mark.django_db
def test_logout_only_revokes_its_own_session(password_user):
    signed_out = login(APIClient(), password_user)
    other_device = login(APIClient(), password_user)
    assert (
        APIClient()
        .post(reverse('logout'), {'refresh': signed_out['refresh']}, format='json')
        .status_code
        == 200
    )
    assert refresh(other_device['refresh']).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize(
    ('body', 'expected'),
    (
        ({}, 400),
        ({'refresh': ''}, 400),
        ({'refresh': 'x' * 16385}, 400),
        ({'refresh': 'not-a-jwt'}, 401),
    ),
)
def test_logout_rejects_invalid_refresh_tokens(body, expected):
    response = APIClient().post(reverse('logout'), body, format='json')
    assert response.status_code == expected
    assert response['Cache-Control'] == 'no-store'


@pytest.mark.django_db
def test_logout_rejects_access_tokens(password_user):
    tokens = login(APIClient(), password_user)
    response = APIClient().post(reverse('logout'), {'refresh': tokens['access']}, format='json')
    assert response.status_code == 401
    assert refresh(tokens['refresh']).status_code == 200


@pytest.mark.django_db
def test_logout_all_revokes_every_refresh_token_and_pending_sign_in(password_user):
    first = login(APIClient(), password_user)
    second = login(APIClient(), password_user)
    rotated = refresh(second['refresh'])
    assert rotated.status_code == 200
    code = pending_exchange_code(password_user)

    response = bearer(first['access']).post(reverse('logout-all'))

    assert response.status_code == 204
    assert response['Cache-Control'] == 'no-store'
    for token in (first['refresh'], second['refresh'], rotated.data['refresh']):
        assert refresh(token).status_code == 401
    code.refresh_from_db()
    assert code.expires_at <= timezone.now()
    # Access tokens end at once too, the caller's included (contract C-A 4).
    for access in (first['access'], second['access'], rotated.data['access']):
        ended = bearer(access).get(reverse('profile'))
        assert ended.status_code == 401
        assert ended.json()['code'] == 'session_revoked'


@pytest.mark.django_db
def test_logout_all_requires_authentication():
    assert APIClient().post(reverse('logout-all')).status_code == 401


@pytest.mark.django_db
def test_oauth_only_user_can_sign_out_everywhere(oauth_only_user):
    stolen = issue_token_pair(oauth_only_user)
    current = issue_token_pair(oauth_only_user)
    assert bearer(current['access']).post(reverse('logout-all')).status_code == 204
    assert refresh(stolen['refresh']).status_code == 401
    assert refresh(current['refresh']).status_code == 401


# --- C2: password change keeps the caller signed in -----------------------


@pytest.mark.django_db
def test_password_change_returns_a_working_pair_and_revokes_the_old_one(password_user):
    old = login(APIClient(), password_user)
    other_device = login(APIClient(), password_user)
    new_password = 'AnotherStrongPass456!'

    response = bearer(old['access']).post(
        reverse('profile-password'),
        {
            'old_password': PASSWORD,
            'new_password': new_password,
            'new_password_confirm': new_password,
        },
        format='json',
    )

    assert response.status_code == 200
    assert response['Cache-Control'] == 'no-store'
    assert set(response.data) == {'access', 'refresh'}
    assert bearer(response.data['access']).get(reverse('profile')).status_code == 200
    assert bearer(old['access']).get(reverse('profile')).status_code == 401
    assert refresh(old['refresh']).status_code == 401
    assert refresh(other_device['refresh']).status_code == 401
    assert RefreshToken(response.data['refresh'])[AUTH_TIME_CLAIM] >= now_seconds() - 5
    assert refresh(response.data['refresh']).status_code == 200


@pytest.mark.django_db
def test_failed_password_change_issues_no_tokens(password_user):
    tokens = login(APIClient(), password_user)
    response = bearer(tokens['access']).post(
        reverse('profile-password'),
        {
            'old_password': 'wrong-password',
            'new_password': 'AnotherStrongPass456!',
            'new_password_confirm': 'AnotherStrongPass456!',
        },
        format='json',
    )
    assert response.status_code == 400
    assert 'access' not in response.data
    assert refresh(tokens['refresh']).status_code == 200


# --- C4: auth_time and the absolute session cap ---------------------------


@pytest.mark.django_db
def test_password_login_records_auth_time_in_both_tokens(password_user):
    before = now_seconds()
    tokens = login(APIClient(), password_user)
    refresh_claims = RefreshToken(tokens['refresh'])
    access_claims = AccessToken(tokens['access'])
    assert before <= refresh_claims[AUTH_TIME_CLAIM] <= now_seconds()
    assert access_claims[AUTH_TIME_CLAIM] == refresh_claims[AUTH_TIME_CLAIM]
    stored = OutstandingToken.objects.get(jti=refresh_claims['jti'])
    assert UntypedToken(stored.token)[AUTH_TIME_CLAIM] == refresh_claims[AUTH_TIME_CLAIM]


@pytest.mark.django_db
def test_refresh_rotation_keeps_the_original_auth_time(password_user):
    original = now_seconds() - 3600
    pair = issue_token_pair(password_user, auth_time=original)
    rotated = refresh(pair['refresh'])
    assert rotated.status_code == 200
    new_refresh = RefreshToken(rotated.data['refresh'])
    new_access = AccessToken(rotated.data['access'])
    # iat moves forward on every rotation; auth_time must not.
    assert new_refresh['iat'] > original + 3000
    assert new_refresh[AUTH_TIME_CLAIM] == original
    assert new_access[AUTH_TIME_CLAIM] == original
    again = refresh(rotated.data['refresh'])
    assert again.status_code == 200
    assert RefreshToken(again.data['refresh'])[AUTH_TIME_CLAIM] == original


@pytest.mark.django_db
def test_refresh_is_refused_once_the_session_is_older_than_the_cap(password_user):
    expired = issue_token_pair(password_user, auth_time=now_seconds() - 31 * 86400)
    response = refresh(expired['refresh'])
    assert response.status_code == 401
    assert response['Cache-Control'] == 'no-store'
    assert response.json() == {
        'detail': 'This sign-in session has expired. Please sign in again.',
        'code': 'session_expired',
    }
    within_cap = issue_token_pair(password_user, auth_time=now_seconds() - 29 * 86400)
    assert refresh(within_cap['refresh']).status_code == 200


@pytest.mark.django_db
@override_settings(AUTH_SESSION_MAX_AGE_DAYS=1)
def test_session_cap_follows_settings(password_user):
    assert (
        refresh(
            issue_token_pair(password_user, auth_time=now_seconds() - 2 * 86400)['refresh']
        ).status_code
        == 401
    )
    assert (
        refresh(
            issue_token_pair(password_user, auth_time=now_seconds() - 3600)['refresh']
        ).status_code
        == 200
    )


@pytest.mark.django_db
def test_tokens_issued_before_auth_time_keep_working_until_expiry(password_user):
    legacy = RefreshToken.for_user(password_user)
    # A session that has been rotating since long before auth_time existed.
    legacy.set_exp(lifetime=timedelta(days=2))
    legacy['iat'] = now_seconds() - 60 * 86400
    original_exp = legacy['exp']
    assert AUTH_TIME_CLAIM not in legacy.payload

    response = refresh(str(legacy))

    assert response.status_code == 200
    successor = RefreshToken(response.data['refresh'])
    assert AUTH_TIME_CLAIM not in successor.payload
    # Rotation must not renew the lifetime, or the session would never end.
    assert successor['exp'] == original_exp
    assert successor['iat'] >= now_seconds() - 5
    stored = OutstandingToken.objects.get(jti=successor['jti'])
    assert int(stored.expires_at.timestamp()) == original_exp
    again = refresh(response.data['refresh'])
    assert again.status_code == 200
    assert RefreshToken(again.data['refresh'])['exp'] == original_exp


@pytest.mark.django_db
def test_rotation_keeps_the_full_lifetime_for_sessions_with_auth_time(password_user):
    pair = issue_token_pair(password_user, auth_time=now_seconds() - 3600)
    original = RefreshToken(pair['refresh'])
    rotated = refresh(pair['refresh'])
    assert rotated.status_code == 200
    successor = RefreshToken(rotated.data['refresh'])
    assert successor['exp'] - successor['iat'] == original['exp'] - original['iat']


# --- C4: step-up before linking ---------------------------------------------


def link_start(client, provider='github', **body):
    return client.post(reverse('oauth-link-start', args=[provider]), body, format='json')


@pytest.mark.django_db
@pytest.mark.parametrize('body', ({}, {'password': ''}, {'password': 'wrong-password'}))
def test_stolen_access_token_cannot_start_linking_without_password(
    password_user, oauth_settings, body
):
    tokens = login(APIClient(), password_user)
    response = link_start(bearer(tokens['access']), **body)
    assert response.status_code == 403
    assert response.data['code'] == 'reauthentication_required'
    assert response['Cache-Control'] == 'no-store'
    assert not OAuthLoginAttempt.objects.exists()


@pytest.mark.django_db
def test_recent_login_alone_does_not_replace_the_password(password_user, oauth_settings):
    fresh = issue_token_pair(password_user)
    assert link_start(bearer(fresh['access'])).status_code == 403


@pytest.mark.django_db
def test_correct_password_starts_linking(password_user, oauth_settings):
    tokens = login(APIClient(), password_user)
    response = link_start(bearer(tokens['access']), password=PASSWORD)
    assert response.status_code == 200
    assert response.data['authorization_url']
    assert OAuthLoginAttempt.objects.get().linking_user == password_user


@pytest.mark.django_db
def test_password_step_up_does_not_rewrite_the_stored_hash(password_user, oauth_settings):
    stored = User.objects.get(pk=password_user.pk).password
    tokens = login(APIClient(), password_user)
    with override_settings(
        PASSWORD_HASHERS=[
            'django.contrib.auth.hashers.PBKDF2PasswordHasher',
            'django.contrib.auth.hashers.MD5PasswordHasher',
        ]
    ):
        assert link_start(bearer(tokens['access']), password=PASSWORD).status_code == 200
    assert User.objects.get(pk=password_user.pk).password == stored
    assert refresh(tokens['refresh']).status_code == 200


@pytest.mark.django_db
def test_oauth_only_user_can_link_soon_after_signing_in(oauth_only_user, oauth_settings):
    link_identity(oauth_only_user, 'google')
    fresh = issue_token_pair(oauth_only_user)
    assert link_start(bearer(fresh['access'])).status_code == 200


@pytest.mark.django_db
def test_oauth_only_user_with_an_old_session_must_sign_in_again(oauth_only_user, oauth_settings):
    old = issue_token_pair(oauth_only_user, auth_time=now_seconds() - 3600)
    rotated = refresh(old['refresh'])
    assert rotated.status_code == 200
    # The rotated access token is brand new (fresh iat) but the sign-in is not.
    assert AccessToken(rotated.data['access'])['iat'] >= now_seconds() - 5
    response = link_start(bearer(rotated.data['access']))
    assert response.status_code == 403
    assert response.data['code'] == 'reauthentication_required'
    legacy = RefreshToken.for_user(oauth_only_user)
    assert link_start(bearer(str(legacy.access_token))).status_code == 403
    assert not OAuthLoginAttempt.objects.exists()


@pytest.mark.django_db
@override_settings(OAUTH_LINK_REAUTH_SECONDS=60)
def test_link_reauthentication_window_follows_settings(oauth_only_user, oauth_settings):
    stale = issue_token_pair(oauth_only_user, auth_time=now_seconds() - 120)
    assert link_start(bearer(stale['access'])).status_code == 403


# --- C4: unlink ---------------------------------------------------------------


def unlink(client, provider='github', **body):
    return client.delete(reverse('oauth-unlink', args=[provider]), body, format='json')


@pytest.mark.django_db
@pytest.mark.parametrize('body', ({}, {'password': 'wrong-password'}))
def test_unlink_requires_step_up(password_user, body):
    link_identity(password_user)
    tokens = login(APIClient(), password_user)
    response = unlink(bearer(tokens['access']), **body)
    assert response.status_code == 403
    assert response.data['code'] == 'reauthentication_required'
    assert SocialIdentity.objects.filter(user=password_user).exists()
    assert refresh(tokens['refresh']).status_code == 200


@pytest.mark.django_db
def test_unlink_removes_backdoor_identity_and_its_sessions(password_user, oauth_settings):
    attacker_identity = link_identity(password_user, 'github', subject='attacker-github')
    attacker_session = issue_token_pair(password_user)
    attacker_code = pending_exchange_code(password_user)
    victim = login(APIClient(), password_user)

    response = unlink(bearer(victim['access']), password=PASSWORD)

    assert response.status_code == 200
    assert response['Cache-Control'] == 'no-store'
    assert set(response.data) == {'access', 'refresh'}
    assert not SocialIdentity.objects.filter(pk=attacker_identity.pk).exists()
    assert refresh(attacker_session['refresh']).status_code == 401
    assert refresh(victim['refresh']).status_code == 401
    attacker_code.refresh_from_db()
    assert attacker_code.expires_at <= timezone.now()
    assert bearer(response.data['access']).get(reverse('profile')).status_code == 200
    assert refresh(response.data['refresh']).status_code == 200
    # The attacker's provider subject no longer resolves to the victim.
    signed_in = resolve_social_user(
        'github',
        ProviderIdentity(
            subject='attacker-github',
            issuer='https://github.example',
            email='attacker@evil.test',
            email_verified=True,
        ),
    )
    assert signed_in.pk != password_user.pk
    assert signed_in.email == 'attacker@evil.test'


@pytest.mark.django_db
def test_unlink_unknown_or_missing_identity_is_not_found(password_user):
    link_identity(password_user, 'google')
    tokens = login(APIClient(), password_user)
    for provider in ('github', 'facebook'):
        response = unlink(bearer(tokens['access']), provider, password=PASSWORD)
        assert response.status_code == 404
        assert response.data['code'] == 'not_linked'
    assert SocialIdentity.objects.filter(user=password_user, provider='google').exists()


@pytest.mark.django_db
def test_unlink_refuses_to_remove_the_last_login_method(oauth_only_user):
    identity = link_identity(oauth_only_user, 'google')
    tokens = issue_token_pair(oauth_only_user)
    response = unlink(bearer(tokens['access']), 'google')
    assert response.status_code == 409
    assert response.data['code'] == 'last_login_method'
    assert SocialIdentity.objects.filter(pk=identity.pk).exists()
    assert refresh(tokens['refresh']).status_code == 200


@pytest.mark.django_db
def test_password_user_can_unlink_their_only_identity(password_user):
    link_identity(password_user, 'google')
    tokens = login(APIClient(), password_user)
    response = unlink(bearer(tokens['access']), 'google', password=PASSWORD)
    assert response.status_code == 200
    assert not SocialIdentity.objects.filter(user=password_user).exists()


@pytest.mark.django_db
def test_oauth_only_user_unlinks_with_recent_sign_in_and_keeps_session_age(oauth_only_user):
    link_identity(oauth_only_user, 'google')
    link_identity(oauth_only_user, 'github')
    signed_in_at = now_seconds() - 60
    tokens = issue_token_pair(oauth_only_user, auth_time=signed_in_at)
    response = unlink(bearer(tokens['access']), 'github')
    assert response.status_code == 200
    assert list(
        SocialIdentity.objects.filter(user=oauth_only_user).values_list('provider', flat=True)
    ) == ['google']
    assert RefreshToken(response.data['refresh'])[AUTH_TIME_CLAIM] == signed_in_at
    assert refresh(tokens['refresh']).status_code == 401


@pytest.mark.django_db
def test_oauth_only_user_with_stale_sign_in_cannot_unlink(oauth_only_user):
    link_identity(oauth_only_user, 'google')
    link_identity(oauth_only_user, 'github')
    stale = issue_token_pair(oauth_only_user, auth_time=now_seconds() - 3600)
    response = unlink(bearer(stale['access']), 'github')
    assert response.status_code == 403
    assert SocialIdentity.objects.filter(user=oauth_only_user).count() == 2


@pytest.mark.django_db
def test_unlink_requires_authentication(password_user):
    link_identity(password_user)
    assert unlink(APIClient(), password=PASSWORD).status_code == 401
    assert SocialIdentity.objects.filter(user=password_user).exists()


# --- C4: profile exposes whether a password exists ----------------------------


@pytest.mark.django_db
def test_profile_reports_has_password(password_user, oauth_only_user):
    for user, expected in ((password_user, True), (oauth_only_user, False)):
        client = bearer(issue_token_pair(user)['access'])
        assert client.get(reverse('profile')).data['has_password'] is expected
        patched = client.patch(reverse('profile'), {'has_password': not expected}, format='json')
        assert patched.status_code == 200
        assert patched.data['has_password'] is expected
    assert not User.objects.get(pk=oauth_only_user.pk).has_usable_password()


# --- Locking (PostgreSQL) -----------------------------------------------------


def _run_concurrently(*calls):
    barrier = Barrier(len(calls))

    def run(call):
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            return call()
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=len(calls)) as executor:
        return list(executor.map(run, calls))


@pytest.mark.django_db(transaction=True)
def test_concurrent_unlinks_cannot_remove_every_login_method():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    user = User(username='race-unlink', email='race-unlink@example.test')
    user.set_unusable_password()
    user.save()
    link_identity(user, 'google')
    link_identity(user, 'github')
    first = issue_token_pair(user)['access']
    second = issue_token_pair(user)['access']

    responses = _run_concurrently(
        lambda: unlink(bearer(first), 'google'),
        lambda: unlink(bearer(second), 'github'),
    )

    statuses = sorted(response.status_code for response in responses)
    # The loser either reaches the last-method check (409) or, when the
    # winner's unlink already ended every session, is refused as signed out.
    assert statuses in ([200, 409], [200, 401])
    if statuses == [200, 401]:
        loser = next(response for response in responses if response.status_code == 401)
        assert loser.json()['code'] == 'session_revoked'
    assert SocialIdentity.objects.filter(user=user).count() == 1


@pytest.mark.django_db(transaction=True)
def test_concurrent_refresh_cannot_outlive_logout_all():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    user = User.objects.create_user('race-logout', 'race-logout@example.test', PASSWORD)
    pair = issue_token_pair(user)

    rotated, logged_out = _run_concurrently(
        lambda: refresh(pair['refresh']),
        lambda: bearer(pair['access']).post(reverse('logout-all')),
    )

    assert logged_out.status_code == 204
    if rotated.status_code == 200:
        assert refresh(rotated.data['refresh']).status_code == 401
    else:
        assert rotated.status_code == 401


@pytest.mark.django_db
def test_social_sign_in_locks_the_account_before_its_identity():
    if connection.vendor != 'postgresql':
        pytest.skip('FOR UPDATE is only emitted on PostgreSQL.')
    user = User.objects.create_user('lock-order', 'lock-order@example.test', PASSWORD)
    link_identity(user, 'github', subject='lock-order-subject')
    with CaptureQueriesContext(connection) as queries:
        resolved = resolve_social_user(
            'github',
            ProviderIdentity(
                subject='lock-order-subject',
                issuer='https://github.example',
                email=user.email,
                email_verified=True,
            ),
        )
    assert resolved == user
    locking = [query['sql'] for query in queries.captured_queries if 'FOR UPDATE' in query['sql']]
    assert '"users_user"' in locking[0]
    assert '"users_socialidentity"' in locking[1]
    assert 'JOIN' not in locking[1]
