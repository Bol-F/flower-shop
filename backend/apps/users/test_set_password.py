"""Contract C-B 7: a first password for accounts that sign in through providers."""

import hashlib
from datetime import timedelta

import pytest
from django.conf import settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from .authentication import SessionJWTAuthentication
from .models import AuthSession, OAuthLinkExchangeCode, User
from .test_sessions import PASSWORD, bearer, login, refresh
from .tokens import AUTH_TIME_CLAIM, SESSION_ID_CLAIM, issue_token_pair

NEW_PASSWORD = 'FreshGardenPass789!'


@pytest.fixture
def oauth_only(db):
    account = User(username='provider-only', email='provider-only@example.test')
    account.set_unusable_password()
    account.save()
    return account


def set_password(access, password=NEW_PASSWORD):
    return bearer(access).post(
        reverse('profile-password-set'), {'new_password': password}, format='json'
    )


def signed_in_seconds_ago(account, seconds):
    return issue_token_pair(account, auth_time=int(timezone.now().timestamp()) - seconds)


def assert_revoked(access):
    response = bearer(access).get(reverse('profile'))
    assert response.status_code == 401
    assert response.json()['code'] == 'session_revoked'


@pytest.mark.django_db
def test_recent_sign_in_sets_a_password_in_a_new_session(oauth_only):
    caller = signed_in_seconds_ago(oauth_only, 30)
    other_device = issue_token_pair(oauth_only)
    pending_link = OAuthLinkExchangeCode.objects.create(
        linking_user=oauth_only,
        provider='github',
        subject='pending-subject',
        token_digest=hashlib.sha256(b'pending').hexdigest(),
        expires_at=timezone.now() + timedelta(minutes=5),
    )

    response = set_password(caller['access'])

    assert response.status_code == 200
    assert set(response.data) == {'access', 'refresh'}
    assert response['Cache-Control'] == 'no-store'
    oauth_only.refresh_from_db()
    assert oauth_only.check_password(NEW_PASSWORD)
    # A new session id; every earlier session ends at once.
    new_refresh = RefreshToken(response.data['refresh'])
    old_refresh = RefreshToken(caller['refresh'], verify=False)
    assert new_refresh[SESSION_ID_CLAIM] != old_refresh[SESSION_ID_CLAIM]
    # Setting a password proves nothing new: the sign-in time is kept.
    assert new_refresh[AUTH_TIME_CLAIM] == old_refresh[AUTH_TIME_CLAIM]
    for session in (caller, other_device):
        assert_revoked(session['access'])
        assert refresh(session['refresh']).status_code == 401
    pending_link.refresh_from_db()
    assert pending_link.expires_at <= timezone.now()
    assert AuthSession.objects.filter(user=oauth_only, revoked_at__isnull=True).count() == 1

    profile = bearer(response.data['access']).get(reverse('profile'))
    assert profile.status_code == 200
    assert profile.data['has_password'] is True
    assert refresh(response.data['refresh']).status_code == 200
    assert login(APIClient(), oauth_only, password=NEW_PASSWORD)['access']


@pytest.mark.django_db
def test_an_old_sign_in_must_sign_in_again(oauth_only):
    stale = signed_in_seconds_ago(oauth_only, settings.OAUTH_LINK_REAUTH_SECONDS + 5)
    response = set_password(stale['access'])
    assert response.status_code == 403
    assert response.data['code'] == 'reauthentication_required'
    oauth_only.refresh_from_db()
    assert not oauth_only.has_usable_password()
    assert bearer(stale['access']).get(reverse('profile')).status_code == 200


@pytest.mark.django_db
def test_a_token_without_a_sign_in_time_must_sign_in_again(oauth_only):
    legacy = RefreshToken.for_user(oauth_only)
    assert AUTH_TIME_CLAIM not in legacy.payload
    response = set_password(str(legacy.access_token))
    assert response.status_code == 403
    assert response.data['code'] == 'reauthentication_required'


@pytest.mark.django_db
def test_an_account_with_a_password_cannot_set_another(db):
    account = User.objects.create_user('has-password', 'has-password@example.test', PASSWORD)
    tokens = login(APIClient(), account)
    response = set_password(tokens['access'])
    assert response.status_code == 409
    assert response.data['code'] == 'password_already_set'
    account.refresh_from_db()
    assert account.check_password(PASSWORD)
    assert bearer(tokens['access']).get(reverse('profile')).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize('weak', ['12345678', 'short', 'provider-only'])
def test_password_validators_apply(oauth_only, weak):
    tokens = signed_in_seconds_ago(oauth_only, 10)
    response = set_password(tokens['access'], weak)
    assert response.status_code == 400
    assert list(response.data) == ['new_password']
    assert response.data['new_password']
    oauth_only.refresh_from_db()
    assert not oauth_only.has_usable_password()
    assert bearer(tokens['access']).get(reverse('profile')).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize('body', [{}, {'new_password': ''}, {'new_password': 'x' * 1025}])
def test_malformed_requests_are_rejected(oauth_only, body):
    tokens = signed_in_seconds_ago(oauth_only, 10)
    response = bearer(tokens['access']).post(reverse('profile-password-set'), body, format='json')
    assert response.status_code == 400
    assert 'new_password' in response.data


@pytest.mark.django_db
def test_setting_a_password_needs_a_current_session(oauth_only):
    anonymous = APIClient().post(
        reverse('profile-password-set'), {'new_password': NEW_PASSWORD}, format='json'
    )
    assert anonymous.status_code == 401
    tokens = signed_in_seconds_ago(oauth_only, 10)
    oauth_only.revoke_sessions()
    response = set_password(tokens['access'])
    assert response.status_code == 401
    assert response.json()['code'] == 'session_revoked'
    oauth_only.refresh_from_db()
    assert not oauth_only.has_usable_password()


@pytest.mark.django_db
def test_sign_out_everywhere_during_the_request_sets_nothing(oauth_only, monkeypatch):
    tokens = signed_in_seconds_ago(oauth_only, 10)
    authenticate = SessionJWTAuthentication.authenticate

    def authenticate_then_revoke(self, request):
        result = authenticate(self, request)
        if result is not None:
            User.objects.get(pk=result[0].pk).revoke_sessions()
        return result

    monkeypatch.setattr(SessionJWTAuthentication, 'authenticate', authenticate_then_revoke)
    response = set_password(tokens['access'])
    assert response.status_code == 401
    assert response.json()['code'] == 'session_revoked'
    oauth_only.refresh_from_db()
    assert not oauth_only.has_usable_password()
    assert not AuthSession.objects.filter(user=oauth_only, revoked_at__isnull=True).exists()
