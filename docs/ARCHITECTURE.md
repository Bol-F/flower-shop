# Bloom & Petal architecture

The Next.js App Router renders public pages and hosts browser interactions.
Django REST Framework applies permissions and owns account, order, inventory,
payment, and fulfillment state. PostgreSQL is the durable data store. Production
uses Redis for shared cache and Celery and Channels facilities.

```mermaid
flowchart LR
    Browser[Next.js storefront] -->|Catalog and authenticated REST| API[Django REST API]
    Browser -->|Hosted redirect when payment is due| PSP[Payme or Click]
    PSP -->|Verified callback| API
    Staff[Django admin and staff storefront] --> API
    API --> DB[(PostgreSQL)]
    API --> Redis[(Redis)]
    Worker[Celery] --> Redis
    Worker --> DB
    Scheduler[Cron job or Celery beat] -->|Reservation expiry| DB
```

## Frontend

The storefront layout mounts browser state, navigation, and support. Catalog
components share public category requests while they are in flight. The header
loads the cart drawer only when opened. The drawer controls the cart and checkout
form, defers the map picker, and hands order confirmation to its own component.
The native modal dialog handles focus containment and Escape.

Public product details resolve on the server with one lookup per request,
shared through a request-scoped React cache by the layout, metadata and page.
The lookup sends no credentials and waits at most 3 seconds. A 404 from the
API becomes a real 404 response before streaming starts; an outage, an
unreadable response or a timeout hands the page to the browser, which shows
its own loading or retry state. There is no route-level `loading.tsx`. On the
client, a server-rendered product younger than 60 seconds is shown without a
second request; older ones are refreshed for stock and price, and window focus
triggers a refresh at most every 30 seconds. When the API fails, the catalog
and product pages say so and offer a retry; they never substitute bundled
sample products.

The catalog waits for customer cart hydration before enabling selection
controls. Product cards fetch the detail route when the shopper opens a
bouquet. Scrolling the grid does not issue speculative product detail requests.

`ProfileSettings` only chooses a view. Signed-out visitors get
`components/account/AuthCard`, customers get `components/account/CustomerProfile`
(profile form, connected accounts, security, orders, favorites), and staff get
`components/staff/StaffWorkspace`. The staff workspace is loaded with
`next/dynamic` only when a staff account renders it, so shoppers never download
it. Checkout is split the same way: `CartDrawer` composes the line, delivery,
recipient, payment, promo, and summary components in `components/checkout/`,
and hooks there load delivery pricing and payment options, keep the delivery
schedule valid, validate promotions, and submit the order.

`lib/api.ts` sends the interface language as `Accept-Language` on API
requests and turns error bodies into messages with `apiErrorMessage`. It keeps
the token pair in `localStorage` and rotates it under a browser-wide Web Lock,
so one tab refreshes at a time. Where Web Locks are missing, two tabs may
present the same refresh token; the second gets `token_rotated` and waits up
to 2 seconds for the pair the first one stores. A request refused with
`session_revoked` waits briefly for a newer pair (a password change or unlink
in another tab stores one) and otherwise signs out. When the server ends the session (revoked,
reused or expired), the store shows a toast saying why. Signing in over a
stored session ends the earlier session on the server. Sign-out clears the
stored tokens at once, then asks the API to end the session and gives up
after about 5 seconds. OAuth sign-in keeps its verifier in the starting tab's
`sessionStorage`. The customer support widget and the `/admin` support inbox
(`AdminSupportInbox`) are remounted when the signed-in account changes, so one
account's messages and drafts never carry over to the next. The inbox reply
recipient is the conversation staff selected, never the first entry of a
refreshed list.

`lib/polling.ts` runs one timer (every 10 seconds) for the signed-in account's
background reads: the header's staff unread count and the open support chat.
It pauses while the tab is hidden and stops on sign-out. The staff order
screen (`components/staff/useStaffOrders.ts`) asks the API for one filtered
page at a time (25 or 50 orders) with its count, refreshes it every 15
seconds while the tab is visible, and ignores answers for a page or filter
that is no longer on screen. Its zone and city menus list every active zone
and city, not only those on the current page.

Language and currency are saved in `localStorage`, which the server cannot
read, so the server always renders English with USD prices. A small inline
script in the root layout (`lib/preferences.ts`) runs before the first paint:
it sets `<html lang>` to the saved language and, when the saved language or
currency differs from the server render, hides the page until the store has
rendered them, or for at most 1.5 seconds if the app does not hydrate.
`/verify-email` reads the verification token from the URL fragment, removes it
from the address bar and history, and posts it to the API.

`next.config.ts` sets the response headers, including the Content Security
Policy. Scripts and styles may be inline (`'unsafe-inline'`, which Next.js and
the preferences script need; no hash or nonce is added, because browsers
that support them would then ignore `'unsafe-inline'` and block Next.js's own
inline scripts).
Images may come only from the storefront, `data:`, the API origin and the
OpenStreetMap tile hosts; requests only to the storefront, the API and the
OpenStreetMap address search. Development adds `'unsafe-eval'`, `blob:`
images and WebSocket connections for tooling.

## Orders

An order belongs to a user and contains price and quantity snapshots in order
items. Online orders can have multiple attempts over time. A payment attempt
has its own events and provider references. A free order has a reason in its
order events. Loyalty entries are written against the same order within the
financial transaction that determines eligibility.

Checkout reserves stock for every order it creates. A scheduled
`release_expired_reservations` command (or the `expire_unpaid_orders` Celery
beat task, which runs the same function) cancels online orders left unpaid past
`PAYMENT_RESERVATION_TTL_MINUTES` or past the end of their delivery window, and
returns their stock. Production must run
one of them; the deployment guide schedules the command every 5 minutes. Cash
orders never expire, so the number of open unpaid cash orders per customer is
capped instead. See the [business rules](BUSINESS_RULES.md).

`apps/orders/fulfillment.py` holds the order lifecycle shared by the staff API
and Django admin: forward-only status changes and cancellation rules.
`apps/orders/payments.py` holds payment transitions and the refund policy.
Every status change and cancellation writes an `OrderEvent` row with its
source, actor, and note in the same transaction. Notifications for new orders,
status changes, payment changes and refunds run after that transaction
commits (`apps/orders/notification_services.py`). By default they are sent in
the request. With `NOTIFICATIONS_ASYNC=true` the committed notification is
queued to the `send_order_notification` Celery task; connecting to and
publishing on the broker are each limited to 2 seconds, and a notification
the broker cannot take is sent in the request instead. The task is not
retried, so a channel that already delivered a message is not sent it twice.
A refund schedules its customer notification once, marked by a
`refund_customer_notice` payment event. Click reports no refunds, so staff
record a refund made in the Click cabinet through a Django admin action
(`payments.record_click_refund`), which runs the same settlement.

Dates follow the shop's business calendar. `TIME_ZONE` stays UTC for storage
and logs, and `apps/orders/business_day.py` supplies the Asia/Tashkent "today"
and day boundaries used by delivery date checks, dashboard figures and the
admin's overdue filter. Its `BusinessTimeZoneAdminMixin` renders Django admin
changelists and forms for orders, payments, notification logs, products,
reviews and support messages in Tashkent time, so date filters and date
hierarchies group by the Tashkent day.

`GET /api/orders/` filters on the server (`apps/orders/filters.py`), including
`needs_decision`, which shares `fulfillment.needing_staff_decision` with the
admin's "Needs attention" filter. Migration `orders.0014` builds the order
list indexes with `CREATE INDEX CONCURRENTLY` on PostgreSQL, outside a
transaction, so building them does not block order writes.

Product stock changes only under row locks: checkout subtracts, cancellation
and refund settlement return stock once, and staff edits use a relative
adjustment or a compare-and-set (`apps/products/stock.py`).

The staff dashboard caches its order analytics in the shared cache, keyed by
the business date, the newest order ID, and the latest order change. Its
delivery queue and stock lists are read live.

Private PostgreSQL tables are accessed by Django. The storefront uses Django's
REST API and never connects to the database or receives merchant credentials.

## Caching

`apps.common.middleware.private_api_responses` marks authenticated `/api/`
responses (a JWT `Authorization` header or a Django session) as
`private, no-store` unless the view already sent `no-store`. Auth, OAuth,
profile, cart merge, assistant, and health responses set `no-store`
themselves. Anonymous responses outside those views, such as the public
catalog, categories, delivery zones, and payment methods, carry no
`Cache-Control` header. They hold no per-user data, and checkout recomputes
prices on the server. Add an explicit policy before putting a shared cache in
front of the API.

## Client addresses

In production the API runs behind the platform's TLS proxy. Throttles, the
Payme IP allowlist, and the API and Django admin sign-in limits read the
client address from `X-Forwarded-For`, counting `API_THROTTLE_PROXY_COUNT` trusted proxies from
the right; with a count of `0` they use the socket peer. Entries a caller places
in front of those the trusted proxies append are ignored, and Daphne runs
without `--proxy-headers`. `apps/common/client_ip.py` applies the same rule as
DRF throttles. See [Trusted proxy count](DEPLOYMENT.md#trusted-proxy-count).

## Sessions

SimpleJWT issues 60-minute access tokens and 7-day rotating refresh tokens,
both bound to the password hash. `apps/users/tokens.py` adds two claims:

- `auth_time`, which rotation preserves, so a session ends
  `AUTH_SESSION_MAX_AGE_DAYS` after its sign-in however often it refreshes,
  and steps such as linking a provider can ask for a recent sign-in.
- `sid`, a random session id shared by every token of one sign-in and
  recorded in the private `users_authsession` table (`AuthSession`).

`apps/users/authentication.py` (`SessionJWTAuthentication`, the default DRF
authentication class) checks the session in the same query that loads the
user, so signing out one session, or every session, ends its access tokens at
once. Tokens without a `sid`, issued before this change, are checked against
`User.sessions_revoked_at` instead. Refresh rotation, sign-out and every
revocation lock the account row before its credentials, which serialises
them. Presenting a refresh token again after it was rotated ends its whole
session (`token_reused`) once a short grace window (`token_rotated`) has
passed. Views that issue tokens or change sign-in methods after waiting for
the account lock check the caller's session again under that lock
(`require_current_session`), so a "sign out everywhere" that committed in the
meantime is not undone.

Failed password sign-ins to the API are counted per account and per client
address by `apps/common/login_limit.py`, the same counters the Django admin
sign-in limit uses (`apps/common/admin_login.py`), in the shared cache with a
per-process fallback while it is unreachable.

Accounts record `email_verified`. `apps/users/email_verification.py` mints
signed links (account id plus a keyed fingerprint of the address) and sends
them after registration commits, when email delivery is configured. In
`apps/users/oauth.py`, a provider sign-in whose verified address matches an
unverified customer account records a pending claim on its one-time sign-in
code; the claim runs only when the browser that started the sign-in redeems
the code. Changing sign-in methods (linking or unlinking a provider) needs the
current password or, for accounts without one, a recent sign-in; setting a
first password needs a recent sign-in. See the
[API reference](API.md#sessions-and-sign-out).

## Translations

Django admin labels and most backend messages that reach customers or staff
go through Django's `gettext` with named placeholders; a few older API field
messages are still English only. Russian and Uzbek catalogs live in
`backend/locale/<language>/LC_MESSAGES/django.po`, with the compiled `.mo`
files committed next to them. The catalogs are kept by hand, grouped by
topic. After adding or changing a message, add its entries to both `.po`
files and recompile the `.mo` files with `python scripts/compile_messages.py`
(pure Python; it handles plural forms and `msgctxt`, so GNU gettext is not
needed; `python manage.py compilemessages` works too where gettext is
installed). `tests/test_backend_translations.py` fails when a `.mo` does not
match its `.po`, when a translation drops or renames a named placeholder, or
when the plural forms do not follow the language's rules.

Which language is used:
- **API responses** follow `Accept-Language`, which the storefront sets.
  Django's `LocaleMiddleware` pins every path without a language prefix to
  English, because the admin uses `i18n_patterns` with an unprefixed English
  default, so `apps.common.middleware.ApiLanguageMiddleware` re-reads the
  language for `/api/` paths. Only the header counts: the `django_language`
  cookie that the admin's language switch sets is ignored there, so on a
  same-origin deployment it cannot override the storefront's language.
- **The admin** is English at `/admin/`, Russian at `/ru/admin/` and Uzbek at
  `/uz/admin/`.
- **Customer email** (order, payment and refund notices, and the verification
  email) uses the account's saved language, also from a Celery worker.
- **Staff notifications** (Telegram) and the notification log stay in English,
  whatever language the request that triggered them used.

Frontend copy:
- **Storefront and account** copy lives in `frontend/lib/i18n.ts` for English,
  Russian and Uzbek; `plural()` picks the Russian and Uzbek plural forms.
- **The staff workspace** (orders, couriers, dashboard, support inbox) reads
  `frontend/components/staff/staffCopy.ts`. It loads only with the workspace,
  which `ProfileSettings` imports through `next/dynamic`, so shoppers never
  download it.
- **Dates** use `DATE_LOCALES` from `lib/i18n.ts` (`en-GB`, `ru-RU`,
  `uz-Latn-UZ`), never the browser's default locale.
- **Prices in so‘m** are written «сум» in Russian and "so‘m" in Uzbek and
  English (`formatPrice` in `lib/currency.ts`, through `usePriceFormatter`).
- **Uzbek spelling**: oʻ and gʻ take U+2018 (‘) and the tutuq belgisi U+2019
  (’), never an ASCII apostrophe; a user account is "akkaunt". Tests on both
  sides (`lib/i18n.test.ts`, `staffCopy.test.ts` and
  `tests/test_backend_translations.py`) fail on an ASCII apostrophe in Uzbek
  text.
- What stays English on purpose: staff Telegram notifications, logs, stored
  history text (order and payment events, admin log entries) and the Payme and
  Click protocol responses. The exception is Payme's `-31051` refusal, which
  Payme shows to the payer, so it always carries all three languages.
