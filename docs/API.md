# Bloom & Petal API Reference

Example base URL: `https://api.example.com`. Replace it with your own backend
origin; the examples are illustrative, not live credentials or transactions.

JSON endpoints use `Content-Type: application/json`. Authenticated endpoints
expect `Authorization: Bearer <access-token>`. Password and OAuth login both
issue the same SimpleJWT access/refresh pair.

## Authentication

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register/` | No | Create an email/password account |
| `POST` | `/api/auth/login/` | No | Issue JWTs and return the profile |
| `POST` | `/api/auth/token/refresh/` | No | Rotate a refresh token and issue a new access token |
| `POST` | `/api/auth/logout/` | Refresh token in body | End one session (its refresh and access tokens) |
| `POST` | `/api/auth/logout-all/` | JWT | End every session of the account |
| `GET/PATCH` | `/api/auth/profile/` | JWT | Read/update profile and connected providers |
| `POST` | `/api/auth/profile/password/` | JWT | Change password and receive a new token pair |
| `POST` | `/api/auth/profile/password/set/` | JWT + recent sign-in | Give an account without a password its first one |
| `POST` | `/api/auth/email/verify/` | No (token in body) | Confirm the account's email address |
| `POST` | `/api/auth/email/verification/` | JWT | Email a new verification link |
| `GET` | `/api/auth/oauth/providers/` | No | Provider capability list |
| `GET` | `/api/auth/oauth/{provider}/start/` | No | Begin OAuth login with a backend redirect |
| `POST` | `/api/auth/oauth/{provider}/link/` | JWT + step-up | Begin authenticated account linking |
| `DELETE` | `/api/auth/oauth/{provider}/` | JWT + step-up | Disconnect a provider and receive a new token pair |
| `GET` | `/api/auth/oauth/{provider}/callback/` | Provider | Backend callback registered with the provider |
| `POST` | `/api/auth/oauth/exchange/` | No | Consume the one-time frontend code and issue JWTs |
| `POST` | `/api/auth/oauth/link/exchange/` | JWT | Finalize a one-time account-link code for its initiating user |

Supported provider path values are `google`, `github`, and `microsoft`.

### Sessions and sign-out

Access tokens live 60 minutes and refresh tokens 7 days. Refresh rotates the
refresh token and blacklists the old one. Access and refresh tokens are bound
to the current password hash, so a password change ends every earlier token.

Each sign-in (password login or OAuth exchange) starts a session: both tokens
carry `sid`, a random 32-character hex session id, recorded server-side in the
private `users_authsession` table. Rotation keeps the `sid`, and an access
token copies it from its refresh token. A password change, a first password,
a provider unlink and an account claim end every session of the account and
return a pair with a new `sid`. Registration issues no tokens; the client
signs in afterwards.

Ending a session takes effect at once, for access tokens too. Any request
that sends a bearer token whose session was ended, whose session row no
longer exists, whose `sid` is malformed, or which was issued before the
account's last "sign out everywhere", returns `401`, on public endpoints as
well (only `/api/auth/email/verify/` ignores the header):

```json
{"detail": "This sign-in session has ended. Please sign in again.", "code": "session_revoked"}
```

The session check is part of the query that already loads the user, so an
authenticated request still costs one query.

Tokens issued before session ids existed carry no `sid`. They keep working
until they expire unless every session of the account is ended (for example
by "sign out everywhere" or a password change). Rotating such a refresh
token starts a session for its successors; signing out with one blacklists
it, but its access token then lives until it expires.

Every refresh token carries `auth_time`: the Unix time of the sign-in that
started the session. Password login, OAuth exchange, password change, and an
account claim set it to the time of the request; a first password keeps the
caller's value; a provider unlink sets it for accounts with a password and
keeps it for accounts without one. Rotation copies it unchanged, and access
tokens carry it too. Refresh tokens issued before `auth_time` existed still
rotate, but rotation never extends their original expiry. Such a session
therefore ends at most one refresh lifetime (7 days) after the upgrade.

`POST /api/auth/token/refresh/` answers `401` with one of these codes:

| Code | Meaning | Client action |
| --- | --- | --- |
| `token_not_valid` | Malformed or expired token; a replaced token without a session id; the account was disabled or deleted; or the password hash was changed without ending the account's sessions (for example written directly to the database) | Sign in again |
| `session_expired` | The session is older than `AUTH_SESSION_MAX_AGE_DAYS` (default 30) | Sign in again |
| `session_revoked` | The session was signed out, or ended by "sign out everywhere", a password change, a first password, a provider unlink, or an account claim | Sign in again |
| `token_reused` | A refresh token replaced more than `REFRESH_TOKEN_REUSE_GRACE_SECONDS` (default 30) ago was presented again; the whole session has been ended, including the newest tokens of whoever holds them | Sign in again |
| `token_rotated` | The token was replaced within that grace window (another tab or a retried request); nothing was revoked | Retry with the newer refresh token, if this client stored one |

Rotation, sign-out and every revocation take the account's row lock first, so
concurrent refreshes of one token rotate it once.

`POST /api/auth/logout/` takes `{"refresh": "<refresh-token>"}`. No
`Authorization` header is needed: holding the token is the proof. It ends that
token's session, so its access token stops working at once, and returns `200`
with `{}`. Any unexpired refresh token of a session that is still active ends
it, including one that a refresh in another tab replaced moments earlier.
Once the session has ended, such a replaced token is just invalid (`401`). A
missing, blank, or oversized value returns `400`. An invalid, expired, or
access token returns `401`. Other sessions of the account keep working.

`POST /api/auth/logout-all/` requires a JWT and returns `204`. It ends every
session of the account, access tokens included, and expires its unused OAuth
sign-in codes. Both sign-out endpoints share the token refresh throttle
(10/minute).

`POST /api/auth/login/` counts failed attempts per account and per client
address: at most `LOGIN_ATTEMPT_LIMIT` (default 10) in each
`LOGIN_ATTEMPT_WINDOW_SECONDS` (default 900). Once either budget is spent the
request is refused before the password is checked, with `429` and a
`Retry-After` header in seconds (exposed to the browser through CORS):

```json
{"detail": "Too many failed sign-in attempts. Please wait, then try again.", "code": "login_rate_limited"}
```

A wrong password, or a correct one for a disabled account, uses one attempt
from both budgets. A successful sign-in uses none and clears that account's
failures; a request that is invalid before any password check uses none
either. The account budget follows the stored account, whatever spelling of
the address was submitted. A refused request uses no attempt, so a blocked
address cannot go on using up other accounts' budgets. The general sign-in
throttle (5/minute per client address) still applies.

`POST /api/auth/profile/password/` accepts `old_password`, `new_password`, and
`new_password_confirm`. On success it returns `200` with a fresh
`{"access": "...", "refresh": "..."}` pair for the caller (a new session).
Every earlier token and pending OAuth credential of the account stops working.
A wrong current password or failed validation returns `400` and issues no
tokens. If "sign out everywhere" ends the caller's session while the request
waits for the account lock, it returns `401 session_revoked` and changes
nothing; a provider unlink, a first password and finishing an account link
behave the same way.

### First password for a provider-only account

`POST /api/auth/profile/password/set/` with `{"new_password": "..."}` gives an
account without a usable password (created through a provider, or claimed;
see [Account claim](#account-claim)) its first password. The token's
`auth_time` must be within `OAUTH_LINK_REAUTH_SECONDS` (default 600), so the
customer signs in again with their provider first when that sign-in is older.

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{"access": "...", "refresh": "..."}` | Password set; every session and pending sign-in or account link of the account ended, and the caller continues in a new session with the same `auth_time` |
| `400` | `{"new_password": ["..."]}` | Django's password validators rejected it, or the field is missing or blank |
| `401` | `{"code": "session_expired", ...}` or `{"code": "session_revoked", ...}` | The account was disabled or its password changed during the request, or the caller's session was ended while it waited |
| `403` | `{"code": "reauthentication_required", ...}` | The sign-in is too old (or the token has no `auth_time`): sign in again with the provider |
| `409` | `{"code": "password_already_set", ...}` | The account has a password; change it instead |

`409` is checked before the sign-in age, and the validators run last. The
endpoint shares the password-change throttle (5/hour).

### Profile

`GET /api/auth/profile/` includes `has_password`, which is `false` for
accounts created through OAuth that never set a password, `email_verified`
(read-only), and `social_identities`. The same representation is the body of
the registration response and the `user` object of the login, OAuth exchange
and account-link exchange responses.

`email_verified` becomes `true` through a verification link (below), when a
provider that verified the account's address (compared exactly, ignoring
letter case) signs in to it or is linked to it, or through an
[account claim](#account-claim). Accounts created through a provider start
verified, because they need a provider-verified address. Changing an
account's email in Django admin sets it back to `false`. The profile API
cannot change the email.

`PATCH` validates a changed `city` against active cities. The value may be a
city name or slug in any letter case and is stored as the city's name. Any
other value, including an empty one, returns `400` (`Choose one of the cities
we deliver to.`). An unchanged city is accepted even if the shop no longer
delivers there. Registration validates `city` the same way and answers
`400 {"city": [...]}`; a registration that omits `city` keeps the default,
`Tashkent`.

### Email verification

Registration creates the account with `email_verified: false`. Once the
account is committed, and only when email delivery is configured
(`DEFAULT_FROM_EMAIL` plus an email backend; for SMTP, `EMAIL_HOST`), the
backend emails a link of the form:

```text
https://shop.example.com/verify-email#token=<signed-token>
```

The token travels in the URL fragment, which browsers do not send to the
storefront server or in a `Referer`; the storefront's `/verify-email` page
removes it from the address bar and history, then posts it to the API. It is
signed, expires after `EMAIL_VERIFICATION_TTL_HOURS` (default 48), and holds
the account id and a keyed fingerprint of the address rather than the address
itself, so it stops working if the email changes. The email is sent in the
account's language. Registration never fails because email is not configured
or the send fails; failures are logged with the account id and error type
only.

`POST /api/auth/email/verify/` with `{"token": "..."}` needs no sign-in and
ignores any `Authorization` header, so a stale bearer token cannot block it:

| Status | Body |
| --- | --- |
| `200` | `{"email_verified": true}`, also for a valid token of an account that is already verified |
| `400` | `{"code": "invalid_token", "detail": "..."}`: missing, malformed or tampered, for an address the account no longer has, or for a deleted or disabled account |
| `400` | `{"code": "expired_token", "detail": "..."}` |

It is throttled to 30 requests per hour per client address.

`POST /api/auth/email/verification/` (JWT, body `{}`) emails a new link and
returns `202 {}`. An account that is already verified gets
`409 {"code": "already_verified"}`, and `503 {"code": "email_unavailable"}`
means email is not configured or the send failed. It is limited to 3 per hour
and 5 per day per account, so whoever registered an address cannot keep
mailing its owner.

Migration `users.0017` marked existing accounts verified only when a linked
provider identity had verified the same address (ignoring letter case);
every other existing account starts unverified.

### Provider capabilities

```http
GET /api/auth/oauth/providers/
```

```json
{
  "providers": [
    {"id": "google", "enabled": true},
    {"id": "github", "enabled": false},
    {"id": "microsoft", "enabled": true}
  ]
}
```

### Browser OAuth login

The browser tab first creates a random verifier, keeps it in
`sessionStorage`, and computes `client_challenge`: the unpadded base64url
SHA-256 of the verifier (43 characters). Navigate the browser to:

```text
GET /api/auth/oauth/google/start/?next=/profile&client_challenge=<challenge>
```

A missing or malformed `client_challenge` redirects to the frontend callback
with `?error=invalid_request`. `next` must be a relative same-site path; unsafe
values are replaced with `/profile`. Django creates an expiring one-time
attempt, binds its hashed state to the initiating browser's HttpOnly/SameSite
session, and redirects to the provider with PKCE S256 and (for OIDC providers)
nonce. The provider returns to Django, not directly to Next.js. A valid state
copied to another browser is rejected.

After provider verification Django redirects to:

```text
https://shop.example.com/auth/callback#code=<opaque-one-time-code>&next=%2Fprofile&client_challenge=<challenge>
```

The fragment is not sent in the frontend HTTP request or referrer. Client code
removes it, finds the verifier stored for that challenge, and exchanges the
opaque code, which is not a JWT and expires after 60 seconds by default.
Exchange it once:

```http
POST /api/auth/oauth/exchange/
Content-Type: application/json

{"code": "opaque-one-time-code", "client_verifier": "<verifier>"}
```

```json
{
  "access": "<simplejwt-access>",
  "refresh": "<simplejwt-refresh>",
  "user": {
    "id": 42,
    "username": "flower-friend",
    "email": "friend@example.com",
    "has_password": false,
    "email_verified": true,
    "social_identities": [
      {"provider": "google", "email": "friend@example.com", "email_verified": true}
    ]
  }
}
```

The `user` object is shortened here; it has every field of the
[profile](#profile).

Invalid, expired, or already-used codes return `400` with code
`invalid_exchange`. The code is consumed before the verifier is compared. A
missing or wrong `client_verifier` returns `400` with code `invalid_verifier`,
and the code cannot be retried; the customer starts sign-in again. This binds
the sign-in to the browser tab that started it, so a code produced in another
browser cannot sign this one in. An inactive account returns `403`
`account_inactive`.

A sign-in attempt started before the `users.0015_oauth_client_challenge`
migration has no challenge. Its callback redirects with
`error=invalid_request`, and the customer starts again.

When the start or callback throttle is exceeded, Django redirects to the
frontend callback with `?error=rate_limited&message=...` instead of returning
JSON.

### Authenticated provider linking

Linking requires a step-up beyond the bearer token. An account with a usable
password must send it; a recent sign-in does not replace it. An account
without a password (OAuth only) sends `{}` and must have signed in within
`OAUTH_LINK_REAUTH_SECONDS` (default 600) according to the token's
`auth_time`.

```http
POST /api/auth/oauth/microsoft/link/
Authorization: Bearer <access-token>

{"password": "<current-password>"}
```

A failed step-up returns `403`:

```json
{"code": "reauthentication_required", "detail": "Confirm your current password to continue."}
```

OAuth-only accounts receive the detail `Please sign in again to continue.`
A successful start returns:

```json
{"authorization_url": "https://login.microsoftonline.com/..."}
```

Navigate to that URL. On success the backend redirects to
`/auth/callback#link_code=...`. The callback page submits that code with the
existing JWT to finish linking:

```http
POST /api/auth/oauth/link/exchange/
Authorization: Bearer <access-token>
Content-Type: application/json

{"code": "opaque-one-time-link-code"}
```

No social identity is changed before this authenticated finalization. The code
is accepted only for the active user who began the link and only once. A
successful response is `{ "user": { ... } }` with the refreshed
`social_identities` list. If the stable provider identity belongs to another
user, finalization fails with `identity_in_use`.

The backend never links a verified account by email alone. An email collision
with an account whose `email_verified` is `true` (or with a staff, superuser
or disabled account) returns `account_exists`, even if the provider marks the
email verified. The customer must sign in to the original account and use this
authenticated linking flow. New accounts require a provider-verified email.
Linking never claims another account, whatever its addresses.

### Account claim

Registration does not prove control of the address, so someone may register
another person's email first (account pre-hijacking). When an OAuth sign-in
brings a provider-verified email that matches an existing customer account
whose `email_verified` is `false` (compared exactly, ignoring letter case),
the person who controls the address claims it. Google and GitHub can report a
verified address; Microsoft sign-ins never count as verified, so they never
claim an account.

The callback changes nothing: anyone can send a browser through it. It only
records the pending claim on the one-time sign-in code. When the browser that
started the sign-in redeems that code at `POST /api/auth/oauth/exchange/`,
everything is checked again under the account lock. The backend then ends
every session, pending sign-in and pending account link of the account,
removes its password and every provider identity attached to it, links the
new identity, sets `email_verified: true`, and records the claim in the
account's Django admin history and in the application log (account id and
provider only). The exchange returns the usual pair and user, now with
`has_password: false` and `email_verified: true`. If the account was verified,
disabled, made staff or given another address in the meantime, or the
provider identity was linked elsewhere, the exchange returns
`400 {"code": "expired", ...}` and nothing changes.

The old password no longer works, including for a customer who registered
their own address but never confirmed it. Because the exchange counts as a
fresh sign-in, the customer can set a new password at once with
[`/api/auth/profile/password/set/`](#first-password-for-a-provider-only-account).
Staff, superuser and disabled accounts are never claimed. Orders and other
account data stay with the account.

### Disconnecting a provider

```http
DELETE /api/auth/oauth/github/
Authorization: Bearer <access-token>
Content-Type: application/json

{"password": "<current-password>"}
```

The step-up rules are the same as for linking, and a failure returns `403`
`reauthentication_required`. Other responses:

| Status | Code | Meaning |
| --- | --- | --- |
| `200` | | Identity removed; body is a new `{access, refresh}` pair |
| `401` | `session_expired` | The account was deactivated or its password changed during the request |
| `401` | `session_revoked` | The caller's session was ended, for example by "sign out everywhere" while this request waited |
| `404` | `not_linked` | The account has no identity for that provider, including unknown provider names |
| `409` | `last_login_method` | The account has no password and this is its only identity |

On success every session of the account ends at once, access tokens included,
along with its unused OAuth sign-in codes and pending account links, so
sessions the removed identity may have started end too. The caller continues
with the returned pair (a new session). For an account with a password its
`auth_time` is the time of this request; an OAuth-only account keeps the
`auth_time` of its current session. The endpoint uses the password-change
throttle (5/hour).

Superusers can also delete a social identity in Django admin. That ends every
session of the affected account and warns when the account is left with no
sign-in method.

## Catalog and marketplace

| Method | Endpoint | Notes |
| --- | --- | --- |
| `GET` | `/api/categories/` | Category list |
| `GET` | `/api/products/` | `search`, `category`, `city`, `vendor`, price, and ordering filters |
| `GET` | `/api/products/{slug}/` | Product detail and stock metadata |
| `GET` | `/api/marketplace/cities/` | Active cities with `slug`, `default_delivery_fee`, and `free_delivery_threshold` |
| `GET` | `/api/marketplace/vendors/` | Active vendors |
| `GET` | `/api/marketplace/couriers/` | Staff-only couriers |
| `POST` | `/api/marketplace/promo-codes/validate/` | Validate `{code, subtotal}`; with a customer's JWT it also refuses a code they have already used |
| `GET/POST` | `/api/marketplace/wishlist/` | List/add wishlist items |
| `DELETE` | `/api/marketplace/wishlist/{product_id}/` | Remove wishlist item |

Catalog list responses use `count`, `next`, `previous`, and `results`. Use
`page` to request another page and keep the original filter and sort parameters.
The default `page_size` is 12 and the maximum is 100. A null `next` marks the
last page.

### Staff stock changes

`POST /api/products/` needs `products.add_product`, and `PATCH` or `PUT` on
`/api/products/{slug}/` needs `products.change_product`. Checkout and
cancellations change stock concurrently, so an existing product's stock is
never written blindly. Send one of:

- `stock` together with `expected_stock`, the value the client loaded. If the
  stored stock differs, the API returns `409` and changes nothing:
  `{"code": "stock_conflict", "detail": "<message>", "expected_stock": ["<message>"]}`,
  where the message reads like `Stock is now 4, not 10: orders or cancellations changed it. Reload the product and try again.`
- `stock_adjustment`, a signed number of units applied to the stock at save
  time under a row lock. A result below zero returns `400`, for example
  `{"stock_adjustment": ["Only 2 in stock, so at most 2 can be removed."]}`.

`stock` without `expected_stock`, `expected_stock` without `stock`, or `stock`
with `stock_adjustment` returns `400`. Creating a product sets the initial
`stock` directly and rejects both update-only fields. Edits that do not
mention stock never write the stock column. Django admin follows the same rule;
see [stock changes](BUSINESS_RULES.md#stock).

## Cart, checkout, and orders

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET/DELETE` | `/api/cart/` | JWT | Read or clear cart |
| `POST` | `/api/cart/items/` | JWT | Add `{product_id, quantity}` |
| `PATCH/DELETE` | `/api/cart/items/{product_id}/` | JWT | Update/remove a line |
| `GET` | `/api/orders/delivery-zones/?city=tashkent` | No | Delivery choices |
| `POST` | `/api/orders/create/` | JWT | Create an order and reserve stock |
| `GET` | `/api/orders/` | JWT | Own orders; staff with `orders.view_order` sees all |
| `GET` | `/api/orders/{id}/` | JWT | Order detail |
| `POST` | `/api/orders/{id}/repeat/` | JWT | Add available items to cart |
| `POST` | `/api/orders/{id}/cancel/` | Owner or staff JWT | Cancel an order and record the decision |

### Cart and checkout limits

A cart line may hold at most `CART_MAX_ITEM_QUANTITY` units (default 10).
Adding or updating a line above the cap returns `400`
`{"quantity": ["You can order at most 10 of one item at a time."]}`. Repeated
adds count toward the same line, and a total above the cap returns
`{"quantity": ["You can order at most 10 of \"Lilies\" at a time."]}`. When
stock is lower than the cap, the stock message wins:
`["Only 4 item(s) available for \"Lilies\"."]`. Checkout checks every line
again. Guest merge and repeat order clamp quantities instead of failing.

A customer may hold at most `MAX_OPEN_CASH_ORDERS_PER_CUSTOMER` (default 3)
cash orders that are unpaid, not delivered or cancelled, and still reserve
stock. Another cash checkout with a payable total above zero returns `400`:

```json
{"payment_method": ["You can have at most 3 unpaid cash-on-delivery orders in progress. Wait until one is delivered or cancelled, or choose another payment method."]}
```

Card checkout and zero-total orders are not affected.

### Order list

`GET /api/orders/` is paginated like the catalog (`count`, `next`,
`previous`, `results`; `page`, `page_size` up to 100) and ordered newest
first, with the order ID breaking ties. It accepts these filters:

| Parameter | Value |
| --- | --- |
| `status`, `payment_method`, `payment_status` | One of the model's choices |
| `delivery_date` | `YYYY-MM-DD` |
| `delivery_zone`, `assigned_courier` | A positive ID, or `none` for orders without one |
| `city` | A city slug, or `none` |
| `needs_decision` | `true`: only orders that need a staff decision (refunded, or a failed payment once fulfillment started), the same set as the Django admin's `?attention=refund`; `false`: every other order |

An invalid value returns `400` keyed by the parameter name, and a `page` past
the last one returns `404`. For customers the filters only narrow their own
orders. The staff order screen in the storefront uses these parameters, so
`count` and the pages reflect the filters on the server.

### Repeat order

`POST /api/orders/{id}/repeat/` returns
`{cart, added: [{product, quantity}], adjusted: [...], skipped: [...]}`. Each
line is clamped to what still fits in the cart line: the lower of current
stock and the per-line cap, less the quantity already in the cart. `adjusted`
names products added with fewer units than the order had. `skipped` names
products that are unavailable or have no room left.

### Cancellation

`POST /api/orders/{id}/cancel/` accepts optional `reason` (up to 500
characters) and `restock` (boolean). The owner or staff with
`orders.change_order` may call it; the order-creation throttle (20/hour)
applies.

- Pending or confirmed orders: the owner or staff can cancel. A paid order
  returns `400` (`Paid orders require a refund before cancellation.`). If a
  provider transaction is attached or processing, it returns `400` until the
  provider settles it. Otherwise the open payment attempt is cancelled and the
  stock reservation is released once. `restock` is ignored.
- Preparing or courier picked up (and the legacy processing and shipped
  stages): only staff can cancel, and only when the payment is not `paid`,
  for example a refunded order or a refused cash delivery. `reason` and
  `restock` are required; omitting either returns `400`. `restock: true`
  returns the items to stock unless they were already released;
  `restock: false` writes them off and closes the reservation.
- A customer cancelling an order in fulfillment, or anyone cancelling a
  delivered order, gets `400`. Cancelling an already cancelled order returns
  it unchanged.

Every fulfillment status change and every cancellation writes an order
history row (`OrderEvent`) with the source, the acting user when there is
one, the previous and new status, and the note. Cancellations caused by a
refund, a Payme timeout, or reservation expiry are recorded the same way. The
history is shown in Django admin; order API responses do not include it.

### Order creation

`POST /api/orders/create/` accepts delivery/recipient fields,
`payment_method` (`cash`, `card`, or `online`), `city_slug`, `delivery_zone_id`,
and `promo_code`. `card` and `online` select the backend's configured online
provider. The response contains `latest_payment` when development test mode
or a real provider created the hosted checkout. Order creation, stock
reservation, and initial payment creation are one database transaction: if the
provider cannot initialize checkout, none of them are committed.

Send a UUID in `checkout_id` when creating an order. A first checkout returns
`201`. An exact replay by the same customer returns `200` and the original
order. Changing the request while reusing its checkout ID returns `409`.
Existing clients can omit the ID.

The storefront also sends `checkout_quote`, containing `items` (a product
slug to quantity map) and `total` (a decimal string in base price units).
Django compares both against the locked cart and its own price calculation
before creating the order. If either changed, the API returns `409` with a
`checkout_quote` message. The customer reviews the refreshed cart and confirms
again. This field is optional for existing API clients.

When the final payable total is `0.00`, the response has
`payment_status: "not_required"`, `latest_payment: null`, and `paid_at: null`.
The order may be fulfilled without opening a payment provider page.

When `delivery_zone_id` is omitted or null, checkout uses the selected city's
default delivery fee. A selected zone supplies its own fee. The city's free
delivery threshold applies to the product subtotal before promo discounts in
both cases. Fees and thresholds use the same base price unit as product prices.

Delivery dates and windows follow the shop's business calendar, Asia/Tashkent,
whatever the server's `TIME_ZONE` (UTC). A `delivery_date` before today's
Tashkent date (`Delivery date cannot be in the past.`) or more than 60 days
after it returns `400`, and a `delivery_time_slot` (`09:00-12:00`,
`12:00-15:00`, `15:00-18:00`, `18:00-21:00`) that ends in two hours or less
returns `400` on `delivery_time_slot`. An omitted date means today, or tomorrow
once today's last window has closed; an omitted window means `12:00-15:00` when
it is still open that day, otherwise the first open window. Between 00:00 and 05:00 Tashkent
time it is already the next day for these checks, although UTC still shows
the previous date.

`phone` and `recipient_phone` must be callable numbers: an Uzbek number with or
without `+998`, or another country's number with its code. Spaces, dashes,
dots and brackets are ignored, and the order stores `+<country code><digits>`.
Anything else returns `400` on the field.

Order responses include notification logs only for staff with
`orders.view_notificationlog` and access to the order. Other callers receive
an empty `notification_logs` array.

## Payments

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/orders/payment-methods/` | No | Runtime methods and the UZS conversion rate |
| `POST` | `/api/orders/{order_id}/payments/` | Owner JWT | Idempotently initialize hosted checkout |
| `GET` | `/api/orders/{order_id}/payments/{payment_uuid}/` | Owner/staff JWT | Read authoritative payment state |
| `POST` | `/api/orders/{order_id}/pay-test/` | Owner JWT | Development-only mock completion |

### Capabilities

```json
{
  "methods": [
    {
      "id": "cash",
      "payment_method": "cash",
      "provider": "cash",
      "label": "Cash on delivery",
      "detail": "Pay the courier when your flowers arrive",
      "enabled": true,
      "test_mode": false
    },
    {
      "id": "payme",
      "payment_method": "card",
      "provider": "payme",
      "label": "Pay by card",
      "detail": "Secure checkout with Payme",
      "enabled": true,
      "test_mode": false
    }
  ],
  "uzs_per_price_unit": "12650"
}
```

An incompletely configured provider is returned with `enabled: false`. Test
mode appears only when the explicit local setting is enabled. The rate is a
decimal string from the same backend setting used when the payment amount is
snapshotted. Catalog UZS estimates should use it without rounding to the
nearest thousand; the order/payment response remains the final charge amount.

### Initialize payment

```http
POST /api/orders/91/payments/
Authorization: Bearer <access-token>
Idempotency-Key: checkout-91-payme
Content-Type: application/json

{"provider": "payme"}
```

The key can alternatively be supplied as `idempotency_key` in JSON. Checkout
usually creates the first attempt automatically. This endpoint resumes that
active attempt or creates a replacement after a terminal failure. Reusing the
same `(order, provider, key)` always returns the same attempt.

Once the order's delivery window has ended (Asia/Tashkent), this endpoint and
`pay-test` return `400`, also for an attempt that is already open, so call it
before every redirect instead of reusing a stored `checkout_url`:

```json
{"order": "The delivery window for this order has ended, so it can no longer be paid. Please place a new order."}
```

Orders without a delivery date or window are not affected. An attempt whose
provider transaction is already in progress is still returned, because it may
settle.

```json
{
  "id": "a87f62fb-bfb8-4f30-81a0-f8746f427f78",
  "order_id": 91,
  "provider": "payme",
  "amount": "505999.00",
  "currency": "UZS",
  "status": "pending",
  "checkout_url": "https://checkout.paycom.uz/...",
  "provider_reference": "a87f62fb-bfb8-4f30-81a0-f8746f427f78",
  "failure_code": "",
  "failure_message": "",
  "paid_at": null,
  "created_at": "2026-09-09T12:00:00Z",
  "updated_at": "2026-09-09T12:00:00Z"
}
```

Statuses are `created`, `pending`, `processing`, `paid`, `failed`, `cancelled`,
and `refunded`. The client should redirect to `checkout_url`, then poll the GET
endpoint after the provider return. Never infer payment success from return URL
parameters.

### Payme Merchant API callback

```text
POST /api/orders/payments/payme/webhook/
Authorization: Basic base64(PAYME_LOGIN:PAYME_SECRET_KEY)
Content-Type: application/json
```

Example check request; Payme amounts are integer tiyin:

```json
{
  "jsonrpc": "2.0",
  "id": 123,
  "method": "CheckPerformTransaction",
  "params": {
    "amount": 50599900,
    "account": {"payment_id": "a87f62fb-bfb8-4f30-81a0-f8746f427f78"}
  }
}
```

```json
{"result": {"allow": true}, "id": 123}
```

The handler implements check, create, perform, cancel, transaction status, and
statement requests. It returns JSON-RPC/provider error objects with HTTP 200,
checks Basic credentials in constant time, validates amount/account/currency,
locks rows during transitions, and safely handles provider retries.

Each call runs in one database transaction. A protocol error keeps what the
handler deliberately saved before raising it, such as a timeout cancellation.
Any other exception rolls the whole call back, is logged with the request,
transaction, payment, and order identifiers (not the raw payload), and returns
`-32400` so Payme retries against unchanged state.

`CheckPerformTransaction` refuses a payment that cannot be made with one of the
codes Payme documents for it. `-31008` is not among them; Payme documents it
for `CreateTransaction` and `PerformTransaction`.

| Code | Refusal | `data` |
| --- | --- | --- |
| `-31001` | The amount or currency is wrong | `amount` |
| `-31050` | The payment is unknown | `payment_id` |
| `-31051` | The order is cancelled, released, paid or refunded, its delivery window has ended, or this payment attempt is already closed | `payment_id` |

The amount is checked before the order. Payme shows the text of an account error
to the payer, so `-31051` states the reason in English, Russian and Uzbek:

```json
{
  "error": {
    "code": -31051,
    "message": {
      "en": "This order is already paid.",
      "ru": "Этот заказ уже оплачен.",
      "uz": "Bu buyurtma allaqachon to‘langan."
    },
    "data": "payment_id"
  },
  "id": 123
}
```

All other Payme errors, `-31050` included, repeat one English text in the three
languages.

`CreateTransaction` details:

- A replay of a known transaction ID is answered with the original result only
  while the attempt is still active. Otherwise it returns `-31008`.
- A replay received 12 hours (43,200,000 ms) or more after the transaction's
  create time cancels the attempt with Payme reason `4`, cancels the order and
  releases its stock if it is unpaid, and returns `-31008`. The cancellation is
  committed.
- A new transaction whose `time` is already 12 hours old returns `-31008`.
- Orders that are cancelled, released, paid, or refunded cannot take a new
  transaction (`-31008`). `PerformTransaction` on a refunded order also
  returns `-31008`.
- Once the order's delivery window has ended, a new `CreateTransaction` returns
  `-31008`. A transaction created before that is still replayed, and
  `PerformTransaction` settles it.

When `DEBUG` is off and `PAYME_ALLOWED_IPS` is not empty, the caller must also
come from an allowed address or CIDR network. The address is the
`X-Forwarded-For` entry `API_THROTTLE_PROXY_COUNT` positions from the right,
or the socket peer when the count is `0`. A header with fewer entries than
the count is rejected. A rejected source gets the same `-32504` error as bad
credentials. Production settings refuse to start when the allowlist could only
ever see a platform proxy; see
[Trusted proxy count](DEPLOYMENT.md#trusted-proxy-count).

### Refunds

A refund is a Payme `CancelTransaction` on a performed transaction, a staff
cash adjustment from `paid` to `refunded`, or a Click refund that staff record
in Django admin (below). The order is settled in the same transaction:

| Order status when refunded | Result |
| --- | --- |
| Pending or confirmed | Cancelled; reserved stock returned once |
| Preparing, courier picked up (or legacy processing, shipped) | Keeps its status with payment `refunded`; stock is not returned; a `refund_stock_review` payment event records the stage and items |
| Delivered or cancelled | Status and stock unchanged |

A refunded order in fulfillment can neither advance nor be paid again. Staff
close it with the cancellation endpoint and choose `restock`. In every case a
loyalty award is reversed once; promotion usage is not restored. Cancelling a
Payme transaction that was never performed ends that attempt only; the order
stays open for another attempt or expiry.

After the refund commits, the customer is notified once through the order
notification channels (notification event `payment_refunded`, shown to staff
as "Payment refunded"; the email subject is `Bloom & Petal: Refund for order
#<id>`), however many callbacks, adjustments or recordings repeat it. A
`refund_customer_notice` payment event marks that the notification was
scheduled.

Click sends no callback when a completed payment is reversed, and this app
never asks Click to refund. Staff refund in the Click merchant cabinet, then
select the orders in Django admin and run the action "Record a refund made in
the Click merchant cabinet" (at most 200 orders at a time). A reason (up to
500 characters) is required and kept in the payment history, the Click refund
reference is optional, and staff must confirm the money was already returned.
Nothing is sent to Click. For each order, its latest completed Click payment
becomes `refunded` (payment event `click_refund_recorded`, source admin, with
the acting user) and the order is settled exactly as above. Orders without a
completed Click payment, orders whose payment status is not `paid`, and
refunds already recorded are skipped and counted in a warning that names up
to five of them. Each recorded refund also writes a Django admin history
entry with the reason. The action needs both `orders.change_order` and `orders.change_paymentattempt`.

### Click Shop API callbacks

```text
POST /api/orders/payments/click/prepare/
POST /api/orders/payments/click/complete/
Content-Type: application/x-www-form-urlencoded
```

Prepare (`action=0`) signature input:

```text
md5(click_trans_id + service_id + SECRET_KEY + merchant_trans_id + amount + action + sign_time)
```

Complete (`action=1`) inserts `merchant_prepare_id` before `amount`. The
endpoints validate `sign_string`, `service_id`, action, amount, payment UUID,
Click transaction ID, and prepare ID. They return the standard numeric Click
`error` and `error_note` fields. Duplicate completion of an already-paid
payment returns `-4` without changing state.

Prepare returns `-9` for an order that can no longer be paid, which includes a
new transaction after the order's delivery window has ended. A transaction
prepared before that is accepted again when Click repeats Prepare, and Complete
settles it.

## Staff operations

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/orders/dashboard/` | Analytics, delivery queue, inventory alerts |
| `PATCH` | `/api/orders/{id}/status/` | Fulfillment status update |
| `PATCH` | `/api/orders/{id}/courier/` | Assign `{courier_id}` |
| `PATCH` | `/api/orders/{id}/payment-status/` | Audited cash-order adjustment only |
| `POST` | `/api/orders/{id}/cancel/` | Staff cancellation; see [Cancellation](#cancellation) |

The dashboard's `top_customers` entry counts orders with `payment_status`
equal to `paid` and a status other than `cancelled`. It sums their `total_price`
per customer and ranks customers by that sum. Today and month figures use the
Asia/Tashkent business day.

Dashboard analytics are cached for up to `ORDER_DASHBOARD_CACHE_SECONDS`
(default 60). The cache key includes the business date, the newest order ID,
and the latest order `updated_at`, so creating or saving an order normally
refreshes them at once. The delivery queue (the 10 newest active orders) and
the stock lists are always read live. If the cache is unreachable, analytics
are computed on every request.

Status updates move forward through `confirmed`, `preparing`,
`courier_picked_up`, and `delivered`, and may skip stages. They never move
backwards and do not cancel. Preparing and later stages require a paid (or
`not_required`) online order, or a cash order whose payment is not failed or
refunded. Each change records the staff user in the order history. Customer
notifications for new orders, status changes, payment changes and refunds are
sent after the transaction commits; a notification failure does not fail the
request. With `NOTIFICATIONS_ASYNC=true` they are queued to the Celery worker
instead, and sent in the request only if the broker cannot take them. A queued
notification is not retried, so a channel that already delivered it is never
sent the same message twice.

Manual provider-backed payment changes are rejected. Every cash adjustment
requires a non-blank `reason`. Cash adjustment example:

```json
{
  "payment_status": "paid",
  "reason": "Cash receipt confirmed by shift lead",
  "payment_provider": "manual",
  "payment_reference": "cash-receipt-0182"
}
```

The staff user, reason, previous/new status, and safe reference metadata are
stored in `PaymentEvent`. Payment attempts/events are read-only in Django admin
and cannot be deleted there.

## Reviews and support

| Method | Endpoint | Notes |
| --- | --- | --- |
| `GET` | `/api/reviews/products/{slug}/` | Rating summary and the newest reviews |
| `GET` | `/api/reviews/products/{slug}/reviews/?page=N` | Older reviews, 10 per page |
| `POST/DELETE` | `/api/reviews/products/{slug}/review/` | Review upsert/delete |
| `POST` | `/api/contact/send/` | Create support message |
| `GET` | `/api/contact/my-messages/` | Customer support history |
| `GET` | `/api/contact/admin/messages/` | Staff support queue |
| `GET` | `/api/contact/admin/messages/unread-count/` | Staff unread badge |
| `GET/PATCH` | `/api/contact/admin/messages/{id}/` | Staff read, mark read, or set a reply |
| `POST` | `/api/contact/admin/messages/{id}/reply/` | Staff reply |

Review paths use the product slug. Products hidden from the storefront return
`404` unless the caller has `products.view_product`. The summary returns
`rating_average` and `rating_count` over all reviews, the caller's `my_review`,
`can_review` (the signed-in customer has received the product or already
reviewed it), the 10 newest `reviews`, and `reviews_next_page`: `2` when more
exist, otherwise `null`. The list endpoint returns `count`, `next`, `previous`,
and `results` in the same newest-first order, with the review ID breaking ties.
Posting a first review without a delivered order that contains the product
returns `403`. A review `body` is limited to 2000 characters; a longer body
returns `400`. The database enforces the same limit, and migration
`reviews.0003` truncated existing longer bodies before adding it.

`unread-count` returns `{"unread_count": N}`: customer messages that no staff
member has read. It requires `contact.view_usermessage`. Customer history and
the staff queue are ordered newest first with the message ID breaking ties,
so pages do not repeat or skip messages created in the same instant.

## Guest selections and staff permissions

`POST /api/cart/merge/` requires the customer's JWT and accepts:

```json
{"merge_id":"<uuid>","items":[{"product_slug":"red-rose-bouquet","quantity":2}],"wishlist":["red-rose-bouquet"]}
```

The response is `{cart, wishlist, adjusted_products, unavailable_products}`.
Selections are transferred atomically, quantities are capped by current stock
and by `CART_MAX_ITEM_QUANTITY`, and unavailable products are reported. Reuse the same UUID and exact payload
when retrying a lost response. A durable per-account receipt prevents re-adding
items, including after checkout or removal; a reused ID with different content
returns 400. Up to 100 cart entries and 100 wishlist slugs are accepted, with
quantities 1–999 per entry. Carts never reserve stock; checkout revalidates it.

Run `python manage.py migrate` before deploying the merge endpoint; migration
`cart.0004_guest_selection_merge` stores its durable retry receipts.

Staff status alone no longer grants cross-customer order access. Assign
`orders.view_order` to inspect orders/payments and `orders.change_order` to
change fulfillment, assign couriers, or record cash. The consolidated dashboard
also requires `products.view_product`. Customer ownership permissions are
unchanged. Use explicit Django groups; superusers retain their normal access.

## Optional flower advice

| Method | Endpoint | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/contact/assistant/capabilities/` | No | `{enabled, web_search_enabled}`; no keys returned |
| `POST` | `/api/contact/assistant/` | JWT | Read-only advice; 5/minute, 50/day per user |

Example request:

```json
{"message": "Which bouquet suits a birthday under $60?", "language": "EN", "use_web_search": false}
```

`message` is required and limited to 1500 characters; `language` defaults to
`EN` and also accepts `RU` or `UZ`. Web search defaults to `false` and requires
Tavily configuration. The response contains `{answer, sources: [{title, url}]}`.
Disabled or unavailable providers return a generic `503`; rate limits return
`429`. No provider errors or keys are exposed. Advice never changes commerce
state. See [deployment settings](DEPLOYMENT.md#optional-gemini-flower-advice-and-tavily-search).

## Error and retry guidance

- API validation errors use standard DRF `400` field messages; ownership
  failures intentionally return `404` where appropriate.
- The storefront sends its interface language (`en`, `ru`, or `uz`) as
  `Accept-Language`. Every `/api/` request is answered in that language
  (`ApiLanguageMiddleware`; an unsupported or missing language means English),
  and responses carry `Content-Language` and `Vary: Accept-Language`. This
  applies to messages that have Russian and Uzbek catalog entries
  (`backend/locale`). They include the
  sign-in limit, session, re-authentication, email verification, city, cart,
  checkout (cart limits, cash order cap, availability, zone, changed price),
  stock conflict, payment transition, ended delivery window and Click refund
  messages quoted above.
  Some older messages of this app, such as the duplicate-email and
  password-mismatch errors of registration and the API's delivery date
  checks, are still English only.
  `code` values never change with the language.
- OAuth callback errors are safe codes/messages on `/auth/callback`; provider
  authorization codes and tokens are never echoed.
- Reuse the same idempotency key when retrying payment initialization after a
  timeout. Do not create a new order merely because checkout navigation failed.
- Provider callbacks are the authority. A pending return page should continue
  polling or tell the customer to check order history.
- The payment GET endpoint reads the application's payment state; it does not
  query the provider's settlement API. If a callback is missing or delayed,
  reconcile the attempt in the provider dashboard before any manual action.
- Webhook audit metadata excludes raw credentials, authorization headers, and
  full untrusted payloads.
