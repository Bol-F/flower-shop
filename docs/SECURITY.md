# Defensive security review

This review covers the local branch, source, locked package graphs, and isolated
tests. Production perimeter controls and merchant accounts require staging
verification.

| ID | Severity | Finding and disposition |
| --- | --- | --- |
| S-01 | Critical | The original lockfile pinned an affected Next.js build. The upgrade pins Next.js and matching lint config at 16.4.5. It also takes a patched sharp and overrides the affected source map dependency. [Next.js advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) · [sharp advisory](https://github.com/lovell/sharp/security/advisories/GHSA-wq5f-xc86-pv6w) |
| S-02 | Critical | The development lockfile also had a Windows `cross-spawn` advisory. Targeted development package updates cleared the full npm audit. [Maintainer advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| S-03 | Medium | Notification console messages contained addresses, phone numbers, and support text. The console now logs event identifiers. Notification records remain behind the existing staff model permission. |
| S-04 | Medium | Production request throttles used a cache local to each process. Production now shares Redis across instances. Confirm proxy count and ingress rate limits in staging. |
| S-05 | Low | Some authenticated API responses omitted an explicit cache rule. These responses now use `private, no-store`. |

## December 2026 review

| ID | Severity | Finding and disposition |
| --- | --- | --- |
| S-06 | High | The Payme IP allowlist compared `REMOTE_ADDR`, which behind a platform proxy is the proxy itself, so every Paycom callback would be rejected and online payments could not complete. The allowlist now uses the client address resolved through `API_THROTTLE_PROXY_COUNT` (`apps/common/client_ip.py`), rejects a forwarding chain shorter than that count, and accepts CIDR entries. Production refuses to start with an allowlist, a count of `0`, and a platform proxy marker. |
| S-07 | High | Django admin (including the product list's inline stock column) and the product API wrote back an absolute stock value read before the edit. A save could undo concurrent checkout reservations and allow overselling. The API now requires `expected_stock` (compare-and-set, `409` on mismatch) or a relative `stock_adjustment`. Admin stock is read-only and changes only by a relative adjustment under a row lock. Other edits never write stock, and `seed_demo` no longer resets existing stock without `--reset`. |
| S-08 | High | A stolen access token was enough to link an attacker's provider identity, which then kept signing in after the token expired or the password changed. Linking now needs the current password, or for accounts without one a sign-in within `OAUTH_LINK_REAUTH_SECONDS`. Customers can disconnect a provider (`DELETE /api/auth/oauth/{provider}/`), which ends every session; superusers can delete an identity in Django admin with the same effect. |
| S-09 | High | Frontend: the staff support inbox fell back to the first conversation in the list as the reply target, so a poll that reordered the list could send a draft to a different customer. The recipient is now set only by loading the inbox or selecting a conversation, and drafts are kept per conversation. |
| S-10 | Medium | OAuth login CSRF: a sign-in code from the attacker's own provider login could be redeemed in a victim's browser, signing the victim into the attacker's account. Sign-in now carries a `client_challenge` from the starting tab, and the exchange requires the matching `client_verifier`. A wrong verifier consumes the code. |
| S-11 | Medium | Sign-out only cleared browser storage; the refresh token stayed usable for up to 7 days. `POST /api/auth/logout/` now blacklists it and `POST /api/auth/logout-all/` revokes every refresh token of the account. Refresh is also refused once a session is older than `AUTH_SESSION_MAX_AGE_DAYS`. |
| S-12 | Medium | The Django admin sign-in form had no attempt limit. Attempts are now counted per client address and per submitted account in the shared cache (`ADMIN_LOGIN_ATTEMPT_LIMIT` per `ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS`); once either budget is spent the form is refused before the password is checked. |
| S-13 | Medium | Frontend: on a shared device the customer support widget kept the previous account's messages and draft after a sign-out and another sign-in, and a late response for the previous account could still be shown. The widget is now remounted per account, discarding that state. |
| S-14 | Medium | Review bodies had no length limit, and every product page returned all reviews. A body is now limited to 2000 characters by the API and a database constraint (existing longer bodies were truncated by migration), and the summary returns only the 10 newest reviews with further pages on request. |

The review checked model permissions, order ownership, write serializers,
OAuth exchange and linking, JWT refresh, callback authentication and replay,
frontend response headers, and the private database role boundary. Tests cover
ordering and concurrency on PostgreSQL, including attempts to read another
customer's order. The new tables follow the existing RLS and grant policy.

Bandit flagged the Click protocol's required MD5 signature calculation. It
remains isolated in the adapter with constant time comparison and callback
validation. The assistant HTTP call flagged by Bandit supplies an explicit
bounded timeout. Neither scanner output establishes a remotely reachable flaw.

## December 5, 2026 second round

| ID | Severity | Finding and disposition |
| --- | --- | --- |
| S-15 | High | Sign-out, sign-out everywhere and provider unlink ended refresh tokens only, so a stolen access token kept working for up to 60 minutes. Every token now carries a session id (`sid`) recorded in `users_authsession`, a private table under the RLS and grant policy. Authentication rejects a token of an ended or unknown session, or a token without a `sid` issued before the account's last "sign out everywhere", with `401 session_revoked`, in the same single query that loads the user. A malformed `sid` is refused rather than treated as a legacy token. |
| S-16 | High | Reuse of a rotated refresh token was only refused, so whoever rotated a stolen token first kept the session. A replaced token presented again more than `REFRESH_TOKEN_REUSE_GRACE_SECONDS` (default 30) after rotation now ends the whole session (`token_reused`), including the newest tokens of whoever holds it. Within the grace window nothing is revoked and no tokens are issued (`token_rotated`), so two tabs refreshing at once do not sign each other out. |
| S-17 | Medium | The API sign-in endpoint was limited only by a per-address throttle (5/minute). Failed attempts are now also counted per account and per client address in the shared cache (`LOGIN_ATTEMPT_LIMIT` per `LOGIN_ATTEMPT_WINDOW_SECONDS`), with the counters of S-12 generalised in `apps/common/login_limit.py`. Once either budget is spent, `429 login_rate_limited` with `Retry-After` is returned before the password is checked. The account budget follows the stored account, so other spellings of the address share it; successful and refused attempts use none, and a successful sign-in clears the account's failures. |
| S-18 | High | Account pre-hijacking: registration did not prove control of the address, and the real owner's later provider sign-in was refused with `account_exists`, leaving whoever registered first in control. Accounts now record `email_verified`, set by a signed verification link (holding the account id and a keyed fingerprint of the current address, expiring after `EMAIL_VERIFICATION_TTL_HOURS`) or by a provider that verified the same address. A Google or GitHub sign-in with a verified address claims an unverified customer account, but only when the browser that started the sign-in redeems its code: under the account lock every session, pending sign-in and account link ends, the password and every other provider identity are removed, and the claim is written to the admin history and to the log without personal data. Verified, disabled, staff and superuser accounts are never claimed and keep `account_exists`. Changing an email in Django admin resets `email_verified`. New verification emails are limited to 3 per hour and 5 per day per account. |
| S-19 | Medium | Disconnecting a provider ended sessions and sign-in codes but left pending account-link codes and link attempts usable, so a link started with a stolen token could still be finished after the owner removed a provider. Unlink now expires them too, as a password change already did. |
| S-20 | Medium | A request authenticated just before "sign out everywhere" committed could wait for the account lock and then still change the password, disconnect a provider, set a first password or finish an account link, and receive a fresh session. These views now check the caller's session again under the account lock and answer `401 session_revoked` without changing anything. |
| S-21 | Low | Frontend: the Content Security Policy allowed images from any `https:` origin and from `blob:` in production, so injected markup could send page data to any host through an image URL. `img-src` now allows only the storefront, `data:`, the API origin and the three OpenStreetMap tile hosts the delivery map uses; `blob:` and `'unsafe-eval'` remain development-only. `connect-src` stays limited to the storefront, the API and the OpenStreetMap address search. |
| S-22 | Low | Frontend: signing in again over a stored session, for example with a provider while already signed in, replaced the tokens in the browser but left the earlier session alive on the server. The storefront now ends that session after storing the new pair, unless both belong to the same session. |

Regression tests for S-15 to S-20 are in `apps/users/test_session_revocation.py`,
`test_login_limit.py`, `test_account_claim.py`, `test_email_verification.py`
and `test_set_password.py`, and `apps/common/test_login_limit.py`. The
concurrency cases (parallel refreshes, sign-out racing refresh, concurrent
claims, revocation queued behind sign-in) run only on PostgreSQL and skip on
SQLite. `frontend/next.config.test.ts` covers S-21 and
`frontend/lib/api.session.test.ts` covers S-22 and the client's handling of
the new session codes.

## Residual risks

- **Token storage.** The storefront keeps access and refresh tokens in
  `localStorage`, so script running on the storefront origin (an XSS flaw)
  can read them. An HttpOnly cookie session needs the storefront and the API
  on one site, for example behind one domain or a same-origin proxy; the
  recommended Vercel and Render deployment puts them on different sites. What
  limits the impact now: sign-out and "sign out everywhere" end stolen access
  and refresh tokens at once (S-15); once a stolen refresh token has been
  rotated by either holder, the other holder's next refresh after the grace
  window ends the session for both (S-16); access tokens live 60 minutes and
  a session at most `AUTH_SESSION_MAX_AGE_DAYS` (30) from sign-in; changing
  the password or sign-in methods needs the current password or a recent
  sign-in; and the CSP limits images and API requests to known origins
  (S-21). The CSP still allows `'unsafe-inline'` scripts, which Next.js's own
  inline scripts need when no nonce is used, so it does not stop an injected
  inline script, and it does not restrict navigation.
- **Refresh reuse needs the old token to come back.** If a refresh token is
  stolen and the customer's browser never refreshes again (the tab was
  closed), the thief keeps the session until it reaches
  `AUTH_SESSION_MAX_AGE_DAYS` or the customer signs out everywhere or changes
  the password.
- **Tokens from before session ids.** They carry no `sid`. Until they expire
  (at most one refresh lifetime, 7 days, after the upgrade) only ending every
  session of the account ("sign out everywhere", a password change) ends them
  early, and a replayed one is refused without ending anything.
- **Unverified accounts.** They can sign in with their password and order;
  verification only decides whether a provider sign-in may claim the
  account. A customer who registered their own address and never confirmed
  it loses that password when they later sign in with Google or GitHub, and
  must set a new one. Claims trust Google's `email_verified` claim and
  GitHub's verified email list. Without `DEFAULT_FROM_EMAIL` and a working
  email backend no verification links are sent, so every new account stays
  unverified and claimable.
- **Sign-in lockout.** Anyone who knows an address can keep that account's
  password sign-in to the API, and a staff account's Django admin sign-in,
  blocked by spending its failed-attempt budget (10 per 15 minutes by
  default). Provider sign-in is not affected. While Redis is unreachable,
  each process counts attempts separately, so the effective limit is
  multiplied by the number of processes.

Remaining acceptance work includes real provider sandbox validation, proxy
and TLS verification, token storage review for any future same-origin session
topology, and operator procedures for settlement and refunds, including
reconciling Click refunds recorded in Django admin with the Click merchant
cabinet.
