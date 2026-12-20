# Deployment Guide

This guide describes the recommended production setup for Bloom & Petal:

- Backend: Django REST Framework on Render
- Database: Supabase PostgreSQL
- Frontend: Next.js on Vercel
- CI/CD: GitHub Actions

Do not commit real secrets. Set production values in Render, Vercel, Supabase,
or GitHub repository settings.

This is an integration guide, not a claim that Payme or Click has been verified
with your merchant account. Complete provider sandbox acceptance and a real
refund/reconciliation runbook before taking live payments.

## 1. Production Checklist

Before the first production deploy:

- Confirm `main` passes GitHub Actions.
- Install the pinned dependencies and run backend tests, frontend lint/tests,
  a production build, and `python manage.py check --deploy` against production
  settings in a secure staging environment.
- Create a Supabase PostgreSQL database.
- Create a Render web service for `backend/`.
- Create a Vercel project for `frontend/`.
- Set all required environment variables on both platforms.
- Run migrations against the production database.
- Create a production superuser.
- Set CORS and CSRF origins to the exact deployed domains.
- Configure external media storage before relying on uploaded or seeded images.
- Configure the production `REDIS_URL` with the shared Redis service.
- Set `API_THROTTLE_PROXY_COUNT` to the number of proxies that append to
  `X-Forwarded-For` in front of Daphne, measured in staging as described in
  [Trusted proxy count](#trusted-proxy-count). Never start Daphne with
  `--proxy-headers`.
- Point the web service health check at `/health/ready/`. It returns `503` if
  Django cannot reach the database or its configured cache. `/health/` paths
  are exempt from the HTTPS redirect, so a plain-HTTP platform probe reaches
  the view instead of a `301`; the probe's `Host` must still be in
  `ALLOWED_HOSTS` (Render's is added automatically).
- Schedule `python manage.py release_expired_reservations` every 5 minutes
  and `python manage.py purge_expired_oauth` daily (see
  [Scheduled jobs](#scheduled-jobs)). Without the first, stock reserved by
  abandoned online checkouts is never returned.
- Configure exactly one real provider (`payme` or `click`) and verify its test
  credentials/callbacks before accepting production traffic. Production
  settings reject the development test provider.
- Set an operator procedure for payments left pending when callbacks fail;
  the app does not independently query provider settlement status.
- Keep email and Telegram notifications disabled until credentials are
  available. Decide whether to send email verification links: they need
  `DEFAULT_FROM_EMAIL` and SMTP settings (see
  [Optional Render Environment Variables](#optional-render-environment-variables));
  without them every new account stays unverified.
- Set `NOTIFICATIONS_ASYNC=true` only with a Celery worker running.

## 2. Supabase PostgreSQL

1. Create a Supabase project.
2. Open the database connection settings.
3. Copy the PostgreSQL connection string.
4. Use it as `DATABASE_URL` in Render.

Example shape:

```env
DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/postgres?sslmode=require
```

Use the connection mode recommended by the [Supabase connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres):
direct for a persistent IPv6-capable backend, or the session pooler for an
IPv4-only host. Copy the **actual** host, username, and port from your
project's Connect dialog. Avoid transaction pooling for this Django service
unless you have tested its session and migration behavior. If SSL is required,
keep `sslmode=require` in the URL.

This app uses Supabase as a private PostgreSQL host, not as a browser Data API.
Migration `users.0012_private_database_tables` revokes Supabase API-role grants
on Django application tables and their sequences, enables RLS without forcing
it on the backend table owner, and makes future tables/sequences created by the
migration role private by default (removing global and public-schema API-role
default grants). It leaves existing objects in Supabase-managed schemas and
unrelated public tables unchanged. The backend runtime role must remain the
table owner (the current deployment uses `postgres`); a separate runtime role
requires explicit backend grants and policies before switching roles.

Disable the unused Data API in Supabase's Data API integration settings as an
additional boundary. If a future feature needs that API, expose a dedicated
schema with explicit grants and RLS policies rather than opening Django tables.
See [Supabase's API security guide](https://supabase.com/docs/guides/api/securing-your-api).
Never put a database password or Supabase secret/service-role key in
`NEXT_PUBLIC_*` variables.

The password-revocation hardening release binds JWTs to the account's current
password hash. Existing tokens issued before that release require a fresh
sign-in. Password changes also invalidate pending OAuth exchange/link codes.
Migration `users.0011_case_insensitive_email` rejects existing case-insensitive
duplicate email identities without modifying accounts; resolve any reported
duplicates explicitly before retrying the migration.

## 3. Render Backend

Create a new Render Web Service connected to the GitHub repository.

Recommended settings:

| Render setting | Value |
| --- | --- |
| Root directory | `backend` |
| Runtime | Python |
| Python version | from `.python-version` |
| Build command | `pip install -r requirements.txt && python manage.py collectstatic --noinput` |
| Start command | `daphne -b 0.0.0.0 -p $PORT config.asgi:application` |
| Health check path | `/health/ready/` |
| Auto deploy | After CI checks pass, if available |

Do not add `--proxy-headers` to the start command; see
[Trusted proxy count](#trusted-proxy-count).

Set this required production variable:

```env
DJANGO_SETTINGS_MODULE=config.settings.production
```

Render also sets `RENDER_EXTERNAL_HOSTNAME`. The production settings add this
hostname to Django `ALLOWED_HOSTS` automatically, but you should still set
`ALLOWED_HOSTS` explicitly for clarity.

### Required Render Environment Variables

```env
DJANGO_SETTINGS_MODULE=config.settings.production
SECRET_KEY=<long-random-production-secret>
DEBUG=False
ALLOWED_HOSTS=<your-render-service>.onrender.com
DATABASE_URL=<supabase-postgres-url>
CORS_ALLOWED_ORIGINS=https://<your-vercel-project>.vercel.app
CSRF_TRUSTED_ORIGINS=https://<your-render-service>.onrender.com
REDIS_URL=redis://...
FRONTEND_URL=https://<your-vercel-project>.vercel.app
OAUTH_FRONTEND_CALLBACK_URL=https://<your-vercel-project>.vercel.app/auth/callback
OAUTH_ATTEMPT_TTL_SECONDS=600
OAUTH_EXCHANGE_TTL_SECONDS=60
OAUTH_HTTP_TIMEOUT_SECONDS=10
API_THROTTLE_PROXY_COUNT=1
```

Provision Redis before starting the production API. The API uses it for
shared throttling, the sign-in attempt limits and its readiness check. A
Celery worker is optional (it is required only with `NOTIFICATIONS_ASYNC=true`),
but reservation expiry is not: schedule it as described in
[Scheduled jobs](#scheduled-jobs).

### Trusted proxy count

On Render, Railway, or Fly, Daphne's TCP peer (`REMOTE_ADDR`) is the
platform's proxy, not the visitor. Each proxy in front of Daphne appends the
address it received the request from to `X-Forwarded-For`.
`API_THROTTLE_PROXY_COUNT` is the number of those appending proxies. DRF
throttles (sign-in, registration, token refresh, OAuth, checkout) and the
Payme IP allowlist both use the entry that many positions from the right of
that header, so entries a caller writes in front of the proxies' entries are
ignored. With `0` (the default) they use `REMOTE_ADDR`.

| Ingress in front of Daphne | Count |
| --- | --- |
| None: clients connect to Daphne directly (local development) | `0` |
| Render web service on `*.onrender.com` or a Render-managed custom domain | `1`, confirm by measuring |
| Each extra proxy that appends to the header (a proxying CDN such as Cloudflare with proxied DNS, your own load balancer) | add `1` |

A count that is too small keys every visitor on a proxy address. One client
can then use up the shared sign-in limit (5 per minute) or registration limit
(3 per hour) for everyone, and every Payme callback is rejected. A count that
is too large makes the app read an entry the caller supplied, so anyone can
bypass the throttles or pose as a Paycom address. Measure it instead of
guessing:

1. On the staging service, set `PROXY_DIAGNOSTICS_LOGGING=true` and redeploy.
2. From a machine whose public IP you know, send a request carrying a
   made-up entry:

   ```bash
   curl -H 'X-Forwarded-For: 203.0.113.250' https://<staging-api-host>/health/ready/
   ```

3. Find the `Proxy diagnostics:` line in the service log. Count the entries
   from your real public IP to the right end of `X-Forwarded-For`, inclusive.
   `203.0.113.250, <your-ip>` means `1`; `203.0.113.250, <your-ip>, 10.0.0.7`
   means `2`. If the forged entry is gone, the outermost proxy overwrites the
   header, which is fine; count the same way. If your IP does not appear at
   all, no proxy records the client; review the ingress before choosing a
   count.
4. Set `API_THROTTLE_PROXY_COUNT` to that number, set
   `PROXY_DIAGNOSTICS_LOGGING=false`, and redeploy. Measure again after any
   change to DNS proxying, CDN, or load balancers.

Never start Daphne with `--proxy-headers`, and do not add middleware that
copies `X-Forwarded-For` into `REMOTE_ADDR`. Daphne's option takes the
left-most entry, which the caller controls, and applies it to the whole
application: the Payme allowlist and every throttle would become spoofable.

Production settings refuse to start when `PAYMENT_PROVIDER=payme`,
`PAYME_ALLOWED_IPS` is not empty, `API_THROTTLE_PROXY_COUNT` is `0`, and a
platform marker is set (`RENDER`, `RENDER_EXTERNAL_HOSTNAME`,
`RAILWAY_ENVIRONMENT`, `RAILWAY_ENVIRONMENT_NAME`, or `FLY_APP_NAME`), because
every Payme callback would be checked against the proxy address. If Paycom
really connects to Daphne without any proxy, set
`ALLOW_DIRECT_PAYME_INGRESS=true`; that override requires
`API_THROTTLE_PROXY_COUNT=0`. Click deployments and hosts without those
markers are not checked, so set the count yourself there.

### Optional Render Environment Variables

Notifications:

```env
NOTIFICATIONS_ENABLED=true
NOTIFICATIONS_ASYNC=false
EMAIL_NOTIFICATIONS_ENABLED=false
EMAIL_HOST=
EMAIL_PORT=587
EMAIL_HOST_USER=
EMAIL_HOST_PASSWORD=
EMAIL_USE_TLS=true
DEFAULT_FROM_EMAIL=
TELEGRAM_NOTIFICATIONS_ENABLED=false
TELEGRAM_BOT_TOKEN=
TELEGRAM_ADMIN_CHAT_ID=
```

Order emails and Telegram messages are sent only after the order's database
transaction commits, in the same request thread, so they never hold checkout
locks and a rolled-back checkout is never announced. Each SMTP connection is
bounded by `EMAIL_TIMEOUT` (see the limits below) and each Telegram call by a
5-second timeout. A failed or slow notification is logged and recorded in the
notification log, but never fails or rolls back the order. Because the logs
are written after commit, the order-create response may list no
notification logs.

To take sending out of the request, set `NOTIFICATIONS_ASYNC=true` (default
`false`). Order notifications (new orders, status changes, payment changes
and refunds) are then queued after commit to the `send_order_notification`
Celery task. A worker must be running with the same production settings and
`REDIS_URL` (see [Scheduled jobs](#scheduled-jobs) for the worker command);
without one, queued notifications wait in Redis and are not sent. Connecting
to the broker and publishing are each limited to 2 seconds. If the broker
cannot take a notification, it is sent in the request as before and
`Queueing <event> notification for order_id=<id> failed (<error type>);
sending it now.` is logged. Queued notifications are not retried, so a
channel that already delivered one never repeats it; failures are recorded in
the notification log as before. The queue needs a kombu whose Redis transport
accepts the installed redis-py (kombu 5.7 refuses redis-py older than 6.1);
both are pinned in `requirements.txt` (`kombu==5.6.2`, `redis==5.0.1`), and
`apps/orders/test_async_notifications.py::test_unreachable_redis_broker_falls_back_with_a_connection_error`
fails if they stop working together.

Email verification uses the same SMTP settings. Verification links
(`FRONTEND_URL/verify-email#token=...`) are sent only when
`DEFAULT_FROM_EMAIL` is set and an email backend can deliver (for the default
SMTP backend, `EMAIL_HOST`); `NOTIFICATIONS_ENABLED`,
`EMAIL_NOTIFICATIONS_ENABLED` and `NOTIFICATIONS_ASYNC` do not affect them.
They are sent in the request thread right after the registration commits (or
when a customer asks for a new link), bounded by `EMAIL_TIMEOUT`, in the
account's language. A failed send is logged with the account id and error
type only and never fails the registration. Without these settings
registration still works, accounts stay unverified (and can be claimed by a
provider sign-in with the same verified address), and asking for a new link
answers `503 email_unavailable`. Set `FRONTEND_URL` to the public storefront
origin so links point at it.

Payments:

```env
PAYMENT_PROVIDER=payme
PAYMENT_TEST_MODE_ENABLED=false
PAYMENT_FRONTEND_RETURN_URL=https://<your-vercel-project>.vercel.app/payment/return
PAYMENT_UZS_PER_PRICE_UNIT=12650
PAYME_MERCHANT_ID=<merchant-id>
PAYME_LOGIN=Paycom
PAYME_SECRET_KEY=<merchant-api-password>
PAYME_CHECKOUT_URL=https://checkout.paycom.uz
PAYME_ALLOWED_IPS=185.234.113.1,...,185.234.113.15
```

Payme callbacks must pass Basic authentication and, when `DEBUG` is off and
`PAYME_ALLOWED_IPS` is set, come from an allowed address. That address is
resolved with `API_THROTTLE_PROXY_COUNT` (see
[Trusted proxy count](#trusted-proxy-count)), not from the raw socket peer, so
set and measure the count before the sandbox acceptance test. A callback whose
`X-Forwarded-For` has fewer entries than the count is rejected, because a
trusted proxy did not record the caller. Entries may be single addresses or
CIDR ranges (written like `198.51.100.0/28`); IPv4-mapped IPv6 peers match
their IPv4 entry, and invalid entries are logged and ignored. As a temporary
measure only, an empty `PAYME_ALLOWED_IPS=` turns the IP check off and leaves
Basic authentication as the sole control.

`PAYMENT_UZS_PER_PRICE_UNIT` is published by the public capabilities endpoint
for consistent customer UZS estimates. Changing it affects *new* attempts;
existing attempts retain their snapshotted amount. Confirm the rate and
currency with your merchant account before enabling live checkout.

For Click instead, set `PAYMENT_PROVIDER=click` plus `CLICK_SERVICE_ID`,
`CLICK_MERCHANT_ID`, `CLICK_SECRET_KEY`, and
`CLICK_CHECKOUT_URL=https://my.click.uz/services/pay`. Configure the exact
callback URLs from `README.md` in the chosen provider dashboard.

### OAuth environment and provider dashboards

Google, GitHub, and Microsoft are optional independently. A provider is shown
as available only after both its client ID and backend-only client secret are
set. The repository contains no real provider credentials, so a live consent
flow cannot work until you create an application with that provider and add
the values to Render.

For local development, register these exact provider callback URLs (create
separate development and production provider applications where a provider
allows only one callback):

```text
http://localhost:8000/api/auth/oauth/google/callback/
http://localhost:8000/api/auth/oauth/github/callback/
http://localhost:8000/api/auth/oauth/microsoft/callback/
```

The corresponding local backend values are:

```env
FRONTEND_URL=http://localhost:3000
OAUTH_FRONTEND_CALLBACK_URL=http://localhost:3000/auth/callback
OAUTH_ATTEMPT_TTL_SECONDS=600
OAUTH_EXCHANGE_TTL_SECONDS=60
OAUTH_HTTP_TIMEOUT_SECONDS=10

GOOGLE_OAUTH_CLIENT_ID=<google-client-id>
GOOGLE_OAUTH_CLIENT_SECRET=<google-client-secret>
GOOGLE_OAUTH_REDIRECT_URI=http://localhost:8000/api/auth/oauth/google/callback/

GITHUB_OAUTH_CLIENT_ID=<github-client-id>
GITHUB_OAUTH_CLIENT_SECRET=<github-client-secret>
GITHUB_OAUTH_REDIRECT_URI=http://localhost:8000/api/auth/oauth/github/callback/

MICROSOFT_OAUTH_CLIENT_ID=<microsoft-application-client-id>
MICROSOFT_OAUTH_CLIENT_SECRET=<microsoft-client-secret-value>
MICROSOFT_OAUTH_REDIRECT_URI=http://localhost:8000/api/auth/oauth/microsoft/callback/
MICROSOFT_OAUTH_TENANT=common
```

For production, replace the two host placeholders below and paste the three
resulting callback URLs exactly into the provider dashboards:

```text
https://<your-render-service>.onrender.com/api/auth/oauth/google/callback/
https://<your-render-service>.onrender.com/api/auth/oauth/github/callback/
https://<your-render-service>.onrender.com/api/auth/oauth/microsoft/callback/
```

Copy-ready Render variables for all three providers:

```env
FRONTEND_URL=https://<your-vercel-project>.vercel.app
OAUTH_FRONTEND_CALLBACK_URL=https://<your-vercel-project>.vercel.app/auth/callback
OAUTH_ATTEMPT_TTL_SECONDS=600
OAUTH_EXCHANGE_TTL_SECONDS=60
OAUTH_HTTP_TIMEOUT_SECONDS=10

GOOGLE_OAUTH_CLIENT_ID=<google-client-id>
GOOGLE_OAUTH_CLIENT_SECRET=<google-client-secret>
GOOGLE_OAUTH_REDIRECT_URI=https://<your-render-service>.onrender.com/api/auth/oauth/google/callback/

GITHUB_OAUTH_CLIENT_ID=<github-client-id>
GITHUB_OAUTH_CLIENT_SECRET=<github-client-secret>
GITHUB_OAUTH_REDIRECT_URI=https://<your-render-service>.onrender.com/api/auth/oauth/github/callback/

MICROSOFT_OAUTH_CLIENT_ID=<microsoft-application-client-id>
MICROSOFT_OAUTH_CLIENT_SECRET=<microsoft-client-secret-value>
MICROSOFT_OAUTH_REDIRECT_URI=https://<your-render-service>.onrender.com/api/auth/oauth/microsoft/callback/
MICROSOFT_OAUTH_TENANT=common
```

`MICROSOFT_OAUTH_TENANT` may be `common`, `organizations`, `consumers`, or an
exact tenant UUID. Production startup rejects frontend URLs that are not HTTPS,
do not share an origin, use localhost, or do not end at the exact
`/auth/callback` route. It also rejects enabled provider callbacks with the
wrong route, query string, fragment, user information, non-HTTPS scheme, or a
hostname absent from `ALLOWED_HOSTS`.

Provider dashboard fields:

- Google Cloud: add the Google callback above as an **Authorized redirect URI**
  on a **Web application** OAuth client.
- GitHub: set **Authorization callback URL** to the GitHub callback above.
- Microsoft Entra: add the Microsoft callback above under
  **Authentication → Web → Redirect URIs**, then create a client secret and
  copy its **value** while it is visible.

After saving credentials, redeploy the backend and confirm
`GET /api/auth/oauth/providers/` reports only the intended providers as
configured before testing each consent flow.

When upgrading an installation that already has Microsoft social accounts,
set `MICROSOFT_OAUTH_TENANT` to the exact tenant UUID before running migrations
whenever those accounts came from one tenant. Migration `0009` can then attach
the canonical issuer to legacy identities. Legacy identities created through
`common` or `organizations` are intentionally not guessed: those users must
sign in through an existing local method and reconnect Microsoft from Profile,
or an operator must verify the tenant and update the issuer before deployment.

Session and mail limits (defaults shown):

```env
EMAIL_TIMEOUT=10
AUTH_SESSION_MAX_AGE_DAYS=30
OAUTH_LINK_REAUTH_SECONDS=600
REFRESH_TOKEN_REUSE_GRACE_SECONDS=30
LOGIN_ATTEMPT_LIMIT=10
LOGIN_ATTEMPT_WINDOW_SECONDS=900
EMAIL_VERIFICATION_TTL_HOURS=48
```

`EMAIL_TIMEOUT` is the number of seconds an SMTP connection or send may block.
`AUTH_SESSION_MAX_AGE_DAYS` is how long a sign-in can be extended by refresh
token rotation before the user must sign in again.
`OAUTH_LINK_REAUTH_SECONDS` is how recent the sign-in of an account without a
password must be before it can link a social provider or set its first
password.
`REFRESH_TOKEN_REUSE_GRACE_SECONDS` is how long after a refresh token was
rotated it may come back without harm (another tab or a retried request gets
`401 token_rotated`). Later, it is treated as a copied token and its whole
session is signed out (`401 token_reused`).
`LOGIN_ATTEMPT_LIMIT` and `LOGIN_ATTEMPT_WINDOW_SECONDS` limit failed API
sign-ins (`POST /api/auth/login/`) per client address and, separately, per
account in each window; once either is spent, sign-in answers
`429 login_rate_limited` with `Retry-After` without checking the password. A
successful sign-in clears the account's failures. Like the admin limit below,
they are counted in the shared Redis cache, fall back to a per-process count
while Redis is unreachable (logging `API sign-in limit cache unavailable`),
and depend on a correct `API_THROTTLE_PROXY_COUNT`.
`EMAIL_VERIFICATION_TTL_HOURS` is how long an email verification link works.
Production rejects zero or negative values for all of these.

Sign-out (`/api/auth/logout/`), sign-out everywhere, a password change, a
first password, a provider unlink and an account claim end the affected
sessions' access tokens at once, not only their refresh tokens: each request
checks its session in the same query that loads the user. The API sends
`Access-Control-Expose-Headers: Retry-After` so the storefront can show how
long a limited sign-in must wait.

Shop and admin limits (defaults shown):

```env
CART_MAX_ITEM_QUANTITY=10
MAX_OPEN_CASH_ORDERS_PER_CUSTOMER=3
ORDER_DASHBOARD_CACHE_SECONDS=60
ADMIN_LOGIN_ATTEMPT_LIMIT=10
ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS=900
```

| Variable | Meaning |
| --- | --- |
| `CART_MAX_ITEM_QUANTITY` | Most units of one bouquet a cart line may hold. The cart API, guest-cart merge, cart admin and checkout all enforce it, so one order cannot take a bouquet's whole stock off sale. |
| `MAX_OPEN_CASH_ORDERS_PER_CUSTOMER` | Unpaid cash-on-delivery orders that may hold stock per customer at once (not yet delivered or cancelled). Further cash checkouts are refused with a `payment_method` error; card checkout stays available. |
| `ORDER_DASHBOARD_CACHE_SECONDS` | Longest time the staff dashboard's order analytics are reused. Creating or saving an order normally refreshes them at once; the delivery queue and product lists are always live. If the cache is unreachable the dashboard computes them on every request. |
| `ADMIN_LOGIN_ATTEMPT_LIMIT`, `ADMIN_LOGIN_ATTEMPT_WINDOW_SECONDS` | Django admin sign-in attempts (`/admin/login/` and its `/ru/` and `/uz/` variants) allowed per client address and, separately, per submitted account in each fixed window. Once either is spent, the form is refused without checking the password until the window ends. |

The admin sign-in limit is counted in the default cache, so it holds across
Daphne processes and instances only when they share one Redis (`REDIS_URL`,
which production requires). The client address comes from the trusted proxy
count, so set `API_THROTTLE_PROXY_COUNT` correctly or every visitor shares
one budget. While Redis is unreachable the admin keeps working and each
process counts attempts in its own memory instead, which logs
`Admin sign-in limit cache unavailable` and allows up to the limit per process
until Redis returns. Demo and development settings use a per-process memory
cache, which is fine for a single process. Anyone who knows a staff email can
keep that account's admin sign-in blocked by spending its budget; restrict
`/admin/` by network or add two-factor sign-in if that matters for your shop.

All five must be positive integers; production refuses to start on zero or
negative values.

Media/storage placeholders:

```env
CLOUDINARY_URL=
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_STORAGE_BUCKET_NAME=
AWS_S3_REGION_NAME=
SUPABASE_STORAGE_URL=
SUPABASE_STORAGE_BUCKET=
SUPABASE_STORAGE_SERVICE_KEY=
```

Development stores media on the local filesystem. Production does not serve
`/media/` from Django; use external media storage before relying on uploaded or
seeded images.

## 4. Production Migrations and Scheduled Jobs

Run migrations after the first backend deploy and after every deploy that adds
new migrations.

In Render Shell:

```bash
python manage.py migrate
```

Orders migration `0014_order_list_indexes_concurrently` builds the three
order list indexes (`order_created_desc_idx`, `order_active_queue_idx`,
`order_updated_at_idx`). It is not atomic: on PostgreSQL it uses
`CREATE INDEX CONCURRENTLY`, so checkout and fulfillment keep writing to the
orders table while it runs, and it cannot run inside a transaction. A build
on a large table takes longer than a plain one but needs no quiet window. If
it is interrupted, run `migrate` again: an index left INVALID by the
interrupted build is dropped and built again, and a valid one is kept.
`orders.0013` no longer creates these indexes; a database that applied the
earlier `0013` already has them, and `0014` keeps them. Other databases
(SQLite) use a plain `CREATE INDEX`. `orders.0015` only adds the
`payment_refunded` notification event choice and changes no table.

Users migration `0016_auth_sessions` adds `User.sessions_revoked_at` and
creates the private `users_authsession` table, applying the same RLS and
grant policy as the other private tables. `0017_user_email_verified` adds
`email_verified` and marks existing accounts verified only where a linked
provider identity verified the same address (compared ignoring letter case);
every other account starts unverified and can be claimed by a provider
sign-in with that verified address. It also adds the pending-claim columns to
the one-time OAuth sign-in codes.

Existing tokens keep working after the upgrade. They carry no session id, so
until they expire (at most 7 days) only "sign out everywhere" or a password
change ends them early; rotating one moves its session onto a session id.

### Scheduled jobs

Checkout reserves stock as soon as an online (Payme or Click) order is
created. When a customer abandons the hosted payment page, no provider
callback arrives; only the reservation-expiry job returns that stock. It is
required whenever online payments are enabled.

| Job | Command | Schedule |
| --- | --- | --- |
| Reservation expiry | `python manage.py release_expired_reservations` | Every 5 minutes (`*/5 * * * *`) |
| OAuth and session cleanup | `python manage.py purge_expired_oauth` | Daily |

On Render, create a **Cron Job** for each command with root directory
`backend`, build command `pip install -r requirements.txt`, and the same
environment as the web service. Production settings validate their
variables when the command starts, so the job needs the full set:
`DJANGO_SETTINGS_MODULE`, `SECRET_KEY`, `DATABASE_URL`, `REDIS_URL`,
`ALLOWED_HOSTS`, the CORS, CSRF, and frontend URLs, and the payment-provider
variables. Keep the shared values in one Render Environment Group linked to
the web service and every cron job so they cannot drift. Render cron jobs are
billed per run and have no free plan. The demo blueprint (`render.yaml`) uses
this layout: an environment group, the web service, and a 5-minute cron job.

`release_expired_reservations` cancels online (card) orders that are still
pending or confirmed, whose payment is pending, failed or refunded, and that
have not changed for `PAYMENT_RESERVATION_TTL_MINUTES` (default 720) or whose
delivery window has ended. It returns their stock, records the cancellation in
the order history, and prints `Released N expired reservation(s).` The refunded
case releases pending or confirmed orders whose refund was recorded before
refunds settled themselves. Cash-on-delivery orders are never expired. It
re-checks every order under its row lock and is idempotent, so overlapping runs, Celery beat
(`expire_unpaid_orders` runs the same function), checkout, and payment
callbacks can run at the same time. Orders whose provider transaction is
still in progress are skipped until the provider settles it; keep the
operator procedure for callbacks that never arrive.

**Review pending online orders before the first run.** It cancels every
unpaid online order older than the TTL or past its delivery window and releases
its stock.

`purge_expired_oauth` deletes expired OAuth sign-in attempts, one-time
exchange and account-link codes, and finished sign-in sessions
(`users_authsession` rows whose tokens can no longer be accepted). Deleting a
session row never revives it: tokens of an unknown session are refused.
Signing in also prunes the account's own finished sessions, so the table
stays small even if the job is late. `--dry-run` reports the counts only.

The alternative is a Celery worker plus exactly one Celery beat process, both
with production settings and the same `REDIS_URL` (for example two Render
Background Workers):

```bash
celery -A config worker --loglevel=info
celery -A config beat --loglevel=info
```

Beat uses the `django_celery_beat` database scheduler (its tables are created
by `migrate`) and queues `expire_unpaid_orders` every 15 minutes. It does
nothing unless a worker consumes from the same Redis. Never run two beat
processes. Running beat and the cron job together is safe but redundant.
`NOTIFICATIONS_ASYNC=true` needs the worker (beat is not required for it).

Create a production superuser:

```bash
python manage.py createsuperuser
```

Optional seed data:

```bash
python manage.py seed_flowers
python manage.py download_flower_images
```

Do not run seed commands repeatedly in production unless you understand whether
the command is idempotent for the data you already have.

## 5. Vercel Frontend

Create a Vercel project connected to the same GitHub repository.

Recommended settings:

| Vercel setting | Value |
| --- | --- |
| Root directory | `frontend` |
| Framework | Next.js |
| Install command | `npm ci` |
| Build command | `npm run build` |
| Output | Next.js default |

Required Vercel environment variables:

```env
NEXT_PUBLIC_API_URL=https://<your-render-service>.onrender.com
NEXT_PUBLIC_SITE_URL=https://<your-vercel-project>.vercel.app
```

Do not put backend secrets, SMTP passwords, Telegram bot tokens, or payment
provider secret keys in Vercel `NEXT_PUBLIC_*` variables.

`NEXT_PUBLIC_API_URL` is read at build time, also for the Content Security
Policy in `next.config.ts`. In production the storefront may load images only
from itself, `data:`, that API origin and the OpenStreetMap tile hosts, and
may send requests only to itself, the API and the OpenStreetMap address
search. If product media move to an external storage host (Cloudinary, S3 or
Supabase Storage), add that origin to `img-src` there, or the images will be
blocked. Rebuild the frontend after changing the API URL.

## 6. CORS, CSRF, and Host Setup

For a Vercel frontend calling a Render backend:

Backend `ALLOWED_HOSTS` should include only backend hostnames:

```env
ALLOWED_HOSTS=<your-render-service>.onrender.com
```

Backend `CORS_ALLOWED_ORIGINS` should include frontend origins:

```env
CORS_ALLOWED_ORIGINS=https://<your-vercel-project>.vercel.app,https://www.your-domain.com
```

Backend `CSRF_TRUSTED_ORIGINS` should include trusted HTTPS backend/admin origins:

```env
CSRF_TRUSTED_ORIGINS=https://<your-render-service>.onrender.com
```

If you add a custom frontend domain, add it to `CORS_ALLOWED_ORIGINS`. If you
add a custom backend/admin domain, add it to `ALLOWED_HOSTS` and
`CSRF_TRUSTED_ORIGINS`.

## 7. GitHub Actions and Deployment Flow

The repository includes `.github/workflows/ci.yml`.

On pushes to `main` and on pull requests, CI runs two jobs with
`actions/checkout@v7` (without persisted credentials), `actions/setup-python@v7`
(Python from `.python-version`) and `actions/setup-node@v7` (Node.js 22).

Backend, with PostgreSQL 15 and Redis 7 service containers:

```bash
ruff check .
ruff format --check .
python manage.py makemigrations --check --dry-run
python manage.py check --deploy --settings=config.settings.production --fail-level WARNING
pytest                                   # SQLite
pytest                                   # again with config.settings.test_postgres
```

Frontend:

```bash
npm ci
npm audit --audit-level high
npm run lint
npm run format:check
npm run test
npm run build
```

Recommended flow:

1. Create a feature branch.
2. Commit logical changes.
3. Open a pull request or merge when ready.
4. Let GitHub Actions run.
5. Deploy from `main` after checks pass.

If Render and Vercel are connected to GitHub, they can deploy automatically
from `main`. Configure Render to wait for CI checks if your plan supports it.

## 8. Common Deployment Errors

### `DisallowedHost`

Cause: the backend domain is missing from `ALLOWED_HOSTS`.

Fix:

```env
ALLOWED_HOSTS=<your-render-service>.onrender.com
```

### Every visitor gets HTTP 429 on sign-in or registration

Cause: `API_THROTTLE_PROXY_COUNT` is `0` (or too small) behind a proxy, so all
visitors share the proxy's rate-limit bucket. A sign-in answer with code
`login_rate_limited` means the shared failed-sign-in budget
(`LOGIN_ATTEMPT_LIMIT`) of that address is spent, for the same reason.

Fix: measure and set the count as described in
[Trusted proxy count](#trusted-proxy-count).

### `ImproperlyConfigured: PAYME_ALLOWED_IPS is enabled behind a platform proxy`

Cause: Payme with its IP allowlist on a PaaS while `API_THROTTLE_PROXY_COUNT`
is `0`. Every Payme callback would be rejected.

Fix: set the measured `API_THROTTLE_PROXY_COUNT`. Do not work around it with
`ALLOW_DIRECT_PAYME_INGRESS=true` unless Paycom connects to Daphne directly.

### Browser CORS error

Cause: the frontend origin is missing from `CORS_ALLOWED_ORIGINS`.

Fix:

```env
CORS_ALLOWED_ORIGINS=https://<your-vercel-project>.vercel.app
```

Use the exact origin. Include protocol. Do not include a trailing slash.

### CSRF trusted origin error in Django admin

Cause: the backend/admin HTTPS origin is missing from `CSRF_TRUSTED_ORIGINS`.

Fix:

```env
CSRF_TRUSTED_ORIGINS=https://<your-render-service>.onrender.com
```

### Static files are missing

Cause: `collectstatic` did not run or WhiteNoise is not using collected assets.

Fix:

```bash
python manage.py collectstatic --noinput
```

Ensure the Render build command includes `collectstatic`.

### Database connection fails

Causes:

- Wrong Supabase password or host.
- Missing `sslmode=require`.
- Supabase database paused or unreachable.
- Render env variable has a malformed `DATABASE_URL`.

Fix: recopy the Supabase connection string and redeploy.

### Migrations did not run

Cause: code deployed before database schema was updated.

Fix in Render Shell:

```bash
python manage.py migrate
```

### Frontend build cannot reach the backend

The frontend build should not require a live backend for most pages. Runtime API
calls use `NEXT_PUBLIC_API_URL`. If customer flows fail after deploy, confirm:

```env
NEXT_PUBLIC_API_URL=https://<your-render-service>.onrender.com
```

Then confirm the backend CORS setting includes the Vercel origin.

### Notifications fail

Email and Telegram failures should not block checkout. Check Django admin
`NotificationLog` rows for `skipped` or `failed` entries.

Common fixes:

- Enable the channel: `EMAIL_NOTIFICATIONS_ENABLED=true` or `TELEGRAM_NOTIFICATIONS_ENABLED=true`.
- Add complete credentials.
- Verify SMTP host/port/TLS settings.
- Verify Telegram bot token and admin chat id.
- With `NOTIFICATIONS_ASYNC=true`, no log rows appear until a worker runs
  `send_order_notification`. Start a Celery worker with the same settings and
  `REDIS_URL`. `Queueing ... failed (...); sending it now.` in the web logs
  means the broker was unreachable and the notification was sent in the
  request instead.

### Verification emails are not sent

Requesting a new link answers `503 email_unavailable` when
`DEFAULT_FROM_EMAIL` or `EMAIL_HOST` is empty, or when the send failed; the
log then shows `Verification email for user_id=<id> was not sent
(<error type>).` Links that point at another host mean `FRONTEND_URL` is
wrong. A link that the page reports as expired is older than
`EMAIL_VERIFICATION_TTL_HOURS`; one it reports as not working was altered, or
the account's email changed after it was sent.

### Local test payments do not work

The mock provider is local/development-only. Confirm both settings:

```env
PAYMENT_PROVIDER=test
PAYMENT_TEST_MODE_ENABLED=true
```

For card/online orders, the order should start as `pending` and the customer
can call:

```http
POST /api/orders/{id}/pay-test/
```

Never deploy these values with `config.settings.production`; that settings
module intentionally rejects them.

## Optional Gemini flower advice and Tavily search

The `/assistant` storefront page is a read-only bouquet and flower-care helper.
It is disabled until you explicitly configure backend-only settings:

```env
FLOWER_ASSISTANT_ENABLED=true
GEMINI_API_KEY=<server-side-key>
GEMINI_MODEL=gemini-3.5-flash-lite
TAVILY_API_KEY=<optional-server-side-key>
ASSISTANT_HTTP_TIMEOUT_SECONDS=20
```

Never use a `NEXT_PUBLIC_` prefix for these keys or put them in Git. Configure
provider billing limits and key restrictions appropriate to the service. The
model can be changed to an available Gemini model without a code change.

Requests require a signed-in user and are limited to 5/minute and 50/day per
user. Use a shared Django cache in production so limits apply across workers.
The assistant receives only the customer's question and a public, in-stock
catalog snapshot, not account, order, address, or payment records. Customers
are told which providers receive the question. Do not enter sensitive details.

Tavily is optional and called only when the customer explicitly checks web
search. The assistant cannot execute commerce actions or confirm payments.
Review generated advice and provider privacy terms before enabling it publicly.
Without credentials it stays hidden in the support panel; the direct page shows
an unavailable message and a support link. Do not enable it merely to test the UI.

The integration uses [Gemini generateContent](https://ai.google.dev/api/generate-content)
and [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search).

## 9. Production Verification Commands

Use an HTTPS `NEXT_PUBLIC_SITE_URL` for canonical metadata. Set
`SITE_INDEXING_ENABLED=true` on the canonical storefront when its real catalog
can be indexed. Leave it off for demos and test environments.

The checkout and loyalty migrations add optional order identity fields, an
explicit zero-payment status, and private audit tables. Verify them in staging
before deploying matched frontend and backend versions. Older code cannot
interpret the new payment status. If an application rollback is required after
new orders have been created, retain the audit tables and avoid reversing the
financial migrations against live records.

Backend:

```bash
python manage.py check --deploy
python manage.py migrate
python manage.py createsuperuser
```

Frontend:

```bash
npm run build
```

Smoke test after deployment:

1. Open the Vercel storefront.
2. Register a customer.
3. Add a product to cart.
4. Place a cash order.
5. Place an online order using the configured provider's test credentials.
6. Finish hosted checkout and confirm the provider callback, not the return
   URL, changed the payment to `paid`.
7. Log in as staff/admin.
8. Confirm the order, payment status, and stock changes. Check internal
   notification logs with a staff account that has `orders.view_notificationlog`.
9. If email is configured, open the verification link sent to the new
   customer and confirm Profile no longer asks to confirm the address.
10. Sign in on two browsers, choose **Sign out of all devices** in one, and
    confirm the other is signed out on its next request, not an hour later.
11. With Click, refund a test payment in the Click merchant cabinet, record
    it with the Django admin order action, and confirm the order settles and
    the customer is notified.

Use a disposable staging environment to verify city pricing, order permissions,
and dashboard totals. Place an order in a city with no zones and confirm the
checkout and saved order use the configured city fee. Repeat at the free
delivery threshold. Check that the customer's order response contains an empty
`notification_logs` array and that unpaid or refunded orders do not add revenue
to the top customers report.
