"""Session tokens that remember when the user last proved their identity.

Every sign-in (password login, OAuth exchange, and the fresh pair issued after
a password change or a removed sign-in method) starts a session with a random
session id, the ``sid`` claim. Refresh rotation keeps it, and access tokens
copy it from their refresh token. An ``AuthSession`` row per sid lets one
session, or every session of an account, end immediately, access tokens
included (see ``apps.users.authentication``).

Tokens issued before session ids existed carry no sid. They stay valid until
they expire unless the account signs out everywhere (``User.sessions_revoked_at``),
and rotating one starts a session id for its successors.
"""

import re
import secrets
from datetime import datetime, timedelta
from datetime import timezone as dt_timezone

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from django.utils.translation import gettext_lazy
from rest_framework_simplejwt.exceptions import AuthenticationFailed
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken, Token
from rest_framework_simplejwt.utils import datetime_from_epoch, get_md5_hash_password

from .models import AuthSession, User

# Unix seconds of the password login or OAuth sign-in that started the session.
# Refresh rotation copies it unchanged; unlike ``iat`` it never moves forward.
AUTH_TIME_CLAIM = 'auth_time'
# Random 32-hex id shared by every token of one signed-in session.
SESSION_ID_CLAIM = 'sid'
SESSION_ID_RE = re.compile(r'[0-9a-f]{32}')


class SessionRevoked(AuthenticationFailed):
    default_detail = gettext_lazy('This sign-in session has ended. Please sign in again.')
    default_code = 'session_revoked'


def new_session_id() -> str:
    return secrets.token_hex(16)


def token_session_id(token) -> str | None:
    """Return the signed session id, or None for tokens issued without one.

    A sid claim that is present but malformed is never treated as a legacy
    token: it raises ``SessionRevoked``.
    """

    if token is None or not hasattr(token, 'get'):
        return None
    value = token.get(SESSION_ID_CLAIM)
    if value is None:
        return None
    if not isinstance(value, str) or SESSION_ID_RE.fullmatch(value) is None:
        raise SessionRevoked()
    return value


def issued_before_sessions_revoked(token, user) -> bool:
    """For tokens without a sid: was the token issued before the last revoke-all?"""

    revoked_at = getattr(user, 'sessions_revoked_at', None)
    if revoked_at is None:
        return False
    issued_at = token.get('iat')
    if isinstance(issued_at, bool) or not isinstance(issued_at, (int, float)):
        return True
    # ``iat`` has whole seconds: a token from the same second as the
    # revocation counts as earlier. That is safe because no sid-less token is
    # issued any more (rotating one starts a session), so none can postdate
    # a revoke-all.
    return issued_at < revoked_at.timestamp()


def require_current_session(token, user) -> None:
    """Raise ``SessionRevoked`` unless ``token``'s session is still active.

    Authentication checks the session before the view runs. A revocation that
    commits after that check, while the view waits for the account lock,
    would go unnoticed, and a view that then issues tokens or changes sign-in
    methods would outlive "sign out everywhere". Views call this after taking
    the account lock, which every revocation also holds, passing the user row
    they locked. Requests authenticated without a token (tests that force
    authentication) carry no session to check.
    """

    if token is None or not hasattr(token, 'get'):
        return
    session_id = token_session_id(token)
    if session_id is None:
        if issued_before_sessions_revoked(token, user):
            raise SessionRevoked()
    elif not AuthSession.active_for(session_id).filter(user=user).exists():
        raise SessionRevoked()


def _session_expiry(token) -> datetime:
    """Latest time any token of this session can still be accepted."""

    ends = token['exp']
    auth_time = token_auth_time(token)
    if auth_time is not None:
        # Refresh stops at the session cap; the last access token outlives it.
        ends = max(ends, auth_time + int(session_max_age().total_seconds()))
    return datetime.fromtimestamp(ends, tz=dt_timezone.utc) + api_settings.ACCESS_TOKEN_LIFETIME


def start_session(token, user) -> AuthSession:
    """Give ``token`` a new session id and record the session.

    Must run inside a transaction. Locks the account row first (a no-op for
    callers that already hold it), the account -> credentials order every
    revocation uses. Foreign keys are checked at commit on PostgreSQL, so the
    session insert alone would not take that lock before the prune below
    locks this account's other session rows.
    """

    User.objects.select_for_update().filter(pk=user.pk).values_list('pk', flat=True).first()
    token[SESSION_ID_CLAIM] = new_session_id()
    session = AuthSession.objects.create(
        sid=token[SESSION_ID_CLAIM],
        user=user,
        expires_at=_session_expiry(token),
    )
    # Rows only matter while a token can use them; drop this account's
    # finished sessions so the table follows the number of live sessions.
    AuthSession.prune_expired(user=user)
    return session


class SessionRefreshToken(RefreshToken):
    def __init__(self, token=None, verify=True, *, check_blacklist=True):
        # Refresh checks the blacklist itself, under the account lock, to tell
        # a rotated token apart from a revoked one.
        self._check_blacklist_on_verify = check_blacklist
        super().__init__(token, verify)
        # Sessions issued before auth_time existed cannot be capped by age, so
        # rotating one must not renew its lifetime: its successors keep the
        # original expiry and the session ends at most one refresh lifetime
        # after deploy.
        self._legacy_session_exp = (
            self.payload.get('exp')
            if token is not None and AUTH_TIME_CLAIM not in self.payload
            else None
        )

    def verify(self, *args, **kwargs):
        if getattr(self, '_check_blacklist_on_verify', True):
            return super().verify(*args, **kwargs)
        # The signature and expiry were verified while decoding; check the
        # remaining claims (exp, jti, token type) but not the blacklist.
        return Token.verify(self)

    def set_exp(self, claim='exp', from_time=None, lifetime=None):
        super().set_exp(claim, from_time, lifetime)
        legacy_exp = getattr(self, '_legacy_session_exp', None)
        if claim == 'exp' and legacy_exp is not None:
            self.payload[claim] = min(self.payload[claim], legacy_exp)

    @classmethod
    def for_user(cls, user, *, auth_time: int | None = None):
        # Mirrors simplejwt's RefreshToken.for_user, but adds the session
        # claims before the outstanding-token row records the issued token text.
        token = cls()
        token[api_settings.USER_ID_CLAIM] = str(getattr(user, api_settings.USER_ID_FIELD))
        if api_settings.CHECK_REVOKE_TOKEN:
            token[api_settings.REVOKE_TOKEN_CLAIM] = get_md5_hash_password(user.password)
        token[AUTH_TIME_CLAIM] = (
            int(auth_time) if auth_time is not None else int(token.current_time.timestamp())
        )
        with transaction.atomic():
            start_session(token, user)
            OutstandingToken.objects.create(
                user=user,
                jti=token[api_settings.JTI_CLAIM],
                token=str(token),
                created_at=token.current_time,
                expires_at=datetime_from_epoch(token['exp']),
            )
        return token


def issue_token_pair(user, *, auth_time: int | None = None) -> dict[str, str]:
    """Start a new session (new sid) and return its first token pair."""

    refresh = SessionRefreshToken.for_user(user, auth_time=auth_time)
    return {'access': str(refresh.access_token), 'refresh': str(refresh)}


def token_auth_time(token) -> int | None:
    """Return the signed auth_time claim, or None for tokens issued without it."""

    if token is None or not hasattr(token, 'get'):
        return None
    value = token.get(AUTH_TIME_CLAIM)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def session_max_age() -> timedelta:
    return timedelta(days=getattr(settings, 'AUTH_SESSION_MAX_AGE_DAYS', 30))


def session_age_exceeded(auth_time: int) -> bool:
    return timezone.now().timestamp() - auth_time > session_max_age().total_seconds()


def refresh_reuse_grace() -> timedelta:
    return timedelta(seconds=getattr(settings, 'REFRESH_TOKEN_REUSE_GRACE_SECONDS', 30))


def recently_authenticated(token) -> bool:
    auth_time = token_auth_time(token)
    if auth_time is None:
        return False
    max_age = getattr(settings, 'OAUTH_LINK_REAUTH_SECONDS', 600)
    return timezone.now().timestamp() - auth_time <= max_age
