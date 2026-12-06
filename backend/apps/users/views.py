import hashlib
import logging
import secrets
from datetime import timedelta
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.shortcuts import redirect
from django.utils import timezone
from django.utils.translation import gettext
from rest_framework import generics, permissions, status
from rest_framework.exceptions import Throttled
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle, UserRateThrottle
from rest_framework_simplejwt.views import (
    TokenBlacklistView,
    TokenObtainPairView,
    TokenRefreshView,
)

from .email_verification import (
    VerificationError,
    email_delivery_configured,
    send_verification_email,
    verify_token,
)
from .models import (
    OAuthExchangeCode,
    OAuthLinkExchangeCode,
    OAuthLoginAttempt,
    SocialIdentity,
    User,
)
from .oauth import (
    AccountClaimPending,
    OAuthError,
    ProviderIdentity,
    claim_unverified_account,
    client_verifier_matches,
    configured_providers,
    consume_login_attempt,
    create_login_attempt,
    exchange_provider_code,
    resolve_social_user,
    valid_client_challenge,
)
from .serializers import (
    ChangePasswordSerializer,
    CustomTokenObtainPairSerializer,
    CustomTokenRefreshSerializer,
    EmailVerificationSerializer,
    LogoutSerializer,
    OAuthExchangeSerializer,
    OAuthLoginExchangeSerializer,
    RegisterSerializer,
    SetPasswordSerializer,
    StepUpSerializer,
    UserProfileSerializer,
)
from .tokens import (
    issue_token_pair,
    recently_authenticated,
    require_current_session,
    token_auth_time,
)

logger = logging.getLogger(__name__)
OAUTH_SESSION_KEY = 'oauth_login_attempts'
MAX_SESSION_ATTEMPTS = 5


class OAuthNoStoreMixin:
    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        response['Pragma'] = 'no-cache'
        response['Referrer-Policy'] = 'no-referrer'
        return response


class OAuthBrowserRedirectMixin(OAuthNoStoreMixin):
    def handle_exception(self, exc):
        if isinstance(exc, Throttled):
            return redirect(
                _frontend_callback(
                    error='rate_limited',
                    message=gettext(
                        'Too many sign-in attempts. Please wait a moment and try again.'
                    ),
                )
            )
        return super().handle_exception(exc)


class RegisterView(OAuthNoStoreMixin, generics.CreateAPIView):
    serializer_class = RegisterSerializer
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_register'

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        return Response(
            UserProfileSerializer(user).data,
            status=status.HTTP_201_CREATED,
        )


class CustomTokenObtainPairView(OAuthNoStoreMixin, TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_login'


class CustomTokenRefreshView(OAuthNoStoreMixin, TokenRefreshView):
    serializer_class = CustomTokenRefreshSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_refresh'


class LogoutView(OAuthNoStoreMixin, TokenBlacklistView):
    """End one session: its refresh token and, through its sid, its access token.

    Possession of the refresh token is the proof.
    """

    serializer_class = LogoutSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_refresh'


class LogoutAllView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_refresh'

    @transaction.atomic
    def post(self, request):
        user = User.objects.select_for_update().filter(pk=request.user.pk).first()
        if user is not None:
            user.revoke_sessions()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProfileView(OAuthNoStoreMixin, generics.RetrieveUpdateAPIView):
    serializer_class = UserProfileSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        return self.request.user


class ChangePasswordView(OAuthNoStoreMixin, generics.GenericAPIView):
    serializer_class = ChangePasswordSerializer
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_password'

    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            # Saving revokes every earlier credential; mint the caller's new
            # pair afterwards so it carries the new password binding.
            user = serializer.save()
            tokens = issue_token_pair(user)
        return Response(tokens)


class SetPasswordView(OAuthNoStoreMixin, generics.GenericAPIView):
    """Give an account that signs in only through providers a password.

    Needs a sign-in within OAUTH_LINK_REAUTH_SECONDS. Like a password change,
    it ends every session of the account; the caller continues in a new one.
    """

    serializer_class = SetPasswordSerializer
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_password'

    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        new_password = serializer.validated_data['new_password']
        with transaction.atomic():
            # Account first, then its credentials (see revoke_sessions).
            user = User.objects.select_for_update().filter(pk=request.user.pk).first()
            if user is None or not user.is_active or user.password != request.user.password:
                return Response(
                    {'code': 'session_expired', 'detail': gettext('Please sign in again.')},
                    status=status.HTTP_401_UNAUTHORIZED,
                )
            # A sign-out-everywhere that committed while this request waited
            # for the lock must not be answered with a fresh session below.
            require_current_session(request.auth, user)
            if user.has_usable_password():
                return Response(
                    {
                        'code': 'password_already_set',
                        'detail': gettext(
                            'This account already has a password. Change it instead.'
                        ),
                    },
                    status=status.HTTP_409_CONFLICT,
                )
            if not recently_authenticated(request.auth):
                return _reauthentication_failure(user)
            try:
                validate_password(new_password, user=user)
            except DjangoValidationError as exc:
                return Response(
                    {'new_password': list(exc.messages)},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            user.set_password(new_password)
            # Saving a new password ends every session and pending sign-in or
            # account link of the account (User.save -> revoke_all_credentials).
            user.save(update_fields=['password'])
            # Setting a password proves nothing new: the new session keeps the
            # sign-in time of the one that asked.
            tokens = issue_token_pair(user, auth_time=token_auth_time(request.auth))
        return Response(tokens)


class EmailVerifyView(OAuthNoStoreMixin, generics.GenericAPIView):
    """Confirm an address with the token from a verification link (no sign-in)."""

    serializer_class = EmailVerificationSerializer
    permission_classes = [permissions.AllowAny]
    # The token alone is the proof; a stale bearer token must not block it.
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_email_verify'

    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        if not serializer.is_valid():
            error = VerificationError()
            return Response(
                {'code': error.code, 'detail': error.detail},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            result = verify_token(serializer.validated_data['token'])
        except VerificationError as error:
            return Response(
                {'code': error.code, 'detail': error.detail},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if result.newly_verified:
            logger.info('Email address verified for user_id=%s.', result.user.pk)
        return Response({'email_verified': True})


class EmailVerificationDailyThrottle(UserRateThrottle):
    """Daily cap on verification emails per account.

    An address is not confirmed before it is mailed, so whoever registered it
    could otherwise keep mailing its owner at the hourly rate indefinitely.
    """

    scope = 'auth_email_verification_daily'


class EmailVerificationRequestView(OAuthNoStoreMixin, generics.GenericAPIView):
    """Email the signed-in account a new verification link."""

    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle, EmailVerificationDailyThrottle]
    throttle_scope = 'auth_email_verification'

    def post(self, request, *args, **kwargs):
        user = request.user
        if user.email_verified:
            return Response(
                {
                    'code': 'already_verified',
                    'detail': gettext('This email address is already verified.'),
                },
                status=status.HTTP_409_CONFLICT,
            )
        if not email_delivery_configured() or not send_verification_email(user):
            return Response(
                {
                    'code': 'email_unavailable',
                    'detail': gettext('Email cannot be sent right now. Please try again later.'),
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({}, status=status.HTTP_202_ACCEPTED)


def _reauthentication_failure(user) -> Response:
    detail = (
        gettext('Confirm your current password to continue.')
        if user.has_usable_password()
        else gettext('Please sign in again to continue.')
    )
    return Response(
        {'code': 'reauthentication_required', 'detail': detail},
        status=status.HTTP_403_FORBIDDEN,
    )


def _step_up_satisfied(user, password: str, token) -> bool:
    """Require proof beyond a bearer token before changing sign-in methods."""

    if user.has_usable_password():
        # The hasher function never upgrades the stored hash. Saving an
        # upgraded hash here would revoke every session of the account.
        return bool(password) and check_password(password, user.password)
    return recently_authenticated(token)


def _frontend_callback(**params):
    parts = urlsplit(settings.OAUTH_FRONTEND_CALLBACK_URL)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query.update({key: value for key, value in params.items() if value is not None})
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ''))


def _frontend_callback_fragment(**params):
    """Keep one-time completion credentials out of requests and referrer logs."""

    parts = urlsplit(settings.OAUTH_FRONTEND_CALLBACK_URL)
    fragment = dict(parse_qsl(parts.fragment, keep_blank_values=True))
    fragment.update({key: value for key, value in params.items() if value is not None})
    return urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, urlencode(fragment)))


def _state_digest(state: str) -> str:
    return hashlib.sha256(state.encode('utf-8')).hexdigest()


def _remember_oauth_attempt(request, attempt) -> None:
    now = int(timezone.now().timestamp())
    pending = request.session.get(OAUTH_SESSION_KEY, {})
    if not isinstance(pending, dict):
        pending = {}
    valid = {
        digest: record
        for digest, record in pending.items()
        if isinstance(record, dict) and int(record.get('expires_at') or 0) > now
    }
    if len(valid) >= MAX_SESSION_ATTEMPTS:
        oldest = min(valid, key=lambda digest: int(valid[digest]['expires_at']))
        valid.pop(oldest, None)
    valid[attempt.state_digest] = {
        'attempt_id': attempt.id,
        'provider': attempt.provider,
        'expires_at': int(attempt.expires_at.timestamp()),
    }
    request.session[OAUTH_SESSION_KEY] = valid


def _session_attempt_id(request, provider: str, state: str) -> int | None:
    pending = request.session.get(OAUTH_SESSION_KEY, {})
    if not isinstance(pending, dict):
        return None
    record = pending.get(_state_digest(state))
    if not isinstance(record, dict):
        return None
    if record.get('provider') != provider:
        return None
    try:
        if int(record.get('expires_at') or 0) <= int(timezone.now().timestamp()):
            return None
        return int(record['attempt_id'])
    except (KeyError, TypeError, ValueError):
        return None


def _forget_oauth_attempt(request, state: str) -> None:
    pending = request.session.get(OAUTH_SESSION_KEY, {})
    if not isinstance(pending, dict):
        return
    pending.pop(_state_digest(state), None)
    if pending:
        request.session[OAUTH_SESSION_KEY] = pending
    else:
        request.session.pop(OAUTH_SESSION_KEY, None)


def _clear_attempt_secrets(attempt) -> None:
    attempt.code_verifier = ''
    attempt.nonce = ''
    attempt.save(update_fields=('code_verifier', 'nonce'))


def _oauth_error_url(exc: OAuthError, attempt=None) -> str:
    params = {'error': exc.code, 'message': exc.message}
    if attempt is not None:
        params['next'] = attempt.next_path
        if attempt.linking_user_id:
            params['flow'] = 'link'
    return _frontend_callback(**params)


class OAuthProvidersView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        enabled = set(configured_providers())
        return Response(
            {
                'providers': [
                    {'id': provider, 'enabled': provider in enabled}
                    for provider in ('google', 'github', 'microsoft')
                ],
            }
        )


class OAuthStartView(OAuthBrowserRedirectMixin, generics.GenericAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_oauth_start'

    def get(self, request, provider):
        try:
            attempt, _, authorization_url = create_login_attempt(
                provider,
                next_path=request.query_params.get('next', '/profile'),
                client_challenge=request.query_params.get('client_challenge'),
            )
            _remember_oauth_attempt(request, attempt)
        except OAuthError as exc:
            return redirect(_frontend_callback(error=exc.code, message=exc.message))
        return redirect(authorization_url)


class OAuthLinkStartView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_oauth_start'

    def post(self, request, provider):
        serializer = StepUpSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if not _step_up_satisfied(
            request.user,
            serializer.validated_data.get('password', ''),
            request.auth,
        ):
            return _reauthentication_failure(request.user)
        try:
            _, _, authorization_url = create_login_attempt(
                provider,
                next_path='/profile',
                linking_user=request.user,
            )
        except OAuthError as exc:
            return Response({'code': exc.code, 'detail': exc.message}, status=400)
        return Response({'authorization_url': authorization_url})


class OAuthUnlinkView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_password'

    @transaction.atomic
    def delete(self, request, provider):
        serializer = StepUpSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        password = serializer.validated_data.get('password', '')
        # Account first, then its credentials: serializes with linking, refresh
        # and password changes so the last-method check cannot be raced.
        user = User.objects.select_for_update().filter(pk=request.user.pk).first()
        if user is None or not user.is_active or user.password != request.user.password:
            return Response(
                {'code': 'session_expired', 'detail': gettext('Please sign in again.')},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        # A sign-out-everywhere that committed while this request waited for
        # the lock must not be answered with a fresh session below.
        require_current_session(request.auth, user)
        if not _step_up_satisfied(user, password, request.auth):
            return _reauthentication_failure(user)
        identity = (
            SocialIdentity.objects.select_for_update().filter(user=user, provider=provider).first()
        )
        if identity is None:
            return Response(
                {'code': 'not_linked', 'detail': gettext('This provider is not connected.')},
                status=status.HTTP_404_NOT_FOUND,
            )
        if (
            not user.has_usable_password()
            and not SocialIdentity.objects.filter(user=user).exclude(pk=identity.pk).exists()
        ):
            return Response(
                {
                    'code': 'last_login_method',
                    'detail': gettext('Connect another sign-in method before removing this one.'),
                },
                status=status.HTTP_409_CONFLICT,
            )
        identity.delete()
        # End every session, pending sign-in and pending account link the
        # removed identity may have created, then keep this caller signed in
        # with a fresh pair (a new session).
        user.revoke_all_credentials()
        auth_time = None if user.has_usable_password() else token_auth_time(request.auth)
        return Response(issue_token_pair(user, auth_time=auth_time))


class OAuthCallbackView(OAuthBrowserRedirectMixin, generics.GenericAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_oauth_callback'

    def get(self, request, provider):
        state = str(request.query_params.get('state') or '')
        attempt = None
        try:
            attempt = consume_login_attempt(
                provider,
                state,
                anonymous_attempt_id=_session_attempt_id(request, provider, state),
            )
            if attempt.linking_user_id is None:
                _forget_oauth_attempt(request, state)
            try:
                if attempt.linking_user_id is None and not valid_client_challenge(
                    attempt.client_challenge
                ):
                    raise OAuthError(
                        'invalid_request',
                        'This sign-in request could not be verified. Please start sign-in again.',
                    )
                if request.query_params.get('error'):
                    raise OAuthError('cancelled', 'Sign-in was cancelled.')
                identity = exchange_provider_code(
                    provider,
                    request.query_params.get('code', ''),
                    attempt,
                )
            finally:
                _clear_attempt_secrets(attempt)
            if attempt.linking_user_id:
                raw_link_code = secrets.token_urlsafe(48)
                with transaction.atomic():
                    linking_user = User.objects.select_for_update().get(pk=attempt.linking_user_id)
                    current_attempt = OAuthLoginAttempt.objects.select_for_update().get(
                        pk=attempt.pk
                    )
                    if not linking_user.is_active or current_attempt.expires_at <= timezone.now():
                        raise OAuthError('expired', 'This account-link request has expired.')
                    OAuthLinkExchangeCode.objects.create(
                        linking_user=linking_user,
                        provider=provider,
                        issuer=identity.issuer,
                        subject=identity.subject,
                        email=identity.email,
                        email_verified=identity.email_verified,
                        token_digest=_state_digest(raw_link_code),
                        expires_at=timezone.now()
                        + timedelta(seconds=settings.OAUTH_EXCHANGE_TTL_SECONDS),
                    )
                return redirect(
                    _frontend_callback_fragment(
                        link_code=raw_link_code,
                        provider=provider,
                        next=attempt.next_path,
                    )
                )
            try:
                user = resolve_social_user(provider, identity)
                claim = None
            except AccountClaimPending as pending:
                # Nothing was changed. Anyone can send a browser through this
                # callback, so the claim waits for the exchange, where the
                # browser proves it started the sign-in.
                user = None
                claim = pending
            raw_code = secrets.token_urlsafe(48)
            with transaction.atomic():
                if claim is not None:
                    current_user = User.objects.select_for_update().filter(pk=claim.user_id).first()
                    if current_user is None or not current_user.is_active:
                        raise OAuthError(
                            'expired',
                            gettext('This sign-in request has expired. Please try again.'),
                        )
                    claim_fields = {
                        'claim_provider': provider,
                        'claim_issuer': identity.issuer,
                        'claim_subject': identity.subject,
                        'claim_email': identity.email,
                    }
                else:
                    current_user = User.objects.select_for_update().get(pk=user.pk)
                    still_linked = SocialIdentity.objects.filter(
                        user=current_user,
                        provider=provider,
                        issuer=identity.issuer,
                        subject=identity.subject,
                    ).exists()
                    if (
                        not current_user.is_active
                        or current_user.password != user.password
                        or not still_linked
                    ):
                        raise OAuthError(
                            'expired',
                            gettext('This sign-in request has expired. Please try again.'),
                        )
                    claim_fields = {}
                OAuthExchangeCode.objects.create(
                    user=current_user,
                    token_digest=_state_digest(raw_code),
                    client_challenge=attempt.client_challenge,
                    expires_at=timezone.now()
                    + timedelta(seconds=settings.OAUTH_EXCHANGE_TTL_SECONDS),
                    **claim_fields,
                )
            return redirect(
                _frontend_callback_fragment(
                    code=raw_code,
                    next=attempt.next_path,
                    client_challenge=attempt.client_challenge,
                )
            )
        except OAuthError as exc:
            return redirect(_oauth_error_url(exc, attempt))
        except Exception:
            logger.exception('Unexpected OAuth callback failure for provider=%s', provider)
            return redirect(
                _oauth_error_url(
                    OAuthError(
                        'oauth_failed',
                        'Sign-in could not be completed. Please try again.',
                    ),
                    attempt,
                )
            )


class OAuthExchangeView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_oauth_exchange'

    @transaction.atomic
    def post(self, request):
        serializer = OAuthLoginExchangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        raw_code = serializer.validated_data['code']
        client_verifier = serializer.validated_data.get('client_verifier')
        digest = _state_digest(raw_code)
        # Keep the account -> credential lock order consistent with password
        # changes. Locking a joined credential first can deadlock revocation.
        user_id = (
            OAuthExchangeCode.objects.filter(token_digest=digest)
            .values_list(
                'user_id',
                flat=True,
            )
            .first()
        )
        if user_id is not None:
            User.objects.select_for_update().filter(pk=user_id).first()
        exchange = (
            OAuthExchangeCode.objects.select_for_update()
            .select_related('user')
            .filter(token_digest=digest)
            .first()
        )
        if (
            not raw_code
            or exchange is None
            or exchange.used_at is not None
            or exchange.expires_at <= timezone.now()
        ):
            return Response(
                {
                    'code': 'invalid_exchange',
                    'detail': gettext('This sign-in code is invalid or expired.'),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Consume first: a wrong verifier must not leave the code redeemable.
        exchange.used_at = timezone.now()
        exchange.save(update_fields=('used_at',))
        if not client_verifier_matches(client_verifier, exchange.client_challenge):
            return Response(
                {
                    'code': 'invalid_verifier',
                    'detail': gettext(
                        'This sign-in was started in a different browser or tab. '
                        'Please start sign-in again.'
                    ),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not exchange.user.is_active:
            return Response(
                {'code': 'account_inactive', 'detail': gettext('This account is not available.')},
                status=status.HTTP_403_FORBIDDEN,
            )
        user = exchange.user
        if exchange.claim_provider:
            # The browser that started the sign-in is proven: only now may the
            # provider-verified address take the unverified account over.
            try:
                user = claim_unverified_account(
                    exchange.claim_provider,
                    ProviderIdentity(
                        subject=exchange.claim_subject,
                        issuer=exchange.claim_issuer,
                        email=exchange.claim_email,
                        email_verified=True,
                    ),
                    exchange.user_id,
                )
            except OAuthError as exc:
                # The claim rolled back; the code stays used.
                return Response(
                    {'code': exc.code, 'detail': exc.message},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        return Response(
            {
                **issue_token_pair(user),
                'user': UserProfileSerializer(user).data,
            }
        )


class OAuthLinkExchangeView(OAuthNoStoreMixin, generics.GenericAPIView):
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'auth_oauth_exchange'

    @transaction.atomic
    def post(self, request):
        serializer = OAuthExchangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        raw_code = serializer.validated_data['code']
        current_user = User.objects.select_for_update().filter(pk=request.user.pk).first()
        if (
            current_user is None
            or not current_user.is_active
            or current_user.password != request.user.password
        ):
            return Response(
                {
                    'code': 'session_expired',
                    'detail': gettext('Please sign in again before linking an account.'),
                },
                status=status.HTTP_401_UNAUTHORIZED,
            )
        # A session ended while this request waited for the lock must not
        # attach a new sign-in method to the account.
        require_current_session(request.auth, current_user)
        exchange = (
            OAuthLinkExchangeCode.objects.select_for_update()
            .select_related('linking_user')
            .filter(token_digest=_state_digest(raw_code))
            .first()
        )
        if (
            not raw_code
            or exchange is None
            or exchange.used_at is not None
            or exchange.expires_at <= timezone.now()
        ):
            return Response(
                {
                    'code': 'invalid_link_exchange',
                    'detail': gettext('This account-link code is invalid or expired.'),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        if exchange.linking_user_id != request.user.id:
            return Response(
                {
                    'code': 'link_user_mismatch',
                    'detail': gettext('This account-link request belongs to another user.'),
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        exchange.used_at = timezone.now()
        exchange.save(update_fields=('used_at',))
        if not request.user.is_active:
            return Response(
                {'code': 'account_inactive', 'detail': gettext('This account is not available.')},
                status=status.HTTP_403_FORBIDDEN,
            )
        identity = ProviderIdentity(
            issuer=exchange.issuer,
            subject=exchange.subject,
            email=exchange.email,
            email_verified=exchange.email_verified,
        )
        try:
            user = resolve_social_user(
                exchange.provider,
                identity,
                linking_user=current_user,
            )
        except OAuthError as exc:
            return Response(
                {'code': exc.code, 'detail': exc.message},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({'user': UserProfileSerializer(user).data})
