"""JWT authentication that ends revoked sessions immediately.

simplejwt accepts an access token until it expires. This class also rejects
the access tokens of a session that was signed out, ended by "sign out
everywhere", or ended by refresh-token reuse, with 401 ``session_revoked``.

The session check is folded into the user lookup simplejwt already performs:
one query per authenticated request, as before.
"""

from django.db.models import Exists, OuterRef
from django.utils.translation import gettext_lazy as _
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.exceptions import AuthenticationFailed, InvalidToken
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.utils import get_md5_hash_password

from .models import AuthSession
from .tokens import SessionRevoked, issued_before_sessions_revoked, token_session_id

SESSION_ACTIVE_ANNOTATION = '_auth_session_active'


class SessionJWTAuthentication(JWTAuthentication):
    def get_user(self, validated_token):
        try:
            user_id = validated_token[api_settings.USER_ID_CLAIM]
        except KeyError as exc:
            raise InvalidToken(_('Token contained no recognizable user identification')) from exc
        session_id = token_session_id(validated_token)

        queryset = self.user_model.objects.filter(**{api_settings.USER_ID_FIELD: user_id})
        if session_id is not None:
            queryset = queryset.annotate(
                **{
                    SESSION_ACTIVE_ANNOTATION: Exists(
                        AuthSession.active_for(session_id).filter(user=OuterRef('pk'))
                    )
                }
            )
        try:
            user = queryset.get()
        except self.user_model.DoesNotExist as exc:
            raise AuthenticationFailed(_('User not found'), code='user_not_found') from exc
        except (TypeError, ValueError) as exc:
            raise InvalidToken() from exc

        if api_settings.CHECK_USER_IS_ACTIVE and not user.is_active:
            raise AuthenticationFailed(_('User is inactive'), code='user_inactive')

        if session_id is None:
            # Issued before session ids existed: only "sign out everywhere"
            # (or a password change) can end it before it expires.
            if issued_before_sessions_revoked(validated_token, user):
                raise SessionRevoked()
        elif not getattr(user, SESSION_ACTIVE_ANNOTATION):
            raise SessionRevoked()

        if api_settings.CHECK_REVOKE_TOKEN and validated_token.get(
            api_settings.REVOKE_TOKEN_CLAIM
        ) != get_md5_hash_password(user.password):
            raise AuthenticationFailed(
                _("The user's password has been changed."), code='password_changed'
            )

        return user
