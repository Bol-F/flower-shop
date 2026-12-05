# Bloom & Petal Flower Delivery Marketplace

Bloom & Petal is a full-stack flower marketplace with a Next.js storefront and
a Django REST API. Customers can browse the catalog, manage a cart, schedule a
delivery, sign in with email or OAuth, pay through a hosted provider, and track
orders. Staff can manage fulfillment, inventory, support, and audited cash
adjustments.

## Stack

| Area | Technology |
| --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS, Leaflet |
| Backend | Python 3.12, Django 5.2 LTS, Django REST Framework |
| Authentication | SimpleJWT plus Google, GitHub, and Microsoft OAuth/OIDC |
| Database | PostgreSQL for development and production. CI runs the backend suite on PostgreSQL and SQLite. |
| Payments | Payme hosted checkout + Merchant API, Click hosted checkout + Shop API, development-only test provider, cash |
| Async-ready services | Redis, Celery, Django Channels, Daphne |
| Tests | pytest, pytest-django, Vitest, Testing Library, ESLint |

## What is implemented

- Catalog browsing, search, and filters across all API pages for the selected
  city. Product details and cart synchronization stay backed by the Django API.
  When the API cannot be reached, the catalog and product pages show an error
  with a retry button; they never show bundled sample products.
- Delivery zones, map coordinates, recipient details, gift notes, promos,
  courier assignment, order history, and fulfillment timelines. Checkout uses
  the city's default delivery fee when no zone is selected and applies the
  city's free delivery threshold in either case.
- Cart lines capped at `CART_MAX_ITEM_QUANTITY` units and open unpaid cash
  orders capped at `MAX_OPEN_CASH_ORDERS_PER_CUSTOMER` per customer, because
  checkout reserves stock for every order.
- Email/password JWT login and backend-owned OAuth authorization-code flows for
  Google, GitHub, and Microsoft. OAuth uses browser-session-bound state, PKCE
  S256, OIDC nonce, signed-token verification, short-lived one-time exchange
  codes bound to the starting browser tab, and stable provider issuer/subject
  identifiers.
- Sign-out that revokes the refresh token, sign-out on every device, and
  sessions that end `AUTH_SESSION_MAX_AGE_DAYS` after sign-in however often
  they refresh. A password change returns a new token pair and ends every
  other session.
- Authenticated provider linking and unlinking in Profile, confirmed by the
  current password or, for accounts without one, a recent sign-in. Existing
  accounts are never linked by email alone, including verified provider emails.
  Sign in to the original account and connect the provider explicitly.
- Idempotent payment initialization and persisted `PaymentAttempt` and
  append-only `PaymentEvent` records.
- Payme JSON-RPC methods: `CheckPerformTransaction`, `CreateTransaction`,
  `PerformTransaction`, `CancelTransaction`, `CheckTransaction`, and
  `GetStatement`, with Basic authentication and an optional production IP
  allowlist checked against the client address resolved through the trusted
  proxy count.
- Click prepare/complete callbacks with constant-time MD5 signature comparison,
  amount/action/service validation, duplicate handling, and cancellation.
- Provider-hosted checkout redirects. The browser return page only polls the
  backend; it never marks a payment paid. Only a verified provider callback or
  an explicit development test action can do that.
- One-time inventory release for cancelled unpaid provider orders, payment
  notifications after committed provider transitions, and staff-readable audit
  history. Manual payment mutations are restricted to authenticated staff and
  cash orders and require a reason.
- A refund policy: refunds before fulfillment cancel the order and return its
  stock; refunds during fulfillment are flagged for a staff decision. Staff can
  cancel a refunded or unpaid order in fulfillment with a reason and a stock
  decision. Every status change and cancellation is recorded in the order
  history with its source and, when a person acted, that user.
- Stock that staff change only by relative adjustment or compare-and-set, so
  edits never overwrite concurrent checkout reservations.
- Customer support, reviews, loyalty points, and Django admin operations.
  Staff need `orders.view_notificationlog` to read internal notification logs.
  The staff dashboard ranks customers by revenue from paid, non-cancelled orders.
  Loyalty points are earned by orders that are both delivered and paid. Django
  admin sign-in attempts are limited per client address and per account.
- Optional read-only Gemini flower advice with explicit opt-in Tavily web
  search, server-side keys, authenticated requests, and per-user rate limits.
  Disabled by default; see the deployment guide before enabling it.

## Architecture

See [architecture](docs/ARCHITECTURE.md), [business rules](docs/BUSINESS_RULES.md),
and the [production readiness report](docs/PRODUCTION_READINESS.md) for the current
implementation and verification.

The backend is the source of truth for identities, stock, prices, orders, and
payments. The frontend renders provider capabilities returned by the backend;
no provider secret is shipped to browser JavaScript.

Important modules:

- `backend/apps/users/oauth.py` builds authorization requests, exchanges codes,
  verifies OIDC tokens, retrieves the GitHub profile, and resolves account
  linking rules.
- `backend/apps/users/models.py` stores stable social identities and hashed,
  expiring OAuth state/exchange records. Account-link codes remain pending until
  the initiating JWT user confirms them. Provider access/refresh tokens are not
  persisted.
- `backend/apps/users/tokens.py` issues refresh tokens with the `auth_time`
  claim used for the session age limit and the step-up before linking.
- `backend/apps/common/client_ip.py` resolves the client address through the
  trusted proxy count; `backend/apps/common/admin_login.py` limits Django
  admin sign-in attempts.
- `backend/apps/orders/payments.py` owns provider selection, idempotent payment
  creation, legal state transitions, audit events, inventory release, and the
  refund policy.
- `backend/apps/orders/services.py` creates orders in one database transaction.
  It locks the cart and product rows, verifies stock and limits, and calculates
  the final price from the current catalog, delivery rules, and promotion.
- `backend/apps/orders/fulfillment.py` holds the status and cancellation rules
  shared by the staff API and Django admin, and records the order history.
- `backend/apps/orders/tasks.py` releases expired online reservations, for the
  `release_expired_reservations` command and the Celery beat task.
- `backend/apps/products/stock.py` applies staff stock changes under a row lock.
- `backend/apps/orders/payment_webhooks.py` implements the Payme Merchant API
  and Click Shop API callback protocols.
- `backend/apps/orders/payment_providers/` creates hosted provider checkout
  URLs. Stripe remains an explicit, disabled placeholder.
- `frontend/lib/api.ts` is the typed API client. The header opens
  `frontend/components/checkout/CartDrawer.tsx`, which composes the checkout
  modules in the same folder. `frontend/components/ProfileSettings.tsx` shows
  the account pages in `components/account/` or, for staff, loads
  `components/staff/` on demand. The OAuth callback and payment return routes
  handle their respective redirects.

## Prerequisites

- Python 3.12
- Node.js 22 recommended
- PostgreSQL 15+
- Redis 7 for shared production throttles, Channels, and Celery

## Local setup

Backend, from the repository root:

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python manage.py migrate
python manage.py seed_demo
python manage.py runserver
```

Create `flower_shop_db` first or point the `DB_*` variables in `backend/.env`
to an existing PostgreSQL database. The API runs at `http://localhost:8000/api/`
and Django admin at `http://localhost:8000/admin/`.

`seed_demo` installs the sample catalog, images, delivery zones, and promotions.
It does not create login accounts, orders, reviews, or support conversations.
Rows that already exist keep their stock, price, availability, and staff edits.
`python manage.py seed_demo --reset` overwrites them with the seed values and
ignores stock reserved by open orders, so never use it on a shop taking orders.
Register your own customer account through the storefront. For local admin
access, run `python manage.py createsuperuser` against the intended development
database and choose private credentials. Use Django admin to provision ordinary
staff accounts with only the permissions their work requires.

The account-retirement migration disables the formerly published customer and
staff demo logins, revokes their sessions/tokens, and preserves their history.
Startup seeding cannot restore those shared passwords. Keep operator credentials
out of Git, screenshots, and public storefront copy.

### Background tasks and support notifications

Normal development uses Redis for Channels and Celery. Starting Django alone
does **not** start a task worker. From the repository root, run Redis and the
Linux Docker worker in separate terminals:

```powershell
docker compose up -d db redis
docker compose up --build celery
```

The Compose worker uses `backend/.env` and the same Docker PostgreSQL database;
check the configured database before starting it. Use Docker or WSL/Linux for
Celery rather than native Windows, which Celery does not officially support.
The `celery-beat` service schedules daily support summaries and checks
abandoned online-payment reservations every 15 minutes. It is optional for
local development. Production must release expired reservations: run
`python manage.py release_expired_reservations` every 5 minutes (the Render
cron job in `render.yaml` does this) or run one Celery beat process with a
worker. Without either, stock reserved by abandoned online checkouts is never
returned. See [Scheduled jobs](docs/DEPLOYMENT.md#scheduled-jobs).
**Starting beat or running the command can cancel existing unpaid orders and
release their reserved stock**; only run them against the database where those
changes are intended.

Support messages are saved even when optional notification delivery is down.
The authenticated support inbox remains the source of truth. The backend's
`/ws/admin/notifications/` endpoint requires a Django admin session with support
read permission; it is not authenticated by a storefront JWT. The current
frontend refreshes the support conversation by polling, not this WebSocket.
Tests use an in-memory channel layer, so test notifications never enter a real
Redis admin group.

Frontend, in a second terminal:

```powershell
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
```

The storefront runs at `http://localhost:3000`. For local development:

```env
NEXT_PUBLIC_API_URL=http://localhost:8000
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

For a split production deployment, set `NEXT_PUBLIC_API_URL` to the backend's
**HTTPS** origin. Without it, non-local browsers use their own origin; the app
will not guess an insecure `:8000` endpoint.

Only the backend receives OAuth client secrets, payment secrets, SMTP
credentials, or Django secrets. Every `NEXT_PUBLIC_*` value is public.

## OAuth provider setup

OAuth is optional per provider. The UI disables any provider without both a
client ID and client secret.

### Google

1. In Google Cloud Console, configure the OAuth consent screen.
2. Create a Web application OAuth client.
3. Add the exact authorized redirect URI
   `http://localhost:8000/api/auth/oauth/google/callback/` locally and its HTTPS
   backend equivalent in production.
4. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and
   `GOOGLE_OAUTH_REDIRECT_URI` on the backend.

The backend requests `openid profile email`, verifies the ID-token signature
against Google's JWKS, and validates audience, expiry, issuer, subject, and
nonce. The Google `sub`, not email, is the persistent identity key.

### GitHub

1. In GitHub **Settings → Developer settings → OAuth Apps**, create an OAuth
   App.
2. Use the storefront as the homepage URL.
3. Set the authorization callback URL to
   `http://localhost:8000/api/auth/oauth/github/callback/` locally or the exact
   HTTPS backend URL in production.
4. Set `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, and
   `GITHUB_OAUTH_REDIRECT_URI` on the backend.

The backend requests `read:user user:email`, retrieves `/user` and
`/user/emails`, accepts only a verified email, and keys the identity by the
stable numeric GitHub user ID.

### Microsoft

1. In Microsoft Entra admin center, create an App registration.
2. Add a **Web** redirect URI at
   `http://localhost:8000/api/auth/oauth/microsoft/callback/` locally and the
   exact HTTPS backend URI in production.
3. Create a client secret and choose a tenant policy (`common`,
   `organizations`, `consumers`, or a tenant ID).
4. Set `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET`,
   `MICROSOFT_OAUTH_REDIRECT_URI`, and `MICROSOFT_OAUTH_TENANT`.

Microsoft's signed issuer plus `sub` are used as the identity key. Email and
`preferred_username` are treated as mutable and therefore cannot silently link
an existing local account; use Profile → Connected accounts for that case.

OAuth redirects always terminate at the Django callback. Django then sends an
opaque, single-use code in the URL fragment at `OAUTH_FRONTEND_CALLBACK_URL`;
the frontend removes the fragment before exchanging it for the same SimpleJWT
access/refresh pair used by password login. JWTs and provider tokens are never
put in redirect URLs. Linking uses a separate one-time fragment code that must
be finalized by the active JWT user who started it.

## Payment provider setup

Set exactly one backend `PAYMENT_PROVIDER`: `payme`, `click`, or `test` for
local development. Production settings reject `test` and incomplete real
provider configuration.

Shared variables:

```env
PAYMENT_PROVIDER=payme
PAYMENT_TEST_MODE_ENABLED=false
PAYMENT_FRONTEND_RETURN_URL=https://shop.example.com/payment/return
PAYMENT_UZS_PER_PRICE_UNIT=12650
```

`PAYMENT_UZS_PER_PRICE_UNIT` converts this repository's existing price unit to
UZS at payment initialization. The resulting amount is snapshotted on the
payment and must match every callback exactly. The public payment-capabilities
endpoint also exposes this rate so UZS catalog prices use the same conversion;
amounts are not rounded to thousands. The checkout total returned by Django
is authoritative.

### Payme

```env
PAYME_MERCHANT_ID=<merchant-id>
PAYME_LOGIN=Paycom
PAYME_SECRET_KEY=<merchant-api-password>
PAYME_CHECKOUT_URL=https://checkout.paycom.uz
PAYME_ALLOWED_IPS=185.234.113.1,...,185.234.113.15
```

In the Payme merchant cabinet, configure the Merchant API endpoint as:

```text
https://api.example.com/api/orders/payments/payme/webhook/
```

Configure Basic authentication to match `PAYME_LOGIN` and
`PAYME_SECRET_KEY`. The hosted checkout account field is `payment_id`. Keep the
official Paycom address range in `PAYME_ALLOWED_IPS`; production checks both IP
and credentials. Entries may be addresses or CIDR networks. The caller's
address is read through `API_THROTTLE_PROXY_COUNT`, so set that count for your
proxy chain; production refuses to start with an allowlist and a count of `0`
behind Render, Railway, or Fly unless `ALLOW_DIRECT_PAYME_INGRESS=true` (see
[Trusted proxy count](docs/DEPLOYMENT.md#trusted-proxy-count)). Sandbox and
production credentials must be kept separate.

### Click

```env
CLICK_SERVICE_ID=<service-id>
CLICK_MERCHANT_ID=<merchant-id>
CLICK_SECRET_KEY=<secret-key>
CLICK_CHECKOUT_URL=https://my.click.uz/services/pay
```

In the Click merchant dashboard, configure:

```text
Prepare URL:  https://api.example.com/api/orders/payments/click/prepare/
Complete URL: https://api.example.com/api/orders/payments/click/complete/
```

The checkout `transaction_param` is the public payment UUID. Callback
signatures and amounts are verified before a state transition. Use Click test
credentials first, then rotate to production credentials in the deployment
secret store.

### Development test provider

```env
PAYMENT_PROVIDER=test
PAYMENT_TEST_MODE_ENABLED=true
```

This produces a visible “Pay test order” action and never charges money.
`config.settings.production` forces this mode off even if an environment value
is accidentally supplied.

## Payment state and retry behavior

1. Checkout atomically creates the order, reserves inventory, and creates the
   initial hosted payment. A provider-initialization failure rolls everything
   back.
2. `POST /api/orders/{order_id}/payments/` resumes that active attempt or
   creates a replacement after a terminal failure.
3. Retrying with any key while an attempt is active returns that attempt. A
   browser refresh can continue it from order history.
4. Payme/Click calls the backend callback; only a verified, legal transition is
   persisted.
5. The provider returns the browser to `/payment/return`, which polls
   `GET /api/orders/{order_id}/payments/{payment_id}/` until a terminal state.
6. Duplicate callbacks return deterministic provider responses and do not
   create duplicate payment events. Cancelling an unpaid order releases stock
   once.
7. An online order left unpaid for `PAYMENT_RESERVATION_TTL_MINUTES` (default
   720) is cancelled by the scheduled reservation job and its stock returned.
8. A refund settles the order under the policy in
   [business rules](docs/BUSINESS_RULES.md#refunds).

## Environment variables

See `backend/.env.example` and `frontend/.env.example`. The main backend groups
are:

- Django/database: `SECRET_KEY`, `ALLOWED_HOSTS`, `DATABASE_URL` or `DB_*`.
- Browser origins: `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`,
  `FRONTEND_URL`.
- OAuth: provider client ID/secret/redirect URI plus
  `OAUTH_FRONTEND_CALLBACK_URL`.
- Sessions: `AUTH_SESSION_MAX_AGE_DAYS` (default 30) and
  `OAUTH_LINK_REAUTH_SECONDS` (default 600).
- Client addresses: `API_THROTTLE_PROXY_COUNT`, `PROXY_DIAGNOSTICS_LOGGING`,
  and `ALLOW_DIRECT_PAYME_INGRESS`.
- Payments: shared `PAYMENT_*` settings plus the chosen Payme or Click group.
- Shop and admin limits: `CART_MAX_ITEM_QUANTITY` (default 10),
  `MAX_OPEN_CASH_ORDERS_PER_CUSTOMER` (default 3),
  `ORDER_DASHBOARD_CACHE_SECONDS` (default 60), `ADMIN_LOGIN_ATTEMPT_LIMIT`
  (default 10), and `ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS` (default 900).
- Notifications: SMTP and Telegram settings, including `EMAIL_TIMEOUT`
  (default 10 seconds); missing optional channels do not block checkout.

## Development environment and formatting

Use one backend environment at `backend/.venv`; the repository's
`.python-version` pins Python 3.12.10 and the VS Code workspace points to the
same interpreter.

```powershell
py -3.12 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt
backend\.venv\Scripts\ruff.exe format --check backend

cd frontend
npm install
npm run format:check
```

Apply formatting with `ruff format backend` from the repository root and
`npm run format` from `frontend`. Generated environments, caches, build output,
and dependencies remain ignored by Git.

## Migrations and tests

```powershell
cd backend
python manage.py makemigrations --check
python manage.py migrate
python -m pytest -q

cd ..\frontend
npm run lint
npm test
npm run build
```

CI runs the full backend suite on SQLite and PostgreSQL. Use PostgreSQL to
exercise concurrency tests for checkout, token refresh, and payment transitions.
For a disposable local PostgreSQL instance, set `TEST_POSTGRES_DB`,
`TEST_POSTGRES_USER`, `TEST_POSTGRES_PASSWORD`, `TEST_POSTGRES_HOST`, and
`TEST_POSTGRES_PORT`, then run from `backend`:

```powershell
python -m pytest --ds=config.settings.test_postgres
```

This configuration ignores deployment `DATABASE_URL` and `DB_*` values. Use only
a disposable test server; pytest creates and drops its own test database.

OAuth and payment tests mock external provider responses but exercise state,
PKCE/nonce handling, account collisions, invalid/duplicate callbacks,
idempotency, signatures, wrong amounts, cancellation, inventory release, and
illegal payment transitions. Live Payme/Click sandbox and live OAuth consent
screens require credentials supplied by the project owner.

## Security notes

- OAuth state is bound to the initiating browser session. State and frontend
  exchange codes are random, hashed at rest, expiring, and consumed under a
  database lock. PKCE verifier and nonce are cleared after the callback attempt;
  `python manage.py purge_expired_oauth` removes abandoned expired records.
- The sign-in exchange also requires a verifier held by the browser tab that
  started sign-in, so a code cannot sign another browser in. A wrong verifier
  consumes the code.
- Linking or unlinking a provider needs the current password or, for accounts
  without one, a recent sign-in. Unlinking ends every other session.
- Sign-out revokes the refresh token on the server. Sign-out everywhere revokes
  every refresh token of the account.
- Django admin sign-in attempts are limited per client address and per
  account (`ADMIN_LOGIN_ATTEMPT_LIMIT` per `ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS`).
- OIDC signatures use a strict RS256 allowlist and provider JWKS. Audience,
  expiry, nonce, issuer, and subject are required.
- Provider tokens are used only for the immediate backend profile request and
  are not logged or stored.
- Payment callbacks use provider authentication/signatures, exact amount and
  account checks, constant-time comparisons, row locks, legal state machines,
  unique external IDs, and append-only audit events.
- Provider-backed payments cannot be marked paid from staff UI/API. Staff can
  make reasoned, audited adjustments only for cash orders.
- The browser return URL is informational. Query parameters are not proof of
  payment.
- Production images are allowed only from the configured API origin (or HTTPS),
  not an arbitrary HTTP endpoint. Production Django uses explicit hosts and
  origins, HTTPS redirects, secure cookies, and HSTS.

## Deployment and API reference

- [API reference](docs/API.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [Screenshot gallery](docs/SCREENSHOTS.md)
- [Free demo deployment](docs/DEMO_DEPLOYMENT.md)

Recommended production topology remains Vercel for the frontend, Render for
the Django service, and PostgreSQL/Supabase for the database. Run migrations
before exposing provider callbacks and use HTTPS for every production OAuth,
payment, frontend, and API URL.

## Current limitations

- Real provider credentials were not included in the repository, so live OAuth
  consent and Payme/Click sandbox transactions cannot be verified by automated
  tests here.
- The provider status methods currently read local payment records; they do
  not perform an independent remote settlement lookup. A missing callback
  therefore requires reconciliation in the provider dashboard before staff
  take action. Do not treat browser redirects as settlement proof.
- The frontend still stores JWTs in `localStorage`. This is susceptible to
  token theft if an XSS flaw reaches the origin. Migrating to a same-origin,
  HttpOnly-cookie session/BFF is recommended before handling real customers.
- Sign-out and provider unlink revoke refresh tokens only; an access token
  already issued stays valid until it expires, at most 60 minutes later.
  Reuse of a rotated refresh token is refused but does not end the session.
- Registration does not verify email ownership. See the
  [security review](docs/SECURITY.md#residual-risks) for remaining risks.
- One payment provider is enabled per backend deployment.
- Programmatic provider refunds are not initiated by this app; Payme reversal
  callbacks are recorded and settle the order, while Click refunds remain an
  operational provider workflow.
- Stripe has no checkout/webhook implementation and is rejected in production.
- Uploaded production media still needs an external storage integration.
