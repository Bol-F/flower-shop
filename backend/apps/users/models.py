from django.contrib.auth.models import AbstractUser
from django.db import models, router, transaction
from django.db.models.functions import Lower
from django.utils import timezone
from django.utils.translation import gettext_lazy as _


class User(AbstractUser):
    class Language(models.TextChoices):
        EN = 'EN', _('English')
        RU = 'RU', _('Russian')
        UZ = 'UZ', _('Uzbek')

    class Currency(models.TextChoices):
        USD = 'USD', _('US Dollar')
        UZS = 'UZS', _("Uzbek so'm")

    username = models.CharField(
        _('username'),
        max_length=150,
        unique=True,
        help_text=_('Required. 150 characters or fewer.'),
        error_messages={
            'unique': _('A user with that username already exists.'),
        },
    )
    email = models.EmailField(_('email address'), unique=True)
    # Set by a verification link sent to the address, or by a sign-in provider
    # that verified this exact address. Changes only through those flows
    # (apps.users.email_verification and apps.users.oauth).
    email_verified = models.BooleanField(_('email verified'), default=False, editable=False)
    phone = models.CharField(_('phone'), max_length=20, blank=True)
    address = models.TextField(_('address'), blank=True)
    bio = models.TextField(_('bio'), blank=True)
    city = models.CharField(_('city'), max_length=80, default='Tashkent')
    language = models.CharField(
        _('language'),
        max_length=2,
        choices=Language.choices,
        default=Language.EN,
    )
    currency = models.CharField(
        _('currency'),
        max_length=3,
        choices=Currency.choices,
        default=Currency.USD,
    )
    loyalty_points = models.PositiveIntegerField(_('loyalty points'), default=0)
    loyalty_points_debt = models.PositiveIntegerField(
        _('loyalty points debt'), default=0, editable=False
    )
    # Last "sign out everywhere". Ends tokens issued before session ids
    # existed; tokens with a session id are ended through AuthSession rows.
    sessions_revoked_at = models.DateTimeField(
        _('sessions revoked at'), null=True, blank=True, editable=False
    )

    USERNAME_FIELD = 'email'
    REQUIRED_FIELDS = ['username']

    class Meta:
        verbose_name = _('User')
        verbose_name_plural = _('Users')
        constraints = [
            models.UniqueConstraint(Lower('email'), name='users_email_ci_unique'),
        ]

    def __str__(self):
        return self.email

    def save(self, *args, **kwargs):
        update_fields = kwargs.get('update_fields')
        if self._state.adding or (update_fields is not None and 'password' not in update_fields):
            return super().save(*args, **kwargs)
        database = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        with transaction.atomic(using=database):
            previous = (
                type(self)
                .objects.using(database)
                .select_for_update()
                .filter(pk=self.pk)
                .values_list('password', 'sessions_revoked_at')
                .first()
            )
            previous_password, previous_revocation = previous or (None, None)
            if (
                update_fields is None
                and previous_revocation is not None
                and (
                    self.sessions_revoked_at is None
                    or self.sessions_revoked_at < previous_revocation
                )
            ):
                # A full save of an instance loaded before "sign out
                # everywhere" must not bring the ended sessions back.
                self.sessions_revoked_at = previous_revocation
            result = super().save(*args, **kwargs)
            if previous_password is not None and previous_password != self.password:
                self.revoke_all_credentials(database)
            return result

    def revoke_sessions(self, database=None):
        """End every session of this account, including its access tokens.

        Revokes every session id, blacklists every outstanding refresh token,
        records the time for tokens issued before session ids existed, and
        expires pending OAuth sign-in codes.

        Callers must already hold this account's row lock: keep the
        account -> credential lock order used by refresh, OAuth exchange and
        password changes.
        """
        from rest_framework_simplejwt.token_blacklist.models import (
            BlacklistedToken,
            OutstandingToken,
        )

        database = database or router.db_for_write(type(self), instance=self)
        now = timezone.now()
        AuthSession.objects.using(database).filter(user=self, revoked_at__isnull=True).update(
            revoked_at=now,
            revocation_reason=AuthSession.RevocationReason.SIGN_OUT_EVERYWHERE,
        )
        type(self).objects.using(database).filter(pk=self.pk).update(sessions_revoked_at=now)
        self.sessions_revoked_at = now
        outstanding = OutstandingToken.objects.using(database).filter(
            user=self,
            expires_at__gt=now,
            blacklistedtoken__isnull=True,
        )
        BlacklistedToken.objects.using(database).bulk_create(
            [
                BlacklistedToken(token_id=token_id)
                for token_id in outstanding.values_list('pk', flat=True)
            ],
            ignore_conflicts=True,
            batch_size=1000,
        )
        OAuthExchangeCode.objects.using(database).filter(
            user=self,
            used_at__isnull=True,
            expires_at__gt=now,
        ).update(expires_at=now)
        return now

    def revoke_all_credentials(self, database=None):
        """End every session and every pending sign-in or account-link request.

        Used after a password change and whenever a sign-in method is removed.
        No providers or external services are contacted here. Callers must
        already hold this account's row lock (see ``revoke_sessions``).
        """
        database = database or router.db_for_write(type(self), instance=self)
        now = self.revoke_sessions(database)
        OAuthLinkExchangeCode.objects.using(database).filter(
            linking_user=self,
            expires_at__gt=now,
        ).update(expires_at=now)
        # Include callbacks that consumed their state before the provider HTTP
        # request started, so they cannot create a fresh linking credential.
        OAuthLoginAttempt.objects.using(database).filter(
            linking_user=self,
            expires_at__gt=now,
        ).update(expires_at=now)
        return now

    def _revoke_password_credentials(self, database):
        # Django admin and API password changes must have the same effect.
        return self.revoke_all_credentials(database)


class SocialIdentity(models.Model):
    class Provider(models.TextChoices):
        GOOGLE = 'google', 'Google'
        GITHUB = 'github', 'GitHub'
        MICROSOFT = 'microsoft', 'Microsoft'

    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name='social_identities',
    )
    provider = models.CharField(max_length=20, choices=Provider.choices)
    # OIDC subjects are unique within an issuer, not globally.  Keeping the
    # canonical issuer also makes Microsoft multi-tenant identities safe.
    issuer = models.CharField(max_length=255, blank=True)
    subject = models.CharField(max_length=255)
    email = models.EmailField(blank=True)
    email_verified = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=('provider', 'issuer', 'subject'),
                name='unique_social_provider_issuer_subject',
            ),
            models.UniqueConstraint(
                fields=('user', 'provider'),
                name='unique_social_user_provider',
            ),
        ]
        ordering = ('provider',)

    def __str__(self):
        return f'{self.provider}:{self.issuer}:{self.subject}'


class OAuthLoginAttempt(models.Model):
    provider = models.CharField(max_length=20, choices=SocialIdentity.Provider.choices)
    state_digest = models.CharField(max_length=64, unique=True)
    code_verifier = models.CharField(max_length=128)
    nonce = models.CharField(max_length=128)
    next_path = models.CharField(max_length=500, default='/profile')
    linking_user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name='oauth_link_attempts',
    )
    # SHA-256 (base64url) of a verifier held only by the browser tab that
    # started a sign-in. Required for login attempts, blank for link attempts.
    client_challenge = models.CharField(max_length=43, blank=True, default='')
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ('-created_at',)


class OAuthExchangeCode(models.Model):
    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name='oauth_exchange_codes',
    )
    token_digest = models.CharField(max_length=64, unique=True)
    client_challenge = models.CharField(max_length=43, blank=True, default='')
    # Set when redeeming this code claims ``user``, an unverified account (see
    # apps.users.oauth.claim_unverified_account): the provider identity that
    # verified the account's address. Nothing about the account changes until
    # the browser that started the sign-in redeems the code.
    claim_provider = models.CharField(
        max_length=20, choices=SocialIdentity.Provider.choices, blank=True, default=''
    )
    claim_issuer = models.CharField(max_length=255, blank=True, default='')
    claim_subject = models.CharField(max_length=255, blank=True, default='')
    claim_email = models.EmailField(blank=True, default='')
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ('-created_at',)


class OAuthLinkExchangeCode(models.Model):
    """Short-lived provider identity awaiting confirmation by the JWT user."""

    linking_user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name='oauth_link_exchange_codes',
    )
    provider = models.CharField(max_length=20, choices=SocialIdentity.Provider.choices)
    issuer = models.CharField(max_length=255, blank=True)
    subject = models.CharField(max_length=255)
    email = models.EmailField(blank=True)
    email_verified = models.BooleanField(default=False)
    token_digest = models.CharField(max_length=64, unique=True)
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ('-created_at',)


class AuthSession(models.Model):
    """One signed-in session: every token rotated from one sign-in shares its sid.

    A token that carries a session id is accepted only while its row exists
    and is not revoked, so expired rows can be deleted at any time (see
    ``prune_expired``) without reviving a session.
    """

    class RevocationReason(models.TextChoices):
        LOGOUT = 'logout', _('Signed out')
        SIGN_OUT_EVERYWHERE = 'revoke_all', _('All sessions ended')
        TOKEN_REUSE = 'token_reuse', _('Replaced refresh token used again')

    sid = models.CharField(max_length=32, unique=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='auth_sessions')
    created_at = models.DateTimeField(auto_now_add=True)
    # No token of this session can be accepted after this time.
    expires_at = models.DateTimeField(db_index=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revocation_reason = models.CharField(
        max_length=20, choices=RevocationReason.choices, blank=True, default=''
    )

    class Meta:
        ordering = ('-created_at',)

    def __str__(self):
        return f'Session {self.pk} of user {self.user_id}'

    @classmethod
    def active_for(cls, sid: str):
        """Rows that keep the tokens carrying ``sid`` usable."""
        return cls.objects.filter(sid=sid, revoked_at__isnull=True)

    @classmethod
    def revoke(cls, sid: str, user_id, reason: str, *, using=None) -> int:
        manager = cls.objects.using(using) if using else cls.objects
        return manager.filter(sid=sid, user_id=user_id, revoked_at__isnull=True).update(
            revoked_at=timezone.now(), revocation_reason=reason
        )

    @classmethod
    def prune_expired(cls, *, user=None, now=None) -> int:
        queryset = cls.objects.filter(expires_at__lte=now or timezone.now())
        if user is not None:
            queryset = queryset.filter(user=user)
        deleted, _ = queryset.delete()
        return deleted
