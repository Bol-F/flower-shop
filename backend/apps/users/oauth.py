import base64
import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import unquote, urlencode, urlparse

import requests
from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from joserfc.jwt import JWTClaimsRegistry

from .models import OAuthLoginAttempt, SocialIdentity, User
from .oauth_config import (
    MICROSOFT_TENANT_ALIASES,
    MICROSOFT_TENANT_ID_RE,
    normalize_microsoft_tenant,
    valid_microsoft_tenant,
)


class OAuthError(Exception):
    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


@dataclass(frozen=True)
class ProviderIdentity:
    subject: str
    email: str
    email_verified: bool
    issuer: str = ''
    username: str = ''
    first_name: str = ''
    last_name: str = ''


PROVIDER_ENDPOINTS = {
    'google': {
        'authorize': 'https://accounts.google.com/o/oauth2/v2/auth',
        'token': 'https://oauth2.googleapis.com/token',
        'jwks': 'https://www.googleapis.com/oauth2/v3/certs',
        'scope': 'openid profile email',
    },
    'github': {
        'authorize': 'https://github.com/login/oauth/authorize',
        'token': 'https://github.com/login/oauth/access_token',
        'scope': 'read:user user:email',
    },
    'microsoft': {
        'scope': 'openid profile email',
    },
}

GOOGLE_ISSUER = 'https://accounts.google.com'
GITHUB_ISSUER = 'https://github.com'
MICROSOFT_CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad'
# base64url(SHA-256(verifier)) without padding, created by the browser tab.
CLIENT_CHALLENGE_RE = re.compile(r'[A-Za-z0-9_-]{43}')
MAX_CLIENT_VERIFIER_LENGTH = 128


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def _pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode('ascii')).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')


def valid_client_challenge(value) -> bool:
    return isinstance(value, str) and CLIENT_CHALLENGE_RE.fullmatch(value) is not None


def client_verifier_matches(verifier, challenge: str) -> bool:
    """Prove the exchange comes from the browser tab that started sign-in."""

    if (
        not valid_client_challenge(challenge)
        or not isinstance(verifier, str)
        or not verifier
        or len(verifier) > MAX_CLIENT_VERIFIER_LENGTH
    ):
        return False
    digest = hashlib.sha256(verifier.encode('utf-8')).digest()
    computed = base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')
    return hmac.compare_digest(computed, challenge)


def provider_config(provider: str) -> dict:
    if provider not in PROVIDER_ENDPOINTS:
        raise OAuthError('unsupported_provider', 'Unsupported sign-in provider.')
    config = {
        key: str(value or '').strip()
        for key, value in settings.OAUTH_PROVIDERS.get(provider, {}).items()
    }
    if not config.get('client_id') or not config.get('client_secret'):
        raise OAuthError(
            'provider_unavailable',
            f'{provider.title()} sign-in is not configured.',
        )
    try:
        redirect_uri = urlparse(config.get('redirect_uri', ''))
        _ = redirect_uri.port
        invalid_redirect = (
            redirect_uri.scheme not in {'http', 'https'}
            or not redirect_uri.hostname
            or redirect_uri.username is not None
            or redirect_uri.password is not None
            or redirect_uri.path != f'/api/auth/oauth/{provider}/callback/'
            or redirect_uri.params
            or redirect_uri.query
            or redirect_uri.fragment
        )
    except (TypeError, ValueError):
        invalid_redirect = True
    if invalid_redirect:
        raise OAuthError(
            'provider_configuration',
            f'{provider.title()} sign-in has an invalid callback configuration.',
        )
    if provider == 'microsoft':
        _microsoft_tenant(config)
    return config


def _microsoft_tenant(config: dict) -> str:
    tenant = normalize_microsoft_tenant(config.get('tenant'))
    if not valid_microsoft_tenant(tenant):
        raise OAuthError(
            'provider_configuration',
            'Microsoft sign-in has an invalid tenant configuration.',
        )
    return tenant


def configured_providers() -> list[str]:
    configured = []
    for provider in PROVIDER_ENDPOINTS:
        try:
            provider_config(provider)
        except OAuthError:
            continue
        configured.append(provider)
    return configured


def safe_next_path(value: str | None, default: str = '/profile') -> str:
    value = (value or '').strip()
    if not value or len(value) > 500:
        return default
    decoded = value
    for _ in range(2):
        decoded = unquote(decoded)
    try:
        parsed = urlparse(decoded)
    except ValueError:
        return default
    if (
        not decoded.startswith('/')
        or decoded.startswith('//')
        or '\\' in decoded
        or any(ord(character) < 32 or ord(character) == 127 for character in decoded)
        or parsed.scheme
        or parsed.netloc
    ):
        return default
    return value


@transaction.atomic
def create_login_attempt(
    provider: str,
    *,
    next_path: str = '',
    linking_user=None,
    client_challenge: str | None = None,
):
    config = provider_config(provider)
    if linking_user is not None:
        current_user = User.objects.select_for_update().get(pk=linking_user.pk)
        if not current_user.is_active or current_user.password != linking_user.password:
            raise OAuthError('session_expired', 'Please sign in again before linking an account.')
        linking_user = current_user
        # Link codes are bound to the authenticated user instead.
        client_challenge = ''
    elif not valid_client_challenge(client_challenge):
        # Without a browser-held verifier, the login code could be redeemed by
        # any browser the attacker sends it to (login CSRF).
        raise OAuthError(
            'invalid_request',
            'This sign-in request could not be verified. Please start sign-in again.',
        )
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    nonce = secrets.token_urlsafe(32)
    attempt = OAuthLoginAttempt.objects.create(
        provider=provider,
        state_digest=_sha256(state),
        code_verifier=verifier,
        nonce=nonce,
        next_path=safe_next_path(next_path),
        linking_user=linking_user,
        client_challenge=client_challenge,
        expires_at=timezone.now() + timedelta(seconds=settings.OAUTH_ATTEMPT_TTL_SECONDS),
    )
    return attempt, state, _authorization_url(provider, config, state, verifier, nonce)


def _authorization_url(provider: str, config: dict, state: str, verifier: str, nonce: str) -> str:
    common = {
        'client_id': config['client_id'],
        'redirect_uri': config['redirect_uri'],
        'response_type': 'code',
        'scope': PROVIDER_ENDPOINTS[provider]['scope'],
        'state': state,
        'code_challenge': _pkce_challenge(verifier),
        'code_challenge_method': 'S256',
    }
    if provider == 'google':
        common.update({'nonce': nonce, 'prompt': 'select_account'})
        endpoint = PROVIDER_ENDPOINTS[provider]['authorize']
    elif provider == 'microsoft':
        common.update({'nonce': nonce, 'prompt': 'select_account'})
        tenant = _microsoft_tenant(config)
        endpoint = f'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize'
    else:
        common['allow_signup'] = 'true'
        endpoint = PROVIDER_ENDPOINTS[provider]['authorize']
    return f'{endpoint}?{urlencode(common)}'


@transaction.atomic
def consume_login_attempt(
    provider: str,
    state: str,
    *,
    anonymous_attempt_id: int | None = None,
) -> OAuthLoginAttempt:
    state_digest = _sha256(state or '')
    # Lock only the attempt. Eager-loading its optional linking_user introduces
    # an outer join that PostgreSQL cannot lock for anonymous sign-in attempts.
    attempt = (
        OAuthLoginAttempt.objects.select_for_update()
        .filter(provider=provider, state_digest=state_digest)
        .first()
    )
    if attempt is None or not hmac.compare_digest(attempt.state_digest, state_digest):
        raise OAuthError('invalid_state', 'The sign-in request could not be verified.')
    if attempt.linking_user_id is None and attempt.id != anonymous_attempt_id:
        raise OAuthError('invalid_state', 'The sign-in request could not be verified.')
    if attempt.used_at is not None:
        raise OAuthError('already_used', 'This sign-in request has already been used.')
    if attempt.expires_at <= timezone.now():
        raise OAuthError('expired', 'This sign-in request has expired. Please try again.')
    attempt.used_at = timezone.now()
    attempt.save(update_fields=('used_at',))
    return attempt


def exchange_provider_code(
    provider: str, code: str, attempt: OAuthLoginAttempt
) -> ProviderIdentity:
    config = provider_config(provider)
    token = _token_exchange(provider, config, code, attempt.code_verifier)
    if provider == 'github':
        return _github_identity(token)
    id_token = token.get('id_token')
    if not isinstance(id_token, str) or not id_token:
        raise OAuthError('invalid_token', 'The identity provider did not return an ID token.')
    claims = _verified_oidc_claims(provider, config, id_token, attempt.nonce)
    if provider == 'google':
        return ProviderIdentity(
            subject=str(claims['sub']),
            email=str(claims.get('email') or '').strip().lower(),
            email_verified=claims.get('email_verified') is True,
            issuer=GOOGLE_ISSUER,
            username=str(claims.get('name') or ''),
            first_name=str(claims.get('given_name') or ''),
            last_name=str(claims.get('family_name') or ''),
        )
    # Microsoft documents email/preferred_username as mutable and not suitable
    # for identity or automatic account linking. The signed sub claim is the key.
    email = str(claims.get('email') or claims.get('preferred_username') or '').strip().lower()
    return ProviderIdentity(
        subject=str(claims['sub']),
        email=email if '@' in email else '',
        email_verified=False,
        issuer=str(claims['iss']),
        username=str(claims.get('name') or ''),
        first_name=str(claims.get('given_name') or ''),
        last_name=str(claims.get('family_name') or ''),
    )


def _token_exchange(provider: str, config: dict, code: str, verifier: str) -> dict:
    if not code:
        raise OAuthError('missing_code', 'The identity provider did not return a code.')
    if provider == 'microsoft':
        tenant = _microsoft_tenant(config)
        endpoint = f'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token'
    else:
        endpoint = PROVIDER_ENDPOINTS[provider]['token']
    headers = {'Accept': 'application/json'}
    payload = {
        'client_id': config['client_id'],
        'client_secret': config['client_secret'],
        'code': code,
        'redirect_uri': config['redirect_uri'],
        'grant_type': 'authorization_code',
        'code_verifier': verifier,
    }
    try:
        response = requests.post(
            endpoint,
            data=payload,
            headers=headers,
            timeout=settings.OAUTH_HTTP_TIMEOUT_SECONDS,
        )
        data = response.json()
    except (requests.RequestException, ValueError) as exc:
        raise OAuthError('provider_error', 'The identity provider could not be reached.') from exc
    if not isinstance(data, dict):
        raise OAuthError('provider_rejected', 'The identity provider returned an invalid response.')
    access_token = data.get('access_token')
    token_type = data.get('token_type')
    if (
        not response.ok
        or data.get('error')
        or not isinstance(access_token, str)
        or not access_token
        or (token_type is not None and str(token_type).lower() != 'bearer')
    ):
        raise OAuthError('provider_rejected', 'The identity provider rejected the sign-in request.')
    return data


def _fetch_json(url: str, *, token: str = '') -> dict | list:
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    try:
        response = requests.get(url, headers=headers, timeout=settings.OAUTH_HTTP_TIMEOUT_SECONDS)
        data = response.json()
    except (requests.RequestException, ValueError) as exc:
        raise OAuthError('provider_error', 'The identity provider could not be reached.') from exc
    if not response.ok:
        raise OAuthError('provider_rejected', 'The identity provider rejected the profile request.')
    return data


def _verified_oidc_claims(provider: str, config: dict, id_token: str, nonce: str):
    if provider == 'google':
        jwks_url = PROVIDER_ENDPOINTS['google']['jwks']
    else:
        jwks_url = 'https://login.microsoftonline.com/common/discovery/v2.0/keys'
    jwks = _fetch_json(jwks_url)
    try:
        token = jwt.decode(
            id_token,
            KeySet.import_key_set(jwks),
            algorithms=['RS256'],
        )
        claims = token.claims
    except (JoseError, ValueError, TypeError, KeyError) as exc:
        raise OAuthError('invalid_token', 'The identity token could not be verified.') from exc

    if provider == 'google':
        valid_issuers = ['https://accounts.google.com', 'accounts.google.com']
    else:
        tenant = _microsoft_tenant(config)
        tenant_id = str(claims.get('tid') or '').strip().lower()
        if not MICROSOFT_TENANT_ID_RE.fullmatch(tenant_id):
            raise OAuthError('invalid_token', 'The identity token issuer is not trusted.')
        if tenant == 'organizations' and tenant_id == MICROSOFT_CONSUMER_TENANT_ID:
            raise OAuthError('invalid_token', 'The identity token issuer is not trusted.')
        if tenant == 'consumers' and tenant_id != MICROSOFT_CONSUMER_TENANT_ID:
            raise OAuthError('invalid_token', 'The identity token issuer is not trusted.')
        if tenant not in MICROSOFT_TENANT_ALIASES and tenant_id != tenant:
            raise OAuthError('invalid_token', 'The identity token issuer is not trusted.')
        valid_issuers = [f'https://login.microsoftonline.com/{tenant_id}/v2.0']
    if not valid_issuers:
        raise OAuthError('invalid_token', 'The identity token issuer is not trusted.')
    try:
        JWTClaimsRegistry(
            leeway=60,
            iss={'essential': True, 'values': valid_issuers},
            aud={'essential': True, 'value': config['client_id']},
            exp={'essential': True},
            iat={'essential': True},
            sub={'essential': True},
            nonce={'essential': True, 'value': nonce},
        ).validate(claims)
    except (JoseError, ValueError, TypeError, KeyError) as exc:
        raise OAuthError(
            'invalid_token', 'The identity token claims could not be verified.'
        ) from exc
    audience = claims.get('aud')
    subject = claims.get('sub')
    if not isinstance(subject, str) or not subject.strip() or len(subject) > 255:
        raise OAuthError('invalid_token', 'The identity token has an invalid subject.')
    authorized_party = claims.get('azp')
    if authorized_party is not None and authorized_party != config['client_id']:
        raise OAuthError('invalid_token', 'The identity token claims could not be verified.')
    if isinstance(audience, (list, tuple)) and len(audience) > 1 and not authorized_party:
        raise OAuthError('invalid_token', 'The identity token claims could not be verified.')
    return claims


def _github_identity(token: dict) -> ProviderIdentity:
    access_token = str(token['access_token'])
    profile = _fetch_json('https://api.github.com/user', token=access_token)
    emails = _fetch_json('https://api.github.com/user/emails', token=access_token)
    if not isinstance(profile, dict) or not isinstance(emails, list):
        raise OAuthError('invalid_profile', 'GitHub returned an invalid profile.')
    verified = [
        item
        for item in emails
        if isinstance(item, dict) and item.get('verified') and item.get('email')
    ]
    primary = next((item for item in verified if item.get('primary')), None)
    selected = primary or (verified[0] if verified else None)
    email = str(selected.get('email')).strip().lower() if selected else ''
    full_name = str(profile.get('name') or '').strip()
    first_name, _, last_name = full_name.partition(' ')
    return ProviderIdentity(
        subject=str(profile.get('id') or ''),
        email=email,
        email_verified=bool(selected),
        issuer=GITHUB_ISSUER,
        username=str(profile.get('login') or full_name),
        first_name=first_name,
        last_name=last_name,
    )


def _unique_username(identity: ProviderIdentity) -> str:
    source = identity.username or identity.email.partition('@')[0] or 'flower-friend'
    base = re.sub(r'[^\w.@+-]', '-', source.lower()).strip('-')[:130] or 'flower-friend'
    candidate = base
    for suffix in range(1, 10000):
        if not User.objects.filter(username__iexact=candidate).exists():
            return candidate
        candidate = f'{base[: 140 - len(str(suffix))]}-{suffix}'
    return f'flower-friend-{secrets.token_hex(6)}'


@transaction.atomic
def resolve_social_user(provider: str, identity: ProviderIdentity, *, linking_user=None) -> User:
    if not identity.subject:
        raise OAuthError('invalid_profile', 'The provider profile has no stable identifier.')
    if len(identity.subject) > 255 or len(identity.issuer) > 255 or len(identity.email) > 254:
        raise OAuthError('invalid_profile', 'The provider profile contains invalid identity data.')
    candidates = SocialIdentity.objects.filter(provider=provider, subject=identity.subject)
    # Lock accounts before their identities, the order unlink, refresh and
    # password changes use. Locking an identity first could deadlock them.
    owner_ids = set(candidates.values_list('user_id', flat=True))
    if linking_user is not None:
        owner_ids.add(linking_user.pk)
    locked_users = {
        user.pk: user
        for user in User.objects.select_for_update().filter(pk__in=owner_ids).order_by('pk')
    }
    identities = candidates.select_for_update()
    existing_identity = identities.filter(issuer=identity.issuer).first()
    if existing_identity is None and identity.issuer:
        # A blank legacy issuer is ambiguous. It may only be upgraded while
        # that exact local user is already authenticated.
        legacy_identity = identities.filter(issuer='').first()
        if legacy_identity:
            if linking_user and legacy_identity.user_id == linking_user.id:
                existing_identity = legacy_identity
            else:
                raise OAuthError(
                    'legacy_identity_requires_link',
                    'Sign in with your existing account, then reconnect this provider in Profile.',
                )
    if existing_identity:
        if linking_user and existing_identity.user_id != linking_user.id:
            raise OAuthError('identity_in_use', 'This provider account is linked elsewhere.')
        owner = locked_users.get(existing_identity.user_id)
        if owner is None:
            # The identity was unlinked and relinked to another account after
            # the owners were locked. Nothing was changed; the user can retry.
            raise OAuthError('expired', 'This sign-in request has expired. Please try again.')
        if not owner.is_active:
            raise OAuthError('account_inactive', 'This account is not available.')
        existing_identity.issuer = identity.issuer
        existing_identity.email = identity.email
        existing_identity.email_verified = identity.email_verified
        existing_identity.save(update_fields=('issuer', 'email', 'email_verified', 'updated_at'))
        owner.last_login = timezone.now()
        owner.save(update_fields=('last_login',))
        return owner

    user = linking_user
    if user is not None and not user.is_active:
        raise OAuthError('account_inactive', 'This account is not available.')
    if user is None:
        if not identity.email:
            raise OAuthError(
                'email_required',
                'A usable email address is required to create an account.',
            )
        # Check verification before collisions so an unverified provider email
        # cannot be used to probe which addresses have local accounts.
        if not identity.email_verified:
            raise OAuthError(
                'verified_email_required',
                'Sign in with email first, then connect this provider in Profile.',
            )
        if User.objects.filter(email__iexact=identity.email).exists():
            raise OAuthError(
                'account_exists',
                'Sign in with your existing account, then connect this provider in Profile.',
            )
        user = User(
            email=identity.email,
            username=_unique_username(identity),
            first_name=identity.first_name[:150],
            last_name=identity.last_name[:150],
        )
        user.set_unusable_password()
        user.save()

    # Serialize links for this local account and keep the UI/model contract to
    # one identity per provider. Existing matching identities returned above.
    user = User.objects.select_for_update().get(pk=user.pk)
    if SocialIdentity.objects.filter(user=user, provider=provider).exists():
        raise OAuthError(
            'provider_already_linked',
            f'{provider.title()} is already connected to this account.',
        )

    try:
        SocialIdentity.objects.create(
            user=user,
            provider=provider,
            issuer=identity.issuer,
            subject=identity.subject,
            email=identity.email,
            email_verified=identity.email_verified,
        )
    except IntegrityError as exc:
        raise OAuthError('identity_in_use', 'This provider account is linked elsewhere.') from exc
    user.last_login = timezone.now()
    user.save(update_fields=('last_login',))
    return user
