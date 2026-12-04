# Bloom & Petal storefront

Next.js 16 and React 19 storefront for the [Bloom & Petal marketplace](../README.md).
The Django API owns product prices, stock, checkout totals, orders, and payment
status. This app never receives merchant secrets.

## Start locally

From `frontend/`:

```powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Use `NEXT_PUBLIC_API_URL=http://localhost:8000` for local Django. For a
separate production API, set the variable to its HTTPS origin. Without an
explicit production value, the client uses its own origin; it does not guess an
unencrypted port-8000 API. Every `NEXT_PUBLIC_*` value is visible to browsers,
so never place a secret in one.

When Django is unavailable, the catalog shows bundled **demo** products with
an offline warning. Account, cart sync, checkout, and real payment flows still
require the API.

The live storefront loads every product page for the selected city so search,
filters, sorting, and the product count cover the full catalog. **Show more**
reveals eight products at a time from the filtered results.

Checkout loads the city's delivery rules and available zones from Django
before enabling the order button. If the city has no zones, the form shows
**Standard delivery** and uses the city's default fee. The city's free delivery
threshold applies to both standard and zone delivery. If pricing fails to load,
go back and reopen checkout to retry.

The header lazy loads the cart drawer, which uses a native dialog for keyboard
focus. An unchanged checkout retries with the same ID while the drawer is open.
A zero-total order shows **No payment required** and skips hosted payment.
See the [storefront design notes](../docs/DESIGN_SYSTEM.md) for the palette,
typography, and responsive layout.

## Quality checks

```powershell
npm run lint
npm test
npm run format:check
npm run build
```

### Browser smoke test

Run this workflow against disposable data. In the backend terminal from
`backend/`, create an isolated SQLite file and turn off notifications:

```powershell
$env:DJANGO_SETTINGS_MODULE = 'config.settings.test'
$env:BROWSER_DATABASE_PATH = Join-Path ([System.IO.Path]::GetTempPath()) ('flower-browser-' + [guid]::NewGuid() + '.sqlite3')
$env:CORS_ALLOWED_ORIGINS = 'http://localhost:3041'
$env:PAYMENT_PROVIDER = 'test'
$env:NOTIFICATIONS_ENABLED = 'false'
$env:FLOWER_QA_PASSWORD = 'Disposable-Browser-QA-Only-2026!'
python manage.py migrate
python manage.py shell -c "from scripts.browser_qa_seed import seed; seed()"
python manage.py runserver 127.0.0.1:8041 --noreload
```

Start the frontend from `frontend/` with
`NEXT_PUBLIC_API_URL=http://localhost:8041` and `npm run dev -- --port 3041`.
In a separate frontend terminal, set `FLOWER_QA_PASSWORD` to the same test
password and run `npm run test:e2e`. The script defaults to locally installed
Chrome. It uses only loopback origins and requires the test payment provider.
It creates test orders and prints the temp directory containing screenshots.

To exercise the compiled storefront, leave the fixture API running and keep
port 3041 available. From a separate PowerShell terminal in `frontend/`, set
`FLOWER_QA_PASSWORD` to the fixture password and run:

```powershell
$env:NEXT_PUBLIC_API_URL = 'http://localhost:8041'
npm run build
npm run test:e2e:production
```

This test serves the build on loopback for one browser run and closes the
listener afterward. Both browser modes restrict requests to the fixture API
and storefront. Use a fresh fixture database for each independent run so the
expected stock is available.

The main integration points are `lib/api.ts` (HTTP and authentication),
`lib/catalog.ts` (product mapping), `lib/store.tsx` (preferences and queued
cart writes), and `components/checkout/CartDrawer.tsx` (checkout).
Payment options and the UZS conversion rate come from
`/api/orders/payment-methods/`. Django checks the reviewed cart contents
and total before reserving stock. The payment attempt supplies the charge amount.

See the [API reference](../docs/API.md), [deployment guide](../docs/DEPLOYMENT.md),
and [screenshot gallery](../docs/SCREENSHOTS.md) for the full flow.
