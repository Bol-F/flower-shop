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
requests and turns error bodies into messages with `apiErrorMessage`. Sign-out
clears the stored tokens at once, then asks the API to revoke the refresh token
and gives up after about 5 seconds. OAuth sign-in keeps its verifier in the
starting tab's `sessionStorage`. The customer support widget and the `/admin`
support inbox (`AdminSupportInbox`) are remounted when the signed-in account
changes, so one account's messages and drafts never carry over to the next.
The inbox reply recipient is the conversation staff selected, never the
first entry of a refreshed list.

## Orders

An order belongs to a user and contains price and quantity snapshots in order
items. Online orders can have multiple attempts over time. A payment attempt
has its own events and provider references. A free order has a reason in its
order events. Loyalty entries are written against the same order within the
financial transaction that determines eligibility.

Checkout reserves stock for every order it creates. A scheduled
`release_expired_reservations` command (or the `expire_unpaid_orders` Celery
beat task, which runs the same function) cancels online orders left unpaid past
`PAYMENT_RESERVATION_TTL_MINUTES` and returns their stock. Production must run
one of them; the deployment guide schedules the command every 5 minutes. Cash
orders never expire, so the number of open unpaid cash orders per customer is
capped instead. See the [business rules](BUSINESS_RULES.md).

`apps/orders/fulfillment.py` holds the order lifecycle shared by the staff API
and Django admin: forward-only status changes and cancellation rules.
`apps/orders/payments.py` holds payment transitions and the refund policy.
Every status change and cancellation writes an `OrderEvent` row with its
source, actor, and note in the same transaction. Notifications for new orders,
status changes, and provider payment changes run after that transaction
commits.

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
Payme IP allowlist, and the Django admin sign-in limit read the client address
from `X-Forwarded-For`, counting `API_THROTTLE_PROXY_COUNT` trusted proxies from
the right; with a count of `0` they use the socket peer. Entries a caller places
in front of those the trusted proxies append are ignored, and Daphne runs
without `--proxy-headers`. `apps/common/client_ip.py` applies the same rule as
DRF throttles. See [Trusted proxy count](DEPLOYMENT.md#trusted-proxy-count).

## Sessions

SimpleJWT issues 60-minute access tokens and 7-day rotating refresh tokens,
both bound to the password hash. `apps/users/tokens.py` adds an `auth_time`
claim that rotation preserves, so a session ends `AUTH_SESSION_MAX_AGE_DAYS`
after its sign-in however often it refreshes. Refresh tokens can be revoked
one at a time or all together; access tokens expire on their own. Changing
sign-in methods (linking or unlinking a provider) needs the current password
or, for accounts without one, a recent sign-in. See the
[API reference](API.md#sessions-and-sign-out).
