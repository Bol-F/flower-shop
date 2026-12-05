import base64
import hashlib
import time
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import call, patch
from urllib.parse import parse_qs, urlparse

import pytest
from django.conf import settings
from django.core.management import call_command
from django.db.backends.postgresql.base import DatabaseWrapper as PostgreSQLDatabaseWrapper
from django.db.models import QuerySet
from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken
from joserfc import jwt
from joserfc.jwk import RSAKey

from .models import (
    OAuthExchangeCode,
    OAuthLinkExchangeCode,
    OAuthLoginAttempt,
    SocialIdentity,
    User,
)
from .oauth import (
    OAuthError,
    ProviderIdentity,
    _verified_oidc_claims,
    consume_login_attempt,
    create_login_attempt,
    resolve_social_user,
)
from .tokens import AUTH_TIME_CLAIM

OAUTH_SETTINGS = {
    provider: {
        'client_id': f'{provider}-client',
        'client_secret': f'{provider}-secret',
        'redirect_uri': f'http://testserver/api/auth/oauth/{provider}/callback/',
        **({'tenant': 'common'} if provider == 'microsoft' else {}),
    }
    for provider in ('google', 'github', 'microsoft')
}


def _client_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode('ascii')).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')


# The browser tab keeps the verifier (sessionStorage); only its hash travels.
CLIENT_VERIFIER = base64.urlsafe_b64encode(b'v' * 32).rstrip(b'=').decode('ascii')
CLIENT_CHALLENGE = _client_challenge(CLIENT_VERIFIER)
LINK_PASSWORD = 'safe-password'


def _start(client: APIClient, provider: str, challenge: str = CLIENT_CHALLENGE):
    response = client.get(
        reverse('oauth-start', args=[provider]),
        {'client_challenge': challenge},
    )
    assert response.status_code == 302
    query = parse_qs(urlparse(response['Location']).query)
    return query['state'][0]


def _callback_fragment(response):
    return parse_qs(urlparse(response['Location']).fragment)


def _exchange(client: APIClient, code: str, verifier: str = CLIENT_VERIFIER):
    return client.post(
        reverse('oauth-exchange'),
        {'code': code, 'client_verifier': verifier},
        format='json',
    )


@pytest.mark.django_db
class TestOAuthFlow:
    @pytest.fixture(autouse=True)
    def _oauth_settings(self):
        with override_settings(OAUTH_PROVIDERS=OAUTH_SETTINGS):
            yield

    @pytest.mark.parametrize('linking', (False, True))
    def test_consuming_attempt_keeps_postgresql_row_lock_without_nullable_join(self, linking):
        user = (
            User.objects.create_user('link-owner', 'link-owner@example.test', 'password')
            if linking
            else None
        )
        attempt, state, _ = create_login_attempt(
            'google', linking_user=user, client_challenge=CLIENT_CHALLENGE
        )
        postgres = PostgreSQLDatabaseWrapper(
            {
                'ENGINE': 'django.db.backends.postgresql',
                'NAME': 'offline_oauth_sql_regression',
                'OPTIONS': {},
                'TIME_ZONE': None,
            },
            alias='offline_oauth_sql_regression',
        )
        sql_statements = []
        original_first = QuerySet.first

        def inspect_locked_attempt(queryset):
            if queryset.model is OAuthLoginAttempt:
                assert queryset.query.select_for_update is True
                sql, _ = queryset[:1].query.get_compiler(connection=postgres).as_sql()
                sql_statements.append(sql)
            return original_first(queryset)

        # Compile the real consume query with PostgreSQL's compiler, without
        # connecting to any database. SQLite alone omits FOR UPDATE entirely.
        with (
            patch.object(postgres, 'get_autocommit', return_value=False),
            patch.object(QuerySet, 'first', inspect_locked_attempt),
        ):
            consumed = consume_login_attempt('google', state, anonymous_attempt_id=attempt.pk)
            with pytest.raises(OAuthError) as replay:
                consume_login_attempt('google', state, anonymous_attempt_id=attempt.pk)

        assert replay.value.code == 'already_used'
        assert consumed.used_at is not None
        assert consumed.linking_user_id == (user.pk if user else None)
        assert len(sql_statements) == 2
        for sql in sql_statements:
            assert 'FOR UPDATE' in sql
            assert 'JOIN' not in sql
        assert postgres.connection is None

    @pytest.mark.parametrize('provider', ('google', 'github'))
    def test_new_user_login_issues_simplejwt(self, provider):
        client = APIClient()
        state = _start(client, provider)
        identity = ProviderIdentity(
            subject=f'{provider}-123',
            email=f'{provider}@example.com',
            email_verified=provider != 'microsoft',
            username=f'{provider}-user',
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=[provider]),
                {'state': state, 'code': 'valid-code'},
            )
        callback_query = _callback_fragment(callback)
        assert callback_query['client_challenge'] == [CLIENT_CHALLENGE]
        exchange = _exchange(client, callback_query['code'][0])
        assert exchange.status_code == 200
        assert exchange.data['access']
        assert exchange.data['refresh']
        assert exchange.data['user']['email'] == identity.email
        assert SocialIdentity.objects.filter(provider=provider, subject=identity.subject).exists()
        assert not User.objects.get(email=identity.email).has_usable_password()

    def test_google_signed_provider_response_completes_login_and_authenticates_profile(self):
        client = APIClient()
        state = _start(client, 'google')
        attempt = OAuthLoginAttempt.objects.get()
        trusted = RSAKey.generate_key(parameters={'kid': 'local-provider-key'})
        signed = jwt.encode(
            {'alg': 'RS256', 'kid': 'local-provider-key'},
            _oidc_claims(
                nonce=attempt.nonce,
                sub='local-google-subject',
                email='local-google@example.test',
                email_verified=True,
                name='Local Flower Friend',
            ),
            trusted,
        )
        token_response = SimpleNamespace(
            ok=True,
            json=lambda: {
                'access_token': 'provider-access',
                'token_type': 'Bearer',
                'id_token': signed,
            },
        )
        key_response = SimpleNamespace(ok=True, json=lambda: {'keys': [trusted.as_dict()]})
        with (
            patch('apps.users.oauth.requests.post', return_value=token_response) as token_post,
            patch('apps.users.oauth.requests.get', return_value=key_response) as keys_get,
        ):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'local-provider-code'},
            )
        assert callback.status_code == 302
        assert not urlparse(callback['Location']).query
        code = _callback_fragment(callback)['code'][0]
        assert token_post.call_args.kwargs['data']['code_verifier'] == attempt.code_verifier
        assert token_post.call_args.kwargs['data']['client_secret'] == 'google-secret'
        assert keys_get.call_args.args == ('https://www.googleapis.com/oauth2/v3/certs',)
        exchange = _exchange(client, code)
        assert exchange.status_code == 200
        assert exchange['Cache-Control'] == 'no-store'
        assert exchange.data['user']['email'] == 'local-google@example.test'
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {exchange.data["access"]}')
        profile = client.get(reverse('profile'))
        assert profile.status_code == 200
        assert profile.data['id'] == exchange.data['user']['id']
        assert profile.data['social_identities'] == [
            {'provider': 'google', 'email': 'local-google@example.test', 'email_verified': True},
        ]
        attempt.refresh_from_db()
        assert attempt.used_at is not None
        assert attempt.code_verifier == attempt.nonce == ''

    @pytest.mark.parametrize('unverified_primary', (False, True))
    def test_github_http_contract_registers_with_private_verified_email(self, unverified_primary):
        client = APIClient()
        start = client.get(
            reverse('oauth-start', args=['github']),
            {'client_challenge': CLIENT_CHALLENGE},
        )
        authorization = parse_qs(urlparse(start['Location']).query)
        assert set(authorization['scope'][0].split()) == {'read:user', 'user:email'}
        assert authorization['code_challenge_method'] == ['S256']
        assert authorization['allow_signup'] == ['true']
        attempt = OAuthLoginAttempt.objects.get()
        expected_challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(attempt.code_verifier.encode('ascii')).digest())
            .rstrip(b'=')
            .decode('ascii')
        )
        assert authorization['code_challenge'] == [expected_challenge]
        profile = {'id': 12345, 'login': 'github-flower-friend', 'name': None, 'email': None}
        emails = [
            {'email': 'unverified@example.test', 'verified': False, 'primary': unverified_primary},
            {
                'email': 'PRIVATE@example.test',
                'verified': True,
                'primary': not unverified_primary,
                'visibility': 'private',
            },
        ]
        # GitHub's optional expiring-token fields must not replace our JWTs.
        token_response = SimpleNamespace(
            ok=True,
            json=lambda: {
                'access_token': 'synthetic-github-access',
                'token_type': 'bearer',
                'scope': 'read:user,user:email',
                'expires_in': 28800,
                'refresh_token': 'synthetic-github-refresh',
            },
        )
        with (
            patch('apps.users.oauth.requests.post', return_value=token_response) as token_post,
            patch(
                'apps.users.oauth.requests.get',
                side_effect=[
                    SimpleNamespace(ok=True, json=lambda: profile),
                    SimpleNamespace(ok=True, json=lambda: emails),
                ],
            ) as profile_get,
        ):
            callback = client.get(
                reverse('oauth-callback', args=['github']),
                {'state': authorization['state'][0], 'code': 'synthetic-provider-code'},
            )

        token_post.assert_called_once_with(
            'https://github.com/login/oauth/access_token',
            data={
                'client_id': 'github-client',
                'client_secret': 'github-secret',
                'code': 'synthetic-provider-code',
                'redirect_uri': OAUTH_SETTINGS['github']['redirect_uri'],
                'grant_type': 'authorization_code',
                'code_verifier': attempt.code_verifier,
            },
            headers={'Accept': 'application/json'},
            timeout=settings.OAUTH_HTTP_TIMEOUT_SECONDS,
        )
        expected_headers = {
            'Accept': 'application/json',
            'Authorization': 'Bearer synthetic-github-access',
        }
        assert profile_get.call_args_list == [
            call(
                'https://api.github.com/user',
                headers=expected_headers,
                timeout=settings.OAUTH_HTTP_TIMEOUT_SECONDS,
            ),
            call(
                'https://api.github.com/user/emails',
                headers=expected_headers,
                timeout=settings.OAUTH_HTTP_TIMEOUT_SECONDS,
            ),
        ]
        assert callback.status_code == 302
        exchange = _exchange(client, _callback_fragment(callback)['code'][0])
        assert exchange.status_code == 200
        assert exchange.data['user']['email'] == 'private@example.test'
        assert exchange.data['user']['username'] == 'github-flower-friend'
        assert exchange.data['access'] != 'synthetic-github-access'
        assert exchange.data['refresh'] != 'synthetic-github-refresh'
        identity = SocialIdentity.objects.get(provider='github')
        assert identity.subject == '12345'
        assert identity.issuer == 'https://github.com'
        assert identity.email == 'private@example.test'
        assert identity.email_verified is True
        assert not identity.user.has_usable_password()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {exchange.data["access"]}')
        assert client.get(reverse('profile')).status_code == 200

    @pytest.mark.parametrize('failed_endpoint', ('token', 'profile', 'emails'))
    def test_github_http_provider_rejection_does_not_create_account(self, failed_endpoint):
        client = APIClient()
        state = _start(client, 'github')
        rejected = SimpleNamespace(
            ok=False,
            json=lambda: {
                'error': 'provider-rejected',
                'error_description': 'private-provider-data',
            },
        )
        token = SimpleNamespace(
            ok=True,
            json=lambda: {'access_token': 'synthetic-access', 'token_type': 'bearer'},
        )
        profile = SimpleNamespace(
            ok=True,
            json=lambda: {'id': 12345, 'login': 'github-friend', 'name': None, 'email': None},
        )
        with (
            patch(
                'apps.users.oauth.requests.post',
                return_value=rejected if failed_endpoint == 'token' else token,
            ),
            patch(
                'apps.users.oauth.requests.get',
                side_effect=[rejected] if failed_endpoint == 'profile' else [profile, rejected],
            ) as profile_get,
        ):
            callback = client.get(
                reverse('oauth-callback', args=['github']),
                {'state': state, 'code': 'synthetic-provider-code'},
            )

        assert 'error=provider_rejected' in callback['Location']
        assert 'private-provider-data' not in callback['Location']
        assert 'synthetic' not in callback['Location']
        assert not User.objects.exists()
        assert not SocialIdentity.objects.exists()
        assert not OAuthExchangeCode.objects.exists()
        assert profile_get.call_count == {'token': 0, 'profile': 1, 'emails': 2}[failed_endpoint]
        attempt = OAuthLoginAttempt.objects.get()
        assert attempt.used_at is not None
        assert attempt.code_verifier == attempt.nonce == ''

    @pytest.mark.parametrize(
        'emails',
        ([], [{'email': 'unverified@example.test', 'verified': False, 'primary': True}]),
    )
    def test_github_http_without_verified_email_cannot_register(self, emails):
        client = APIClient()
        state = _start(client, 'github')
        with (
            patch(
                'apps.users.oauth.requests.post',
                return_value=SimpleNamespace(
                    ok=True,
                    json=lambda: {'access_token': 'synthetic-access', 'token_type': 'bearer'},
                ),
            ),
            patch(
                'apps.users.oauth.requests.get',
                side_effect=[
                    SimpleNamespace(
                        ok=True,
                        json=lambda: {
                            'id': 12345,
                            'login': 'github-friend',
                            'name': None,
                            'email': 'unverified@example.test',
                        },
                    ),
                    SimpleNamespace(ok=True, json=lambda: emails),
                ],
            ),
        ):
            callback = client.get(
                reverse('oauth-callback', args=['github']),
                {'state': state, 'code': 'synthetic-provider-code'},
            )

        assert 'error=email_required' in callback['Location']
        assert not User.objects.exists()
        assert not SocialIdentity.objects.exists()
        assert not OAuthExchangeCode.objects.exists()

    def test_microsoft_login_requires_an_existing_account(self):
        client = APIClient()
        state = _start(client, 'microsoft')
        identity = ProviderIdentity(
            subject='microsoft-new-user',
            email='microsoft@example.com',
            email_verified=False,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            response = client.get(
                reverse('oauth-callback', args=['microsoft']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=verified_email_required' in response['Location']
        assert not User.objects.exists()
        assert not SocialIdentity.objects.exists()

    def test_verified_email_collision_requires_authenticated_linking(self):
        # A verified account is never claimed (contract C-B 6); unverified
        # accounts are covered in test_email_verification.py.
        User.objects.create_user(
            username='john', email='john@example.com', password='safe-password', email_verified=True
        )
        client = APIClient()
        state = _start(client, 'google')
        identity = ProviderIdentity(
            subject='google-john',
            email='john@example.com',
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            response = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=account_exists' in response['Location']
        assert User.objects.filter(email='john@example.com').count() == 1
        assert not SocialIdentity.objects.filter(subject='google-john').exists()

    def test_unverified_collision_does_not_reveal_the_existing_account(self):
        User.objects.create_user(
            username='john', email='john@example.com', password='safe-password'
        )
        client = APIClient()
        state = _start(client, 'microsoft')
        identity = ProviderIdentity(
            subject='microsoft-john',
            email='john@example.com',
            email_verified=False,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            response = client.get(
                reverse('oauth-callback', args=['microsoft']),
                {'state': state, 'code': 'valid-code'},
            )
        # Same answer as for an unused address: unverified provider emails
        # must not reveal which addresses already have local accounts.
        assert 'error=verified_email_required' in response['Location']
        assert 'account_exists' not in response['Location']
        assert not SocialIdentity.objects.exists()

    def test_authenticated_user_can_link_unverified_provider_identity(self):
        user = User.objects.create_user(
            username='john', email='john@example.com', password='safe-password'
        )
        client = APIClient()
        client.force_authenticate(user=user)
        start = client.post(
            reverse('oauth-link-start', args=['microsoft']),
            {'password': LINK_PASSWORD},
            format='json',
        )
        state = parse_qs(urlparse(start.data['authorization_url']).query)['state'][0]
        identity = ProviderIdentity(
            subject='microsoft-john',
            email='john@example.com',
            email_verified=False,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            response = client.get(
                reverse('oauth-callback', args=['microsoft']),
                {'state': state, 'code': 'valid-code'},
            )
        assert response.status_code == 302
        assert not SocialIdentity.objects.exists()
        link_code = _callback_fragment(response)['link_code'][0]
        exchange = client.post(
            reverse('oauth-link-exchange'),
            {'code': link_code},
            format='json',
        )
        assert exchange.status_code == 200
        assert exchange.data['user']['email'] == user.email
        assert SocialIdentity.objects.get(subject='microsoft-john').user == user

    def test_invalid_state_is_rejected(self):
        client = APIClient()
        _start(client, 'google')
        response = client.get(
            reverse('oauth-callback', args=['google']),
            {'state': 'attacker-state', 'code': 'valid-code'},
        )
        assert 'error=invalid_state' in response['Location']

    def test_invalid_authorization_code_returns_safe_error(self):
        client = APIClient()
        state = _start(client, 'github')
        with patch(
            'apps.users.views.exchange_provider_code',
            side_effect=OAuthError('provider_rejected', 'The provider rejected the request.'),
        ):
            response = client.get(
                reverse('oauth-callback', args=['github']),
                {'state': state, 'code': 'bad-code'},
            )
        assert 'error=provider_rejected' in response['Location']
        assert 'bad-code' not in response['Location']

    def test_provider_denial_is_handled(self):
        client = APIClient()
        state = _start(client, 'google')
        response = client.get(
            reverse('oauth-callback', args=['google']),
            {'error': 'access_denied', 'state': state},
        )
        assert 'error=cancelled' in response['Location']
        attempt = OAuthLoginAttempt.objects.get()
        assert attempt.used_at is not None
        assert attempt.code_verifier == ''
        assert attempt.nonce == ''

    def test_missing_email_does_not_create_user(self):
        client = APIClient()
        state = _start(client, 'github')
        identity = ProviderIdentity(subject='github-no-email', email='', email_verified=False)
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            response = client.get(
                reverse('oauth-callback', args=['github']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=email_required' in response['Location']
        assert not User.objects.exists()

    def test_duplicate_callback_and_exchange_are_one_time(self):
        client = APIClient()
        state = _start(client, 'google')
        identity = ProviderIdentity(
            subject='google-once', email='once@example.com', email_verified=True
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            first = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
            duplicate = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=invalid_state' in duplicate['Location']
        raw_code = _callback_fragment(first)['code'][0]
        assert _exchange(client, raw_code).status_code == 200
        assert _exchange(client, raw_code).status_code == 400
        attempt = OAuthLoginAttempt.objects.get()
        assert attempt.used_at is not None
        assert attempt.code_verifier == ''
        assert attempt.nonce == ''

    def test_login_state_is_bound_to_the_browser_session(self):
        initiating_client = APIClient()
        other_client = APIClient()
        state = _start(initiating_client, 'google')
        identity = ProviderIdentity(
            subject='google-browser-bound',
            email='browser-bound@example.com',
            email_verified=True,
        )
        with patch(
            'apps.users.views.exchange_provider_code', return_value=identity
        ) as exchange_provider:
            rejected = other_client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
            accepted = initiating_client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=invalid_state' in rejected['Location']
        assert _callback_fragment(accepted)['code']
        assert exchange_provider.call_count == 1

    def test_parallel_login_attempts_in_one_session_both_complete(self):
        client = APIClient()
        first_state = _start(client, 'google')
        second_state = _start(client, 'google')
        identities = [
            ProviderIdentity(
                subject='google-parallel-1',
                email='parallel-1@example.com',
                email_verified=True,
            ),
            ProviderIdentity(
                subject='google-parallel-2',
                email='parallel-2@example.com',
                email_verified=True,
            ),
        ]
        with patch('apps.users.views.exchange_provider_code', side_effect=identities):
            first = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': first_state, 'code': 'first-code'},
            )
            second = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': second_state, 'code': 'second-code'},
            )
        assert _callback_fragment(first)['code']
        assert _callback_fragment(second)['code']
        assert SocialIdentity.objects.count() == 2

    def test_denial_without_valid_state_is_rejected(self):
        response = APIClient().get(
            reverse('oauth-callback', args=['google']),
            {'error': 'access_denied'},
        )
        assert 'error=invalid_state' in response['Location']

    def test_expired_login_attempt_is_rejected(self):
        client = APIClient()
        state = _start(client, 'google')
        OAuthLoginAttempt.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        response = client.get(
            reverse('oauth-callback', args=['google']),
            {'state': state, 'code': 'valid-code'},
        )
        assert 'error=expired' in response['Location']

    def test_expired_exchange_code_is_rejected(self):
        client = APIClient()
        state = _start(client, 'google')
        identity = ProviderIdentity(
            subject='google-expired',
            email='expired@example.com',
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        raw_code = _callback_fragment(callback)['code'][0]
        OAuthExchangeCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        response = _exchange(client, raw_code)
        assert response.status_code == 400
        assert response.data['code'] == 'invalid_exchange'

    def test_inactive_user_cannot_exchange_code_for_jwt(self):
        client = APIClient()
        state = _start(client, 'google')
        identity = ProviderIdentity(
            subject='google-disabled',
            email='disabled@example.com',
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        raw_code = _callback_fragment(callback)['code'][0]
        user = User.objects.get(email=identity.email)
        user.is_active = False
        user.save(update_fields=('is_active',))
        response = _exchange(client, raw_code)
        assert response.status_code == 403
        assert response.data['code'] == 'account_inactive'
        assert _exchange(client, raw_code).status_code == 400

    def test_link_exchange_requires_the_user_that_started_it_and_is_one_time(self):
        owner = User.objects.create_user(
            username='owner', email='owner@example.com', password='safe-password'
        )
        other = User.objects.create_user(
            username='other', email='other@example.com', password='safe-password'
        )
        owner_client = APIClient()
        owner_client.force_authenticate(user=owner)
        start = owner_client.post(
            reverse('oauth-link-start', args=['github']),
            {'password': LINK_PASSWORD},
            format='json',
        )
        state = parse_qs(urlparse(start.data['authorization_url']).query)['state'][0]
        identity = ProviderIdentity(
            subject='github-owner',
            email='owner@example.com',
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = owner_client.get(
                reverse('oauth-callback', args=['github']),
                {'state': state, 'code': 'valid-code'},
            )
        link_code = _callback_fragment(callback)['link_code'][0]
        assert OAuthLinkExchangeCode.objects.count() == 1
        assert not SocialIdentity.objects.exists()
        assert (
            APIClient()
            .post(reverse('oauth-link-exchange'), {'code': link_code}, format='json')
            .status_code
            == 401
        )
        other_client = APIClient()
        other_client.force_authenticate(user=other)
        mismatch = other_client.post(
            reverse('oauth-link-exchange'), {'code': link_code}, format='json'
        )
        assert mismatch.status_code == 403
        assert OAuthLinkExchangeCode.objects.get().used_at is None
        completed = owner_client.post(
            reverse('oauth-link-exchange'), {'code': link_code}, format='json'
        )
        assert completed.status_code == 200
        assert SocialIdentity.objects.get(subject=identity.subject).user == owner
        assert (
            owner_client.post(
                reverse('oauth-link-exchange'), {'code': link_code}, format='json'
            ).status_code
            == 400
        )

    def test_expired_link_exchange_is_rejected(self):
        user = User.objects.create_user(
            username='link-expired',
            email='link-expired@example.com',
            password='safe-password',
        )
        client = APIClient()
        client.force_authenticate(user=user)
        start = client.post(
            reverse('oauth-link-start', args=['google']),
            {'password': LINK_PASSWORD},
            format='json',
        )
        state = parse_qs(urlparse(start.data['authorization_url']).query)['state'][0]
        identity = ProviderIdentity(
            subject='google-link-expired',
            email=user.email,
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        raw_code = _callback_fragment(callback)['link_code'][0]
        OAuthLinkExchangeCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        response = client.post(reverse('oauth-link-exchange'), {'code': raw_code}, format='json')
        assert response.status_code == 400
        assert not SocialIdentity.objects.exists()

    def test_only_one_identity_per_provider_can_be_linked(self):
        user = User.objects.create_user(
            username='already-linked',
            email='already-linked@example.com',
            password='safe-password',
        )
        SocialIdentity.objects.create(
            user=user,
            provider='google',
            issuer='https://accounts.google.com',
            subject='existing-google-subject',
            email=user.email,
            email_verified=True,
        )
        client = APIClient()
        client.force_authenticate(user=user)
        start = client.post(
            reverse('oauth-link-start', args=['google']),
            {'password': LINK_PASSWORD},
            format='json',
        )
        state = parse_qs(urlparse(start.data['authorization_url']).query)['state'][0]
        identity = ProviderIdentity(
            subject='different-google-subject',
            issuer='https://accounts.google.com',
            email=user.email,
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        link_code = _callback_fragment(callback)['link_code'][0]
        response = client.post(reverse('oauth-link-exchange'), {'code': link_code}, format='json')
        assert response.status_code == 400
        assert response.data['code'] == 'provider_already_linked'
        assert SocialIdentity.objects.filter(user=user, provider='google').count() == 1

    @pytest.mark.parametrize(
        'unsafe_next',
        (
            'https://evil.example/steal',
            '//evil.example/steal',
            '//[',
            '/%2F%5B',
            '/%252F%255B',
            '/\\evil.example/steal',
            '/%5C%5Cevil.example/steal',
            '/%2F%2Fevil.example/steal',
            'javascript:alert(1)',
            '/safe\nunsafe',
        ),
    )
    def test_unsafe_next_path_falls_back_to_profile(self, unsafe_next):
        client = APIClient()
        response = client.get(
            reverse('oauth-start', args=['google']),
            {'next': unsafe_next, 'client_challenge': CLIENT_CHALLENGE},
        )
        assert response.status_code == 302
        assert OAuthLoginAttempt.objects.get().next_path == '/profile'

    def test_start_uses_pkce_and_keeps_raw_state_out_of_database(self):
        client = APIClient()
        response = client.get(
            reverse('oauth-start', args=['google']),
            {'next': '/orders?status=pending', 'client_challenge': CLIENT_CHALLENGE},
        )
        assert response['Cache-Control'] == 'no-store'
        assert response['Referrer-Policy'] == 'no-referrer'
        query = parse_qs(urlparse(response['Location']).query)
        state = query['state'][0]
        attempt = OAuthLoginAttempt.objects.get()
        assert query['code_challenge_method'] == ['S256']
        expected_challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(attempt.code_verifier.encode('ascii')).digest())
            .rstrip(b'=')
            .decode('ascii')
        )
        assert query['code_challenge'] == [expected_challenge]
        assert 'client_secret' not in query
        assert attempt.state_digest == hashlib.sha256(state.encode()).hexdigest()
        assert state not in attempt.state_digest
        assert attempt.next_path == '/orders?status=pending'
        assert attempt.client_challenge == CLIENT_CHALLENGE
        assert CLIENT_VERIFIER not in response['Location']

    @override_settings(SESSION_COOKIE_SECURE=True)
    def test_start_session_cookie_is_http_only_lax_and_secure(self):
        response = APIClient().get(
            reverse('oauth-start', args=['google']),
            {'client_challenge': CLIENT_CHALLENGE},
        )
        cookie = response.cookies[settings.SESSION_COOKIE_NAME]
        assert cookie['httponly'] is True
        assert cookie['samesite'] == 'Lax'
        assert cookie['secure'] is True

    def test_provider_capabilities_and_unconfigured_start(self):
        enabled = APIClient().get(reverse('oauth-providers'))
        assert {item['id'] for item in enabled.data['providers'] if item['enabled']} == {
            'google',
            'github',
            'microsoft',
        }
        with override_settings(OAUTH_PROVIDERS={}):
            disabled = APIClient().get(reverse('oauth-providers'))
            assert not any(item['enabled'] for item in disabled.data['providers'])
            start = APIClient().get(reverse('oauth-start', args=['google']))
        assert 'error=provider_unavailable' in start['Location']

    def test_provider_with_invalid_callback_is_not_advertised(self):
        broken_settings = {provider: values.copy() for provider, values in OAUTH_SETTINGS.items()}
        broken_settings['google']['redirect_uri'] = 'https://evil.example/callback'
        with override_settings(OAUTH_PROVIDERS=broken_settings):
            capabilities = APIClient().get(reverse('oauth-providers'))
            enabled = {item['id'] for item in capabilities.data['providers'] if item['enabled']}
            start = APIClient().get(reverse('oauth-start', args=['google']))
        assert enabled == {'github', 'microsoft'}
        assert 'error=provider_configuration' in start['Location']

    def test_expired_oauth_rows_can_be_purged_without_touching_live_rows(self):
        client = APIClient()
        _start(client, 'google')
        expired_attempt = OAuthLoginAttempt.objects.get()
        expired_attempt.expires_at = timezone.now() - timedelta(seconds=1)
        expired_attempt.save(update_fields=('expires_at',))
        live_attempt = OAuthLoginAttempt.objects.create(
            provider='github',
            state_digest='a' * 64,
            code_verifier='verifier',
            nonce='nonce',
            expires_at=timezone.now() + timedelta(minutes=5),
        )
        user = User.objects.create_user(
            username='cleanup', email='cleanup@example.com', password='safe-password'
        )
        OAuthExchangeCode.objects.create(
            user=user,
            token_digest='b' * 64,
            expires_at=timezone.now() - timedelta(seconds=1),
        )
        OAuthLinkExchangeCode.objects.create(
            linking_user=user,
            provider='google',
            issuer='https://accounts.google.com',
            subject='cleanup-subject',
            token_digest='c' * 64,
            expires_at=timezone.now() - timedelta(seconds=1),
        )
        call_command('purge_expired_oauth', verbosity=0)
        assert not OAuthLoginAttempt.objects.filter(pk=expired_attempt.pk).exists()
        assert OAuthLoginAttempt.objects.filter(pk=live_attempt.pk).exists()
        assert not OAuthExchangeCode.objects.exists()
        assert not OAuthLinkExchangeCode.objects.exists()

    def test_same_subject_from_different_oidc_issuers_is_not_conflated(self):
        first_user = User.objects.create_user(
            username='first-tenant', email='first-tenant@example.com', password='safe-password'
        )
        second_user = User.objects.create_user(
            username='second-tenant', email='second-tenant@example.com', password='safe-password'
        )
        first = resolve_social_user(
            'microsoft',
            ProviderIdentity(
                issuer='https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0',
                subject='pairwise-subject',
                email='first-tenant@example.com',
                email_verified=False,
            ),
            linking_user=first_user,
        )
        second = resolve_social_user(
            'microsoft',
            ProviderIdentity(
                issuer='https://login.microsoftonline.com/22222222-2222-4222-8222-222222222222/v2.0',
                subject='pairwise-subject',
                email='second-tenant@example.com',
                email_verified=False,
            ),
            linking_user=second_user,
        )
        assert first != second
        assert (
            SocialIdentity.objects.filter(provider='microsoft', subject='pairwise-subject').count()
            == 2
        )

    def _login_code(self, client, subject='google-bound', challenge=CLIENT_CHALLENGE):
        state = _start(client, 'google', challenge)
        identity = ProviderIdentity(
            subject=subject,
            issuer='https://accounts.google.com',
            email=f'{subject}@example.com',
            email_verified=True,
        )
        with patch('apps.users.views.exchange_provider_code', return_value=identity):
            callback = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        fragment = _callback_fragment(callback)
        assert fragment['client_challenge'] == [challenge]
        return fragment['code'][0]

    @pytest.mark.parametrize(
        'challenge',
        (
            None,
            '',
            CLIENT_CHALLENGE[:-1],
            CLIENT_CHALLENGE + 'A',
            CLIENT_CHALLENGE[:-1] + '=',
            CLIENT_CHALLENGE[:-1] + '+',
        ),
    )
    def test_login_start_requires_a_client_challenge(self, challenge):
        params = {} if challenge is None else {'client_challenge': challenge}
        response = APIClient().get(reverse('oauth-start', args=['google']), params)
        assert response.status_code == 302
        location = urlparse(response['Location'])
        assert location.path == '/auth/callback'
        assert parse_qs(location.query)['error'] == ['invalid_request']
        assert response['Cache-Control'] == 'no-store'
        assert not OAuthLoginAttempt.objects.exists()

    def test_exchange_code_keeps_the_initiating_challenge(self):
        code = self._login_code(APIClient())
        assert OAuthExchangeCode.objects.get().client_challenge == CLIENT_CHALLENGE
        assert CLIENT_VERIFIER not in code

    def test_login_code_cannot_be_redeemed_by_another_browser(self):
        # The attacker finishes sign-in in their own browser and sends the
        # victim to /auth/callback#code=...; the victim's tab holds a
        # different verifier (or none) and must not be signed in.
        attacker_verifier = base64.urlsafe_b64encode(b'x' * 32).rstrip(b'=').decode('ascii')
        code = self._login_code(APIClient(), challenge=_client_challenge(attacker_verifier))
        victim = _exchange(APIClient(), code, verifier=CLIENT_VERIFIER)
        assert victim.status_code == 400
        assert victim.data['code'] == 'invalid_verifier'
        assert 'access' not in victim.data
        assert OAuthExchangeCode.objects.get().used_at is not None
        # Single use: even the right verifier cannot redeem it afterwards.
        assert _exchange(APIClient(), code, verifier=attacker_verifier).status_code == 400

    @pytest.mark.parametrize(
        'body',
        (
            {},
            {'client_verifier': ''},
            {'client_verifier': 'wrong-verifier'},
            {'client_verifier': CLIENT_VERIFIER + 'A' * 200},
            {'client_verifier': CLIENT_CHALLENGE},
            # Values that are not strings are mismatches too, not field errors
            # that would leave the code redeemable.
            {'client_verifier': None},
            {'client_verifier': True},
            {'client_verifier': [CLIENT_VERIFIER]},
            {'client_verifier': {'verifier': CLIENT_VERIFIER}},
        ),
    )
    def test_missing_or_wrong_verifier_consumes_the_code(self, body):
        client = APIClient()
        code = self._login_code(client)
        response = client.post(reverse('oauth-exchange'), {'code': code, **body}, format='json')
        assert response.status_code == 400
        assert response.data['code'] == 'invalid_verifier'
        assert response['Cache-Control'] == 'no-store'
        retry = _exchange(client, code)
        assert retry.status_code == 400
        assert retry.data['code'] == 'invalid_exchange'

    def test_oauth_sign_in_starts_a_session_with_auth_time(self):
        before = int(timezone.now().timestamp())
        exchange = _exchange(APIClient(), self._login_code(APIClient()))
        assert exchange.status_code == 200
        auth_time = RefreshToken(exchange.data['refresh'])[AUTH_TIME_CLAIM]
        assert before <= auth_time <= int(timezone.now().timestamp())
        assert AccessToken(exchange.data['access'])[AUTH_TIME_CLAIM] == auth_time
        assert exchange.data['user']['has_password'] is False

    def test_attempt_without_challenge_cannot_finish_sign_in(self):
        # Attempts created before browser binding existed carry no challenge.
        client = APIClient()
        state = _start(client, 'google')
        OAuthLoginAttempt.objects.update(client_challenge='')
        with patch('apps.users.views.exchange_provider_code') as provider:
            response = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=invalid_request' in response['Location']
        assert 'code=' not in urlparse(response['Location']).fragment
        provider.assert_not_called()
        assert not OAuthExchangeCode.objects.exists()
        attempt = OAuthLoginAttempt.objects.get()
        assert attempt.code_verifier == attempt.nonce == ''

    def test_identity_unlinked_during_callback_issues_no_login_code(self):
        user = User.objects.create_user('unlinked', 'unlinked@example.com', 'safe-password')
        SocialIdentity.objects.create(
            user=user,
            provider='google',
            issuer='https://accounts.google.com',
            subject='google-unlinked',
            email=user.email,
            email_verified=True,
        )
        identity = ProviderIdentity(
            subject='google-unlinked',
            issuer='https://accounts.google.com',
            email=user.email,
            email_verified=True,
        )

        def resolve_then_unlink(*args, **kwargs):
            resolved = resolve_social_user(*args, **kwargs)
            SocialIdentity.objects.filter(user=user).delete()
            return resolved

        client = APIClient()
        state = _start(client, 'google')
        with (
            patch('apps.users.views.exchange_provider_code', return_value=identity),
            patch('apps.users.views.resolve_social_user', side_effect=resolve_then_unlink),
        ):
            response = client.get(
                reverse('oauth-callback', args=['google']),
                {'state': state, 'code': 'valid-code'},
            )
        assert 'error=expired' in response['Location']
        assert not OAuthExchangeCode.objects.exists()

    def test_link_start_ignores_client_challenge(self):
        user = User.objects.create_user('link-bound', 'link-bound@example.com', LINK_PASSWORD)
        client = APIClient()
        client.force_authenticate(user)
        response = client.post(
            reverse('oauth-link-start', args=['google']),
            {'password': LINK_PASSWORD, 'client_challenge': CLIENT_CHALLENGE},
            format='json',
        )
        assert response.status_code == 200
        assert OAuthLoginAttempt.objects.get().client_challenge == ''


def _oidc_claims(**overrides):
    claims = {
        'iss': 'https://accounts.google.com',
        'aud': 'google-client',
        'exp': int(time.time()) + 300,
        'iat': int(time.time()),
        'sub': 'google-subject',
        'nonce': 'expected-nonce',
        'email': 'verified@example.com',
    }
    claims.update(overrides)
    return claims


def test_oidc_claims_require_verified_signature_audience_issuer_and_nonce():
    claims = _oidc_claims()
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)) as decode,
    ):
        verified = _verified_oidc_claims(
            'google', {'client_id': 'google-client'}, 'signed-id-token', 'expected-nonce'
        )
    assert verified['sub'] == 'google-subject'
    assert decode.call_args.kwargs['algorithms'] == ['RS256']


@pytest.mark.parametrize(
    'overrides',
    (
        {'nonce': 'attacker-nonce'},
        {'aud': 'another-client'},
        {'iss': 'https://attacker.example'},
        {'exp': 1},
        {'iat': None},
    ),
)
def test_oidc_invalid_security_claims_are_rejected(overrides):
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch(
            'apps.users.oauth.jwt.decode',
            return_value=SimpleNamespace(claims=_oidc_claims(**overrides)),
        ),
    ):
        with pytest.raises(OAuthError) as error:
            _verified_oidc_claims(
                'google', {'client_id': 'google-client'}, 'signed-id-token', 'expected-nonce'
            )
    assert error.value.code == 'invalid_token'


def test_microsoft_common_tenant_requires_signed_tenant_id():
    claims = _oidc_claims(
        iss='https://login.microsoftonline.com/tenant-id/v2.0',
        aud='microsoft-client',
    )
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)),
    ):
        with pytest.raises(OAuthError):
            _verified_oidc_claims(
                'microsoft',
                {'client_id': 'microsoft-client', 'tenant': 'common'},
                'signed-id-token',
                'expected-nonce',
            )


def test_microsoft_common_tenant_accepts_matching_signed_issuer():
    tenant_id = '11111111-1111-4111-8111-111111111111'
    claims = _oidc_claims(
        iss=f'https://login.microsoftonline.com/{tenant_id}/v2.0',
        tid=tenant_id,
        aud='microsoft-client',
    )
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)),
    ):
        verified = _verified_oidc_claims(
            'microsoft',
            {'client_id': 'microsoft-client', 'tenant': 'common'},
            'signed-id-token',
            'expected-nonce',
        )
    assert verified['tid'] == tenant_id


@pytest.mark.parametrize(
    ('tenant', 'tenant_id'),
    (
        ('organizations', '9188040d-6c67-4c5b-b112-36a304b66dad'),
        ('consumers', '11111111-1111-4111-8111-111111111111'),
    ),
)
def test_microsoft_tenant_alias_rejects_wrong_account_type(tenant, tenant_id):
    claims = _oidc_claims(
        iss=f'https://login.microsoftonline.com/{tenant_id}/v2.0',
        tid=tenant_id,
        aud='microsoft-client',
    )
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)),
        pytest.raises(OAuthError) as error,
    ):
        _verified_oidc_claims(
            'microsoft',
            {'client_id': 'microsoft-client', 'tenant': tenant},
            'signed-id-token',
            'expected-nonce',
        )
    assert error.value.code == 'invalid_token'


def test_oidc_multiple_audiences_require_authorized_party():
    claims = _oidc_claims(aud=['google-client', 'another-audience'])
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)),
        pytest.raises(OAuthError) as error,
    ):
        _verified_oidc_claims(
            'google', {'client_id': 'google-client'}, 'signed-id-token', 'expected-nonce'
        )
    assert error.value.code == 'invalid_token'


@pytest.mark.parametrize(
    'claims',
    (
        _oidc_claims(azp='attacker-client'),
        _oidc_claims(sub=[]),
        _oidc_claims(sub=''),
    ),
)
def test_oidc_rejects_invalid_subject_or_authorized_party(claims):
    with (
        patch('apps.users.oauth._fetch_json', return_value={'keys': []}),
        patch('apps.users.oauth.KeySet.import_key_set', return_value=object()),
        patch('apps.users.oauth.jwt.decode', return_value=SimpleNamespace(claims=claims)),
        pytest.raises(OAuthError),
    ):
        _verified_oidc_claims(
            'google', {'client_id': 'google-client'}, 'id-token', 'expected-nonce'
        )


def test_oidc_signature_is_verified_against_real_public_keys():
    trusted = RSAKey.generate_key(parameters={'kid': 'provider-key'})
    attacker = RSAKey.generate_key(parameters={'kid': 'provider-key'})
    jwks = {'keys': [trusted.as_dict()]}
    header = {'alg': 'RS256', 'kid': 'provider-key'}
    with patch('apps.users.oauth._fetch_json', return_value=jwks):
        valid = jwt.encode(header, _oidc_claims(), trusted)
        assert (
            _verified_oidc_claims(
                'google', {'client_id': 'google-client'}, valid, 'expected-nonce'
            )['sub']
            == 'google-subject'
        )
        forged = jwt.encode(header, _oidc_claims(), attacker)
        with pytest.raises(OAuthError):
            _verified_oidc_claims(
                'google', {'client_id': 'google-client'}, forged, 'expected-nonce'
            )


@pytest.mark.django_db
@pytest.mark.parametrize('endpoint', ('oauth-exchange', 'oauth-link-exchange'))
@pytest.mark.parametrize('body', ([], {}, {'code': ''}, {'code': 'x' * 129}))
def test_malformed_exchange_requests_are_rejected(endpoint, body):
    client = APIClient()
    if endpoint == 'oauth-link-exchange':
        user = User.objects.create_user('link-user', 'link-user@example.test', 'password')
        client.force_authenticate(user)
    response = client.post(reverse(endpoint), body, format='json')
    assert response.status_code == 400
    assert response['Cache-Control'] == 'no-store'


@pytest.mark.django_db
@pytest.mark.parametrize('endpoint', ('oauth-start', 'oauth-callback'))
def test_throttled_browser_oauth_redirects_to_a_readable_error(endpoint):
    with (
        patch('rest_framework.throttling.ScopedRateThrottle.allow_request', return_value=False),
        patch('rest_framework.throttling.ScopedRateThrottle.wait', return_value=60),
    ):
        response = APIClient().get(reverse(endpoint, args=['google']))
    assert response.status_code == 302
    assert 'error=rate_limited' in response['Location']
    assert response['Cache-Control'] == 'no-store'
