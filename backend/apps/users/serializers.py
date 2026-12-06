from django.contrib.auth.password_validation import validate_password
from django.core.validators import MaxLengthValidator
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.translation import gettext, gettext_lazy
from rest_framework import serializers, status
from rest_framework.exceptions import APIException, AuthenticationFailed
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.exceptions import (
    AuthenticationFailed as CodedAuthenticationFailed,
)
from rest_framework_simplejwt.serializers import (
    TokenBlacklistSerializer,
    TokenObtainPairSerializer,
    TokenRefreshSerializer,
)
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken
from rest_framework_simplejwt.utils import get_md5_hash_password

from apps.common.login_limit import api_login_limiter
from apps.marketplace.models import City

from .email_verification import MAX_TOKEN_LENGTH, send_verification_email_after_commit
from .models import AuthSession, User
from .tokens import (
    AUTH_TIME_CLAIM,
    SessionRefreshToken,
    SessionRevoked,
    issued_before_sessions_revoked,
    refresh_reuse_grace,
    require_current_session,
    session_age_exceeded,
    start_session,
    token_session_id,
)

# A refresh token carries a small fixed claim set; reject oversized bodies early.
MAX_REFRESH_TOKEN_LENGTH = 16384


class LoginRateLimited(APIException):
    status_code = status.HTTP_429_TOO_MANY_REQUESTS
    default_code = 'login_rate_limited'

    def __init__(self, wait: int):
        # DRF's exception handler turns ``wait`` into the Retry-After header.
        self.wait = wait
        super().__init__(
            {
                'detail': gettext('Too many failed sign-in attempts. Please wait, then try again.'),
                'code': self.default_code,
            }
        )


class TokenReused(CodedAuthenticationFailed):
    default_detail = gettext_lazy(
        'This sign-in session was ended because an old refresh token was used again. '
        'Please sign in again.'
    )
    default_code = 'token_reused'


class TokenRotated(CodedAuthenticationFailed):
    default_detail = gettext_lazy(
        'This refresh token was just replaced. Retry with the newer token.'
    )
    default_code = 'token_rotated'


def _session_unavailable() -> InvalidToken:
    """Refresh of a deleted or disabled account, or of an earlier password.

    Every refresh 401 carries a ``code`` (contract C-A 5); these are
    ``token_not_valid``, like any other token that can no longer be used.
    """

    return InvalidToken(gettext('This sign-in session is no longer available.'))


def served_city_name(value: str) -> str:
    """Return the canonical name of an active city matched by name or slug."""

    candidate = value.strip()
    active = City.objects.filter(is_active=True)
    city = None
    if candidate:
        # Store the canonical City.name, the form the city list shows.
        city = (
            active.filter(name__iexact=candidate).first()
            or active.filter(slug__iexact=candidate).first()
        )
    if city is None:
        raise serializers.ValidationError(gettext('Choose one of the cities we deliver to.'))
    return city.name


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=1024)
    password_confirm = serializers.CharField(
        write_only=True, trim_whitespace=False, max_length=1024
    )

    class Meta:
        model = User
        fields = (
            'id',
            'username',
            'email',
            'password',
            'password_confirm',
            'phone',
            'address',
            'bio',
            'city',
            'language',
            'currency',
        )

    def validate(self, attrs):
        if attrs['password'] != attrs['password_confirm']:
            raise serializers.ValidationError({'password': gettext('Passwords do not match.')})
        candidate = User(
            **{
                key: value
                for key, value in attrs.items()
                if key not in ('password', 'password_confirm')
            }
        )
        validate_password(attrs['password'], user=candidate)
        return attrs

    def validate_email(self, value):
        normalized = User.objects.normalize_email(value).strip().lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError(gettext('A user with this email already exists.'))
        return normalized

    def validate_city(self, value):
        return served_city_name(value)

    def create(self, validated_data):
        validated_data.pop('password_confirm')
        try:
            with transaction.atomic():
                # New accounts start unverified (the model default). The link
                # is sent once the account is committed, if email is set up.
                user = User.objects.create_user(**validated_data)
                send_verification_email_after_commit(user)
                return user
        except IntegrityError:
            # Validation and insertion are separate operations. The database
            # arbitrates concurrent registrations; report the winning account
            # as an ordinary field error instead of returning a server error.
            if User.objects.filter(email__iexact=validated_data['email']).exists():
                raise serializers.ValidationError(
                    {
                        'email': gettext('A user with this email already exists.'),
                    }
                ) from None
            if User.objects.filter(username=validated_data['username']).exists():
                raise serializers.ValidationError(
                    {
                        'username': gettext('A user with that username already exists.'),
                    }
                ) from None
            raise


class UserProfileSerializer(serializers.ModelSerializer):
    social_identities = serializers.SerializerMethodField()
    has_password = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = (
            'id',
            'username',
            'email',
            'phone',
            'address',
            'bio',
            'city',
            'language',
            'currency',
            'loyalty_points',
            'is_staff',
            'date_joined',
            'social_identities',
            'has_password',
            'email_verified',
        )
        read_only_fields = (
            'id',
            'email',
            'loyalty_points',
            'is_staff',
            'date_joined',
            'email_verified',
        )

    def validate_city(self, value):
        # Only a change is checked, so accounts holding a city that has since
        # been deactivated can still save their other profile fields.
        if self.instance is not None and value == self.instance.city:
            return value
        return served_city_name(value)

    def update(self, instance, validated_data):
        for field, value in validated_data.items():
            setattr(instance, field, value)
        # A concurrent password or permission update must never be overwritten
        # by the account snapshot loaded when this profile request began.
        if validated_data:
            instance.save(update_fields=tuple(validated_data))
        return instance

    def get_social_identities(self, obj):
        return [
            {
                'provider': identity.provider,
                'email': identity.email,
                'email_verified': identity.email_verified,
            }
            for identity in obj.social_identities.all()
        ]

    def get_has_password(self, obj) -> bool:
        return obj.has_usable_password()


class ChangePasswordSerializer(serializers.Serializer):
    old_password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=1024)
    new_password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=1024)
    new_password_confirm = serializers.CharField(
        write_only=True,
        trim_whitespace=False,
        max_length=1024,
    )

    def validate_old_password(self, value):
        user = self.context['request'].user
        if not user.check_password(value):
            raise serializers.ValidationError(gettext('Current password is incorrect.'))
        return value

    def validate(self, attrs):
        if attrs['new_password'] != attrs['new_password_confirm']:
            raise serializers.ValidationError(
                {'new_password_confirm': gettext('Passwords do not match.')}
            )
        validate_password(attrs['new_password'], user=self.context['request'].user)
        return attrs

    @transaction.atomic
    def save(self, **kwargs):
        request = self.context['request']
        user = User.objects.select_for_update().get(pk=request.user.pk)
        # The caller gets a fresh session afterwards: never for a session that
        # was ended while this request waited for the account lock.
        require_current_session(getattr(request, 'auth', None), user)
        if not user.is_active or not user.check_password(self.validated_data['old_password']):
            raise serializers.ValidationError(
                {'old_password': gettext('Current password is incorrect.')}
            )
        user.set_password(self.validated_data['new_password'])
        user.save(update_fields=['password'])
        return user


class SetPasswordSerializer(serializers.Serializer):
    """First password for an account that signs in only through providers."""

    new_password = serializers.CharField(write_only=True, trim_whitespace=False, max_length=1024)


class EmailVerificationSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=MAX_TOKEN_LENGTH, trim_whitespace=True)


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    # Password sign-in starts a new session: auth_time defaults to now.
    token_class = SessionRefreshToken

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields[self.username_field].max_length = 254
        self.fields[self.username_field].validators.append(MaxLengthValidator(254))
        self.fields['password'].max_length = 1024
        self.fields['password'].trim_whitespace = False
        self.fields['password'].validators.append(MaxLengthValidator(1024))

    def validate(self, attrs):
        # Registration and OAuth already compare email identities without case.
        # Resolve the stored spelling so existing mixed-case admin accounts can
        # use the same login rule without rewriting their account data.
        stored_email = (
            User.objects.filter(
                email__iexact=attrs[self.username_field].strip(),
            )
            .values_list('email', flat=True)
            .first()
        )
        if stored_email is not None:
            attrs[self.username_field] = stored_email
        # Failed attempts are limited per account and per client address. The
        # attempt is taken before the password is checked and given back when
        # the password was right, so only failures use the budget. The account
        # window is keyed on the account the database resolved, not on the
        # submitted spelling: under Unicode-aware collations the database also
        # matches lookalikes (UPPER('ſ') is 'S') that Python's lower() keeps
        # apart, and each would otherwise get its own budget.
        reservation = api_login_limiter.reserve(
            self.context.get('request'), attrs[self.username_field]
        )
        if not reservation.allowed:
            raise LoginRateLimited(reservation.retry_after)
        try:
            data = self._authenticate(attrs)
        except AuthenticationFailed:
            reservation.failed()
            raise
        except BaseException:
            reservation.release()
            raise
        reservation.succeeded()
        return data

    def _authenticate(self, attrs):
        data = super().validate(attrs)
        data['user'] = UserProfileSerializer(self.user).data
        return data


class CustomTokenRefreshSerializer(TokenRefreshSerializer):
    refresh = serializers.CharField(max_length=MAX_REFRESH_TOKEN_LENGTH, trim_whitespace=False)
    # Keeps auth_time through rotation and never extends a session issued
    # without it (see SessionRefreshToken).
    token_class = SessionRefreshToken

    def validate(self, attrs):
        with transaction.atomic():
            data, failure = self._rotate(attrs['refresh'])
        # Raised only after the block commits: reuse detection must keep the
        # session it revoked revoked even though the request fails.
        if failure is not None:
            raise failure
        return data

    def _rotate(self, raw_token):
        # Decoding verifies signature, expiry and type (TokenError -> 401
        # token_not_valid). The blacklist is checked below, under the lock.
        token = self.token_class(raw_token, check_blacklist=False)
        user_id = token.get(api_settings.USER_ID_CLAIM)
        try:
            # Account first, then its credentials: serializes concurrent
            # refreshes, logout and every revocation of this account.
            user = User.objects.select_for_update().get(**{api_settings.USER_ID_FIELD: user_id})
        except (User.DoesNotExist, ValueError, TypeError):
            raise _session_unavailable() from None
        if not api_settings.USER_AUTHENTICATION_RULE(user):
            raise _session_unavailable()
        if AUTH_TIME_CLAIM in token.payload:
            # Rotation slides exp forever; auth_time caps the whole session.
            auth_time = token.payload[AUTH_TIME_CLAIM]
            if (
                isinstance(auth_time, bool)
                or not isinstance(auth_time, int)
                or session_age_exceeded(auth_time)
            ):
                # A dict detail puts the code in the response body, like
                # simplejwt's InvalidToken, so clients can tell this apart.
                raise AuthenticationFailed(
                    {
                        'detail': gettext(
                            'This sign-in session has expired. Please sign in again.'
                        ),
                        'code': 'session_expired',
                    }
                )

        session_id = token_session_id(token)
        session = None
        if session_id is not None:
            session = (
                AuthSession.objects.select_for_update().filter(sid=session_id, user=user).first()
            )
            if session is None or session.revoked_at is not None:
                raise SessionRevoked()
        elif issued_before_sessions_revoked(token, user):
            raise SessionRevoked()
        if token.get(api_settings.REVOKE_TOKEN_CLAIM) != get_md5_hash_password(user.password):
            raise _session_unavailable()

        jti = token[api_settings.JTI_CLAIM]
        blacklisted_at = (
            BlacklistedToken.objects.filter(token__jti=jti)
            .values_list('blacklisted_at', flat=True)
            .first()
        )
        if blacklisted_at is not None:
            if session is None:
                # A token without a session id cannot be traced to its successor.
                raise InvalidToken(gettext('Token is blacklisted'))
            if timezone.now() - blacklisted_at <= refresh_reuse_grace():
                # Another tab or a retried request rotated this token moments
                # ago. Nothing is revoked; the client retries with the newer one.
                raise TokenRotated()
            # A replaced token came back after the grace window: it was copied.
            # End the whole session, including the newest token of whoever
            # holds it.
            AuthSession.revoke(session.sid, user.pk, AuthSession.RevocationReason.TOKEN_REUSE)
            return None, TokenReused()

        token.blacklist()
        if session is None:
            # A token from before session ids: its successors get one, so the
            # session can be signed out like any other from now on. Its
            # access token below already carries the sid.
            start_session(token, user)
        data = {'access': str(token.access_token)}
        token.set_jti()
        token.set_exp()
        token.set_iat()
        token.outstand()
        data['refresh'] = str(token)
        return data, None


class LogoutSerializer(TokenBlacklistSerializer):
    refresh = serializers.CharField(
        write_only=True,
        max_length=MAX_REFRESH_TOKEN_LENGTH,
        trim_whitespace=False,
    )
    token_class = SessionRefreshToken

    @transaction.atomic
    def validate(self, attrs):
        # Decoding verifies signature, expiry and type (TokenError -> 401
        # token_not_valid). The blacklist is checked below, under the lock.
        token = self.token_class(attrs['refresh'], check_blacklist=False)
        user_id = token.get(api_settings.USER_ID_CLAIM)
        if user_id is not None:
            # Serialize with refresh rotation, which locks the account first.
            try:
                User.objects.select_for_update().filter(
                    **{api_settings.USER_ID_FIELD: user_id}
                ).first()
            except (ValueError, TypeError):
                raise TokenError('Token is invalid') from None
        try:
            session_id = token_session_id(token)
        except SessionRevoked:
            session_id = None
        ended = 0
        if session_id is not None and user_id is not None:
            # Ends this session's access token too, not only its refresh token.
            # Any refresh token of the session proves membership of it, as in
            # refresh reuse detection, so a token that a refresh in flight
            # (another tab, a retried request) rotated moments ago still ends
            # the session instead of leaving its newer tokens alive.
            ended = AuthSession.revoke(session_id, user_id, AuthSession.RevocationReason.LOGOUT)
        if not ended:
            # Nothing left to end: a replaced or signed-out token is invalid.
            token.check_blacklist()
        token.blacklist()
        return {}


class StepUpSerializer(serializers.Serializer):
    password = serializers.CharField(
        required=False,
        allow_blank=True,
        trim_whitespace=False,
        max_length=1024,
        write_only=True,
    )


class OAuthExchangeSerializer(serializers.Serializer):
    code = serializers.CharField(
        max_length=128,
        allow_blank=False,
        trim_whitespace=False,
    )


class UncheckedValueField(serializers.Field):
    """Pass the submitted value through untouched, including null."""

    def __init__(self, **kwargs):
        kwargs.setdefault('required', False)
        kwargs.setdefault('allow_null', True)
        super().__init__(**kwargs)

    def to_internal_value(self, data):
        return data

    def to_representation(self, value):
        return value


class OAuthLoginExchangeSerializer(OAuthExchangeSerializer):
    # Deliberately unvalidated here: a field error would leave the one-time
    # code redeemable. The view compares the verifier only after consuming the
    # code and treats a missing, malformed or wrong value as a mismatch.
    client_verifier = UncheckedValueField()
