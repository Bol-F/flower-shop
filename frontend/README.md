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

When Django is unavailable, the catalog and product pages say so and offer
**Try again**. They never show bundled sample products as stock; `lib/data.ts`
only supplies artwork palettes and category tints for API products. A product
page renders on the server with one credential-free lookup that waits at most
3 seconds. A product the API reports missing becomes a 404 page; an outage or
timeout hands the page to the browser, which shows its own loading or retry
state. Account, cart sync, checkout, and payment flows require the API.

Storefront copy only states what the API provides. There is no aggregate
rating banner, delivery-time estimate, or photo-before-delivery or freshness
promise.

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
Django enforces the per-line quantity cap (`CART_MAX_ITEM_QUANTITY`) and the
open unpaid cash order cap (`MAX_OPEN_CASH_ORDERS_PER_CUSTOMER`). When the
server refuses a cart change, the storefront shows its message and reloads the
cart. A refused checkout shows the server's message and marks the field it
names, for example the payment method for the cash order cap.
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

The main integration points are:

- `lib/api.ts`: HTTP, authentication, and `apiErrorMessage`, which turns API
  error bodies into display text. Requests send the interface language as
  `Accept-Language`. `logout()` clears local tokens at once, then revokes the
  refresh token on the server best effort, giving up after about 5 seconds.
  `logoutEverywhere()` revokes every session and keeps the local session if
  that request fails. OAuth sign-in keeps its verifier in the starting tab's
  `sessionStorage` and sends it with the exchange.
- `lib/catalog.ts`: product mapping from API responses.
- `lib/store.tsx`: preferences, queued cart writes, and sign-out.
- `components/checkout/`: `CartDrawer.tsx` composes `CartLines`,
  `DeliveryDetails`, `RecipientDetails`, `PaymentMethodPicker`,
  `PromoCodeField`, `OrderSummary`, `EmptyCart`, and `OrderConfirmation`.
  `useCheckoutOptions.ts` loads delivery pricing and payment options,
  `useDeliverySchedule.ts` keeps the date and slot valid, `usePromoCode.ts`
  validates promotions, `useCheckoutSubmission.ts` creates the order and
  payment, and `checkoutErrors.ts` maps API errors to fields.
- `components/ProfileSettings.tsx`: shows `components/account/AuthCard` to
  signed-out visitors and `components/account/CustomerProfile` to customers.
  Staff get `components/staff/StaffWorkspace`, loaded with `next/dynamic` only
  for staff accounts.
- `app/product/[id]/product-lookup.ts`: the bounded server-side product lookup.

Payment options and the UZS conversion rate come from
`/api/orders/payment-methods/`. Django checks the reviewed cart contents
and total before reserving stock. The payment attempt supplies the charge amount.

See the [API reference](../docs/API.md), [deployment guide](../docs/DEPLOYMENT.md),
and [screenshot gallery](../docs/SCREENSHOTS.md) for the full flow.
