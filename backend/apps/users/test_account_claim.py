"""Contract C-B 6: an OAuth sign-in claims an unverified account with its address.

Someone may register an address they do not control (account pre-hijacking).
When the provider proves who controls that address, that person gets the
account; everything the registrant set up is removed.

The claim is part of a sign-in the person completes: it runs only when the
browser that started the sign-in redeems its code, never in the callback.
"""

import hashlib
import logging
from datetime import timedelta
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import pytest
from django.contrib.admin.models import CHANGE, LogEntry
from django.contrib.contenttypes.models import ContentType
from django.db import connection
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from .models import AuthSession, OAuthExchangeCode, OAuthLinkExchangeCode, SocialIdentity, User
from .oauth import (
    AccountClaimPending,
    OAuthError,
    ProviderIdentity,
    claim_unverified_account,
    provider_verified_account_email,
    resolve_social_user,
)
from .test_oauth import (
    CLIENT_CHALLENGE,
    CLIENT_VERIFIER,
    OAUTH_SETTINGS,
    _callback_fragment,
    _client_challenge,
    _exchange,
    _start,
)
from .test_sessions import PASSWORD, _run_concurrently, bearer, login, refresh

GOOGLE = 'https://accounts.google.com'
ADDRESS = 'sam@example.test'


@pytest.fixture(autouse=True)
def oauth_settings(settings):
    settings.OAUTH_PROVIDERS = OAUTH_SETTINGS


@pytest.fixture
def registered(db):
    """An unverified account someone created with a password."""
    return User.objects.create_user('registrant', ADDRESS, PASSWORD)


def provider_identity(*, email=ADDRESS, verified=True, subject='google-owner', issuer=GOOGLE):
    return ProviderIdentity(subject=subject, issuer=issuer, email=email, email_verified=verified)


def oauth_callback(identity, provider='google', challenge=CLIENT_CHALLENGE):
    client = APIClient()
    state = _start(client, provider, challenge)
    with patch('apps.users.views.exchange_provider_code', return_value=identity):
        response = client.get(
            reverse('oauth-callback', args=[provider]),
            {'state': state, 'code': 'provider-code'},
        )
    assert response.status_code == 302
    return client, response


def oauth_sign_in(identity, provider='google'):
    client, response = oauth_callback(identity, provider)
    fragment = _callback_fragment(response)
    assert 'code' in fragment, response['Location']
    assert fragment['client_challenge'] == [CLIENT_CHALLENGE]
    exchange = _exchange(client, fragment['code'][0])
    assert exchange.status_code == 200
    return exchange.data


def callback_error(response):
    return parse_qs(urlparse(response['Location']).query).get('error', [None])[0]


def assert_untouched(account):
    account.refresh_from_db()
    assert account.check_password(PASSWORD)
    assert account.email_verified is False
    assert not SocialIdentity.objects.filter(user=account, subject='google-owner').exists()
    assert not LogEntry.objects.filter(object_id=str(account.pk)).exists()


def pending_claim_code(account, identity, provider='google', challenge=CLIENT_CHALLENGE):
    """Run the callback of a sign-in that would claim ``account``; return its client and code."""
    client, response = oauth_callback(identity, provider, challenge)
    fragment = _callback_fragment(response)
    assert 'code' in fragment, response['Location']
    pending = OAuthExchangeCode.objects.get(user=account, used_at__isnull=True)
    assert pending.claim_provider == provider
    assert (pending.claim_issuer, pending.claim_subject, pending.claim_email) == (
        identity.issuer,
        identity.subject,
        identity.email,
    )
    return client, fragment['code'][0]


@pytest.mark.django_db
def test_provider_verified_owner_claims_an_unverified_account(
    registered, caplog, django_capture_on_commit_callbacks
):
    registrant_session = login(APIClient(), registered)
    # Sign-in methods and requests the registrant set up must not survive.
    registrant_github = SocialIdentity.objects.create(
        user=registered,
        provider='github',
        issuer='https://github.com',
        subject='registrant-github',
        email='registrant@elsewhere.test',
        email_verified=True,
    )
    pending_link = OAuthLinkExchangeCode.objects.create(
        linking_user=registered,
        provider='microsoft',
        subject='registrant-microsoft',
        token_digest=hashlib.sha256(b'pending-link').hexdigest(),
        expires_at=timezone.now() + timedelta(minutes=5),
    )

    with (
        caplog.at_level(logging.INFO, logger='apps.users'),
        django_capture_on_commit_callbacks(execute=True),
    ):
        signed_in = oauth_sign_in(provider_identity())

    # The same account, now the owner's: nobody else's credentials work.
    assert User.objects.count() == 1
    registered.refresh_from_db()
    assert signed_in['user']['id'] == registered.pk
    assert signed_in['user']['email_verified'] is True
    assert signed_in['user']['has_password'] is False
    assert registered.email_verified is True
    assert not registered.has_usable_password()
    identities = list(SocialIdentity.objects.filter(user=registered))
    assert [(item.provider, item.subject) for item in identities] == [('google', 'google-owner')]
    assert not SocialIdentity.objects.filter(pk=registrant_github.pk).exists()
    pending_link.refresh_from_db()
    assert pending_link.expires_at <= timezone.now()

    stale = bearer(registrant_session['access']).get(reverse('profile'))
    assert stale.status_code == 401
    assert stale.json()['code'] == 'session_revoked'
    assert refresh(registrant_session['refresh']).status_code == 401
    assert (
        APIClient()
        .post(reverse('login'), {'email': ADDRESS, 'password': PASSWORD}, format='json')
        .status_code
        == 401
    )
    # The owner is signed in normally, in a session of their own.
    profile = bearer(signed_in['access']).get(reverse('profile'))
    assert profile.status_code == 200
    assert profile.data['email_verified'] is True
    assert AuthSession.objects.filter(user=registered, revoked_at__isnull=True).count() == 1

    # Audit: the admin history of the account, and a log line without
    # personal data.
    entry = LogEntry.objects.get(
        content_type=ContentType.objects.get_for_model(User), object_id=str(registered.pk)
    )
    assert entry.action_flag == CHANGE
    assert entry.user_id == registered.pk
    assert 'claimed' in entry.get_change_message()
    assert 'Google' in entry.get_change_message()
    claim_logs = [record for record in caplog.records if 'claimed' in record.getMessage()]
    assert len(claim_logs) == 1
    assert ADDRESS not in caplog.text
    assert 'registrant' not in caplog.text


@pytest.mark.django_db
@pytest.mark.parametrize(
    'provider, identity',
    [
        ('google', provider_identity(verified=False)),
        (
            'microsoft',
            provider_identity(
                verified=False,
                subject='microsoft-owner',
                issuer='https://login.microsoftonline.com/tenant/v2.0',
            ),
        ),
    ],
)
def test_an_unverified_provider_email_claims_nothing(registered, provider, identity):
    _, response = oauth_callback(identity, provider)
    assert callback_error(response) == 'verified_email_required'
    assert_untouched(registered)
    assert User.objects.count() == 1


@pytest.mark.django_db
def test_a_different_address_claims_nothing(registered):
    signed_in = oauth_sign_in(provider_identity(email='someone-else@example.test'))
    assert signed_in['user']['id'] != registered.pk
    assert signed_in['user']['email_verified'] is True
    assert_untouched(registered)


@pytest.mark.django_db
def test_a_look_alike_address_claims_nothing(registered):
    # Under Unicode-aware collations PostgreSQL matches 'ſ' (long s) to 's'
    # case-insensitively (UPPER('ſ') is 'S'). The test databases use the C
    # collation, so simulate that match; the claim must still refuse it.
    look_alike = provider_identity(email='ſam@example.test')
    original_filter = User.objects.filter

    def unicode_aware_filter(*args, **kwargs):
        if kwargs.get('email__iexact') == look_alike.email:
            kwargs['email__iexact'] = ADDRESS
        return original_filter(*args, **kwargs)

    with patch.object(User.objects, 'filter', side_effect=unicode_aware_filter):
        _, response = oauth_callback(look_alike)
    assert callback_error(response) == 'account_exists'
    assert_untouched(registered)
    assert User.objects.count() == 1
    assert not provider_verified_account_email(registered, look_alike)
    assert provider_verified_account_email(registered, provider_identity(email=ADDRESS.upper()))


@pytest.mark.django_db
def test_a_verified_account_keeps_the_account_exists_rule(registered):
    User.objects.filter(pk=registered.pk).update(email_verified=True)
    _, response = oauth_callback(provider_identity())
    assert callback_error(response) == 'account_exists'
    registered.refresh_from_db()
    assert registered.check_password(PASSWORD)
    assert not SocialIdentity.objects.filter(user=registered).exists()
    assert not LogEntry.objects.exists()


@pytest.mark.django_db
@pytest.mark.parametrize(
    'flags', [{'is_staff': True}, {'is_superuser': True}, {'is_active': False}]
)
def test_staff_and_disabled_accounts_are_never_claimed(registered, flags):
    User.objects.filter(pk=registered.pk).update(**flags)
    _, response = oauth_callback(provider_identity())
    assert callback_error(response) == 'account_exists'
    registered.refresh_from_db()
    assert registered.check_password(PASSWORD)
    assert registered.email_verified is False
    assert not SocialIdentity.objects.filter(user=registered).exists()
    assert not LogEntry.objects.exists()


@pytest.mark.django_db
def test_linking_never_claims_another_account(registered):
    """An authenticated link attaches to the caller, never to the address's owner."""
    caller = User.objects.create_user('caller', 'caller@example.test', PASSWORD)
    linked = resolve_social_user('google', provider_identity(), linking_user=caller)
    assert linked.pk == caller.pk
    caller.refresh_from_db()
    # The provider verified another address than the caller's.
    assert caller.email_verified is False
    assert_untouched(registered)


@pytest.mark.django_db
def test_linking_a_provider_that_verified_the_account_address_verifies_it(registered):
    resolve_social_user(
        'github',
        provider_identity(subject='github-owner', issuer='https://github.com', verified=False),
        linking_user=registered,
    )
    registered.refresh_from_db()
    assert registered.email_verified is False

    resolve_social_user('google', provider_identity(email=ADDRESS.upper()), linking_user=registered)
    registered.refresh_from_db()
    assert registered.email_verified is True
    # Linking is not a claim: the account keeps its password.
    assert registered.check_password(PASSWORD)


@pytest.mark.django_db
def test_returning_provider_sign_in_verifies_a_matching_address(registered):
    SocialIdentity.objects.create(
        user=registered,
        provider='google',
        issuer=GOOGLE,
        subject='google-owner',
        email='old-address@example.test',
        email_verified=True,
    )
    signed_in = oauth_sign_in(provider_identity())
    assert signed_in['user']['id'] == registered.pk
    assert signed_in['user']['email_verified'] is True
    registered.refresh_from_db()
    # The identity was already linked: nothing is claimed or removed.
    assert registered.check_password(PASSWORD)
    assert not LogEntry.objects.exists()


@pytest.mark.django_db
def test_new_provider_accounts_start_verified():
    signed_in = oauth_sign_in(provider_identity(email='brand-new@example.test'))
    account = User.objects.get(email='brand-new@example.test')
    assert account.email_verified is True
    assert signed_in['user']['email_verified'] is True
    assert not LogEntry.objects.exists()


@pytest.mark.django_db
def test_a_failed_claim_changes_nothing(registered):
    session = login(APIClient(), registered)
    client, code = pending_claim_code(registered, provider_identity())
    with (
        patch(
            'apps.users.oauth.SocialIdentity.objects.create',
            side_effect=RuntimeError('link failed'),
        ),
        pytest.raises(RuntimeError),
    ):
        _exchange(client, code)
    assert_untouched(registered)
    assert bearer(session['access']).get(reverse('profile')).status_code == 200


@pytest.mark.django_db
@pytest.mark.parametrize('verifier', [None, 'not-the-verifier-of-this-sign-in'])
def test_the_callback_alone_never_claims_an_account(registered, verifier):
    """A page can send the owner's browser through sign-in with a challenge it chose.

    The callback runs without the owner noticing (a provider that remembers
    its consent redirects straight back), but the owner's browser holds no
    verifier for that challenge, so the sign-in never completes and the
    account must stay exactly as it was.
    """
    registrant_session = login(APIClient(), registered)
    registrant_microsoft = SocialIdentity.objects.create(
        user=registered,
        provider='microsoft',
        issuer='https://login.microsoftonline.com/tenant/v2.0',
        subject='registrant-microsoft',
    )
    chosen_challenge = _client_challenge('verifier-only-the-page-knows-0123456789abcdef')
    owner_github = provider_identity(subject='github-owner', issuer='https://github.com')

    client, callback = oauth_callback(owner_github, 'github', chosen_challenge)
    code = _callback_fragment(callback)['code'][0]
    if verifier is not None:
        exchange = _exchange(client, code, verifier)
        assert exchange.status_code == 400
        assert exchange.data['code'] == 'invalid_verifier'
        # The code is spent: it cannot be redeemed again with another verifier.
        assert _exchange(client, code, CLIENT_VERIFIER).data['code'] == 'invalid_exchange'

    registered.refresh_from_db()
    assert registered.check_password(PASSWORD)
    assert registered.email_verified is False
    assert list(SocialIdentity.objects.filter(user=registered)) == [registrant_microsoft]
    assert not LogEntry.objects.exists()
    assert bearer(registrant_session['access']).get(reverse('profile')).status_code == 200
    assert refresh(registrant_session['refresh']).status_code == 200


@pytest.mark.django_db
def test_resolving_a_claimable_identity_changes_nothing(registered):
    with pytest.raises(AccountClaimPending) as pending:
        resolve_social_user('google', provider_identity())
    assert pending.value.user_id == registered.pk
    assert_untouched(registered)
    assert not SocialIdentity.objects.exists()


def _verify_account(account):
    User.objects.filter(pk=account.pk).update(email_verified=True)


def _change_email(account):
    User.objects.filter(pk=account.pk).update(email='renamed@example.test')


def _make_staff(account):
    User.objects.filter(pk=account.pk).update(is_staff=True)


def _link_identity_elsewhere(account):
    other = User.objects.create_user('other', 'other@example.test', PASSWORD)
    SocialIdentity.objects.create(
        user=other, provider='google', issuer=GOOGLE, subject='google-owner'
    )


@pytest.mark.django_db
@pytest.mark.parametrize(
    'change', [_verify_account, _change_email, _make_staff, _link_identity_elsewhere]
)
def test_a_claim_is_checked_again_when_its_code_is_redeemed(registered, change):
    client, code = pending_claim_code(registered, provider_identity())
    change(registered)

    exchange = _exchange(client, code)
    assert exchange.status_code == 400
    assert exchange.data['code'] == 'expired'
    assert 'access' not in exchange.data
    registered.refresh_from_db()
    assert registered.check_password(PASSWORD)
    assert not SocialIdentity.objects.filter(user=registered).exists()
    assert not LogEntry.objects.exists()
    # The code is spent even though the claim was refused.
    assert _exchange(client, code).data['code'] == 'invalid_exchange'


@pytest.mark.django_db
def test_a_disabled_account_cannot_be_claimed_through_a_pending_code(registered):
    client, code = pending_claim_code(registered, provider_identity())
    User.objects.filter(pk=registered.pk).update(is_active=False)
    exchange = _exchange(client, code)
    assert exchange.status_code == 403
    assert exchange.data['code'] == 'account_inactive'
    registered.refresh_from_db()
    assert registered.check_password(PASSWORD)
    assert not LogEntry.objects.exists()


@pytest.mark.django_db(transaction=True)
def test_concurrent_claims_take_the_account_over_once():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-claim', ADDRESS, PASSWORD)

    def claim():
        try:
            return claim_unverified_account('google', provider_identity(), account.pk).pk
        except OAuthError as exc:
            return exc.code

    # The second claim waits for the account lock, then finds the account
    # verified and the identity linked: it changes nothing.
    assert sorted(_run_concurrently(claim, claim), key=str) == sorted(
        [account.pk, 'expired'], key=str
    )
    account.refresh_from_db()
    assert account.email_verified is True
    assert not account.has_usable_password()
    assert SocialIdentity.objects.filter(user=account).count() == 1
    assert LogEntry.objects.filter(object_id=str(account.pk)).count() == 1


@pytest.mark.django_db(transaction=True)
def test_password_sign_in_racing_a_claim_gets_no_usable_session():
    if connection.vendor != 'postgresql':
        pytest.skip('Concurrent row locks require PostgreSQL.')
    account = User.objects.create_user('race-login', ADDRESS, PASSWORD)
    login_response, claimed = _run_concurrently(
        lambda: APIClient().post(
            reverse('login'), {'email': ADDRESS, 'password': PASSWORD}, format='json'
        ),
        lambda: claim_unverified_account('google', provider_identity(), account.pk).pk,
    )
    assert claimed == account.pk
    if login_response.status_code == 200:
        # Issued from the old password: refused like any earlier session.
        assert bearer(login_response.data['access']).get(reverse('profile')).status_code == 401
        assert refresh(login_response.data['refresh']).status_code == 401
    else:
        assert login_response.status_code == 401
