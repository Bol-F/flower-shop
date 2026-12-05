"""Session tokens that remember when the user last proved their identity."""

from datetime import timedelta

from django.conf import settings
from django.utils import timezone
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.utils import datetime_from_epoch, get_md5_hash_password

# Unix seconds of the password login or OAuth sign-in that started the session.
# Refresh rotation copies it unchanged; unlike ``iat`` it never moves forward.
AUTH_TIME_CLAIM = 'auth_time'


class SessionRefreshToken(RefreshToken):
    def __init__(self, token=None, verify=True):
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

    def set_exp(self, claim='exp', from_time=None, lifetime=None):
        super().set_exp(claim, from_time, lifetime)
        legacy_exp = getattr(self, '_legacy_session_exp', None)
        if claim == 'exp' and legacy_exp is not None:
            self.payload[claim] = min(self.payload[claim], legacy_exp)

    @classmethod
    def for_user(cls, user, *, auth_time: int | None = None):
        # Mirrors simplejwt's RefreshToken.for_user, but adds the session claim
        # before the outstanding-token row records the issued token text.
        token = cls()
        token[api_settings.USER_ID_CLAIM] = str(getattr(user, api_settings.USER_ID_FIELD))
        if api_settings.CHECK_REVOKE_TOKEN:
            token[api_settings.REVOKE_TOKEN_CLAIM] = get_md5_hash_password(user.password)
        token[AUTH_TIME_CLAIM] = (
            int(auth_time) if auth_time is not None else int(token.current_time.timestamp())
        )
        OutstandingToken.objects.create(
            user=user,
            jti=token[api_settings.JTI_CLAIM],
            token=str(token),
            created_at=token.current_time,
            expires_at=datetime_from_epoch(token['exp']),
        )
        return token


def issue_token_pair(user, *, auth_time: int | None = None) -> dict[str, str]:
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


def recently_authenticated(token) -> bool:
    auth_time = token_auth_time(token)
    if auth_time is None:
        return False
    max_age = getattr(settings, 'OAUTH_LINK_REAUTH_SECONDS', 600)
    return timezone.now().timestamp() - auth_time <= max_age
