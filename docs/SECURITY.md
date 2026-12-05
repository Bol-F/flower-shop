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

## Residual risks

- Sign-out, sign-out everywhere, and provider unlink revoke refresh tokens
  only. An access token already issued stays valid until it expires, at most
  60 minutes later. A password change does end access tokens, because they are
  bound to the password hash.
- Refresh tokens are single-use, but reuse of a rotated token is only refused.
  It does not revoke the rest of that session, so whoever rotates a stolen
  refresh token first keeps the session.
- Registration does not verify email ownership. Anyone can register with
  another person's address. That person's later OAuth sign-in then returns
  `account_exists` instead of linking. This email squatting is not addressed.
- The frontend stores JWTs in `localStorage`, so an XSS flaw on the storefront
  origin could read them. A same-origin HttpOnly cookie session is
  recommended before handling real customers.
- Anyone who knows a staff email can keep that account's admin sign-in
  blocked by spending its attempt budget. While Redis is unreachable, each
  process counts admin attempts separately.

Remaining acceptance work includes real provider sandbox validation, proxy
and TLS verification, token storage review for any future same-origin session
topology, and operator procedures for settlement and refunds.
