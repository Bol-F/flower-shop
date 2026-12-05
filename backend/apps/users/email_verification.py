"""Email verification links.

A link carries a signed token: the account id and a keyed fingerprint of the
address it was sent to, plus the signing time. It expires after
EMAIL_VERIFICATION_TTL_HOURS and stops working once the account's email
changes. Tokens are only minted while the account is unverified; a valid
token for an account that is verified by now confirms nothing new and is
accepted as a no-op.

Neither tokens nor addresses are written to logs.
"""

import logging
from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.core import signing
from django.core.mail import send_mail
from django.db import transaction
from django.template.loader import render_to_string
from django.utils import translation
from django.utils.crypto import constant_time_compare, salted_hmac
from django.utils.translation import gettext_lazy

from .models import User

logger = logging.getLogger(__name__)

TOKEN_SALT = 'apps.users.email_verification'
EMAIL_FINGERPRINT_SALT = 'apps.users.email_verification.address'
# A signed token is about 100 characters; anything much longer is not one.
MAX_TOKEN_LENGTH = 512
VERIFY_PATH = '/verify-email'
SMTP_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
DUMMY_BACKEND = 'django.core.mail.backends.dummy.EmailBackend'
SUBJECT_TEMPLATE = 'users/email_verification_subject.txt'
BODY_TEMPLATE = 'users/email_verification_body.txt'


class VerificationError(Exception):
    code = 'invalid_token'
    detail = gettext_lazy(
        'This verification link is not valid. Request a new one from your profile.'
    )


class VerificationExpired(VerificationError):
    code = 'expired_token'
    detail = gettext_lazy(
        'This verification link has expired. Request a new one from your profile.'
    )


@dataclass(frozen=True)
class VerificationResult:
    user: User
    newly_verified: bool


def verification_ttl() -> timedelta:
    return timedelta(hours=getattr(settings, 'EMAIL_VERIFICATION_TTL_HOURS', 48))


def email_delivery_configured() -> bool:
    """True when a sender address and a delivering email backend are set."""

    if not str(getattr(settings, 'DEFAULT_FROM_EMAIL', '') or '').strip():
        return False
    backend = getattr(settings, 'EMAIL_BACKEND', SMTP_BACKEND)
    if backend == DUMMY_BACKEND:
        return False
    if backend == SMTP_BACKEND:
        return bool(str(getattr(settings, 'EMAIL_HOST', '') or '').strip())
    return True


def _email_fingerprint(email: str) -> str:
    # Keyed, so the token (readable base64) does not reveal the address.
    return salted_hmac(
        EMAIL_FINGERPRINT_SALT, (email or '').strip().lower(), algorithm='sha256'
    ).hexdigest()


def make_token(user: User) -> str:
    return signing.dumps({'u': user.pk, 'e': _email_fingerprint(user.email)}, salt=TOKEN_SALT)


def verification_link(token: str) -> str:
    return f'{settings.FRONTEND_URL.rstrip("/")}{VERIFY_PATH}#token={token}'


def _payload(token: str) -> dict:
    if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_LENGTH:
        raise VerificationError()
    try:
        payload = signing.loads(token, salt=TOKEN_SALT, max_age=verification_ttl())
    except signing.SignatureExpired:
        raise VerificationExpired() from None
    except (signing.BadSignature, ValueError, TypeError):
        raise VerificationError() from None
    if (
        not isinstance(payload, dict)
        or isinstance(payload.get('u'), bool)
        or not isinstance(payload.get('u'), int)
        or not isinstance(payload.get('e'), str)
    ):
        raise VerificationError()
    return payload


@transaction.atomic
def verify_token(token: str) -> VerificationResult:
    """Mark the token's account verified. Raises ``VerificationError``."""

    payload = _payload(token)
    user = User.objects.select_for_update().filter(pk=payload['u']).first()
    if (
        user is None
        or not user.is_active
        or not constant_time_compare(payload['e'], _email_fingerprint(user.email))
    ):
        # Deleted or disabled account, or the address changed since sending.
        raise VerificationError()
    if user.email_verified:
        return VerificationResult(user=user, newly_verified=False)
    user.email_verified = True
    user.save(update_fields=('email_verified',))
    return VerificationResult(user=user, newly_verified=True)


def _account_language(user: User) -> str:
    language = str(getattr(user, 'language', '') or '').lower()
    available = {code for code, _ in settings.LANGUAGES}
    return language if language in available else settings.LANGUAGE_CODE


def send_verification_email(user: User) -> bool:
    """Email ``user`` a new verification link. Returns False if it was not sent.

    Failures are logged by account id and error type only: SMTP errors can
    quote the recipient address.
    """

    if not email_delivery_configured():
        return False
    context = {
        'link': verification_link(make_token(user)),
        'ttl_hours': int(verification_ttl().total_seconds() // 3600),
    }
    with translation.override(_account_language(user)):
        subject = ' '.join(render_to_string(SUBJECT_TEMPLATE, context).split())
        body = render_to_string(BODY_TEMPLATE, context)
    try:
        sent = send_mail(
            subject,
            body,
            settings.DEFAULT_FROM_EMAIL,
            [user.email],
            fail_silently=False,
        )
    except Exception as exc:
        # Every delivery failure is reported the same way, without its message.
        logger.warning(
            'Verification email for user_id=%s was not sent (%s).',
            user.pk,
            type(exc).__name__,
        )
        return False
    if sent < 1:
        logger.warning('Verification email for user_id=%s was not accepted.', user.pk)
        return False
    logger.info('Verification email sent for user_id=%s.', user.pk)
    return True


def send_verification_email_after_commit(user: User) -> None:
    """Send once the account is committed; never fails the calling request."""

    user_id = user.pk

    def send():
        account = User.objects.filter(pk=user_id, email_verified=False, is_active=True).first()
        if account is not None:
            send_verification_email(account)

    # robust: an unexpected error is logged instead of failing a registration
    # that has already been committed.
    transaction.on_commit(send, robust=True)
