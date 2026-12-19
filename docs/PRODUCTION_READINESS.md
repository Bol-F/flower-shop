# Production engineering checklist

Delivery branch `feat/production-architecture`. The first pass started from
`461170e`. The December 5 pass started from `0439cc0`.

**Assessment: STAGING READY.** The December 5 verification covered
- both backend suites;
- Django's deployment checks with synthetic production-shaped settings;
- the frontend checks and production build;
- browser runs against the development server and the compiled build.

The December 5 audit confirmed 69 findings, 16 of them P0, in:
- payments, stock and refunds;
- sign-in and sessions;
- staff support.

All 69 were fixed, and each fix has a regression test. The branch can go to a
staging environment for acceptance.

It is not yet a production candidate, for two reasons:
- The proxy chain, managed Redis, provider sandboxes and migration rollout can
  only be checked in staging.
- Some risks are still open (see [Deferred work](#deferred-work)), including
  JWTs kept in `localStorage`.

Live settlement and refunds need their own sign-off.

## Storefront redesign after b1cfaa9

The [gallery](SCREENSHOTS.md) compares the storefront before and after the
[design changes](DESIGN_SYSTEM.md). Vitest passed 736 tests in 47 files.
After a mobile check exposed retained scroll on product navigation, bouquet
links gained an explicit top destination. The 9 catalog and card tests,
production build, ESLint, Prettier and compiled browser flow passed again.

Chromium measured matching document and viewport widths at 320, 360, 375,
390, 768, 1024, 1440 and 1920 CSS pixels. Axe reported no violations on
the homepage or checkout. The isolated run used synthetic orders, test
payments and a fully discounted checkout. It covered keyboard navigation,
the stock filter, localized order history and staff access boundaries.

| Lighthouse mobile on loopback | Previous | Redesign | Final build |
| --- | ---: | ---: | ---: |
| Performance | 92 | 88 | 95 |
| LCP | 2.37 s | 2.83 s | 2.51 s |
| CLS | 0.002 | 0 | 0.002 |
| Total blocking time | 296 ms | 328 ms | 171 ms |
| Script transfer | 216,111 B | 219,147 B | 219,150 B |

Both new runs scored 100 for accessibility and best practices and 66 for
SEO with indexing disabled locally. The final run flagged slow CPU calibration.
LCP exceeded the 2.5 s target in both runs. Field metrics remain unavailable.

## December 19 release verification before redesign

The release includes dependency patches (`7e8d41e`), language and reorder
corrections (`21b0ede`), and accessibility and browser checks (`c4fcb6c`).
The release target is `main`. Staging sign-off remains outstanding.

- [x] Review the translation changes against the current account, staff and
  OAuth entry points. The server supplies time slots and timeline labels.
  Customer history refreshes when the language changes and defers that read
  during payment or cancellation. Staff requests supersede earlier requests
  for the same page in another language. Both have delayed-response tests.
- [x] Clear OAuth fragments immediately and wait for saved preferences before
  sending the single-use exchange. Local tests verify the Russian and Uzbek
  request headers for sign-in and linking.
- [x] Count the quantities added by a reorder independently of products already
  in the cart. Report skipped products even if nothing could be reordered.
- [x] Move Help into the header. Support and account disclosures restore
  keyboard focus on Escape. Checkout fields use the stronger control border.
- [x] Update Django within 5.2 LTS and patch the two development copies of
  `semver`. A clean install with `npm ci` reported zero vulnerabilities. The
  isolated Python environment went from 15 Django advisories on 5.2.17 to
  zero known advisories on 5.2.20 with `pip-audit --path`.
- [x] Verify the compiled storefront against a fresh Django 5.2.20 fixture.
  Chrome showed `M12` in Uzbek on the first pass. The shared formatter now
  supplies Uzbek month names for account, staff, review and support dates.
  The repeat run verified the rendered date as well as the payment label.
  See the [browser captures](SCREENSHOTS.md).

| Local check | December 19 result |
| --- | --- |
| `pytest -q` | 1,217 passed, 28 skipped on SQLite |
| `pytest -q --ds=config.settings.test_postgres` | 1,243 passed, 2 skipped on PostgreSQL 18.4. Each engine reported nine deprecation warnings. |
| `ruff check .` and `ruff format --check .` | Passed, 227 formatted files |
| `manage.py check`, `makemigrations --check --dry-run`, `check --deploy --settings=config.settings.production --fail-level WARNING` | Passed with isolated settings and synthetic deployment values. No migration needed. |
| `bandit -r apps config -x tests,migrations -ll` | Five flags. Three Click test signatures, one protocol signature and one HTTP call with a bounded timeout. See [review](SECURITY.md). |
| `npm test -- --maxWorkers=2` | 733 passed across 47 files |
| `npx tsc --noEmit`, `npm run lint`, `npm run format:check`, `npm run build` | Passed on the final frontend, including the product retry focus change. |
| `npm run test:e2e:production` | Passed. No document overflow at 320, 360, 375, 390, 768, 1024, 1440 or 1920 px. No axe violations on home or checkout in the configured checks. |

The browser run covered keyboard focus, catalog search and filtering, product
detail, sign-in, quantity changes, delivery, invalid and 100% promotions,
test payment, order history in three languages, customer isolation and staff
support. It blocked external origins. Live provider acceptance remains pending.

Lighthouse 13.7.0 measured the compiled homepage on loopback in one mobile
lab run. Performance scored 92, accessibility 100 and best practices 100.
SEO scored 66 because the local build intentionally disallows indexing.
LCP was 2.37 s, CLS 0.002 and total blocking time 296 ms. Lighthouse warned
about slow CPU calibration. Field INP and field Core Web Vitals are unavailable.
The page transferred 216,111 bytes in 12 script requests. The build emitted
1,207,421 raw JavaScript bytes across 28 chunks, up 144,615 bytes from the
December 5 build across the intervening changes. The SQL comparison below
belongs to the December 5 benchmark.

The web and professional design orchestrators guided the source review,
specialist assignments and responsive checks. React Best Practices informed
the request lifecycle. Frontend Testing Debugging and Verification Before
Completion guided the browser checks and repeat runs. The Browser plugin was
unavailable, so the repository's Playwright harness ran against local Chrome.

## Milestones

- [x] Inventory the available skills and agent guidelines, and record the baseline on SQLite, PostgreSQL and the frontend.
- [x] Audit ten areas:
  - payments, checkout, order lifecycle;
  - sign-in, authorization;
  - performance;
  - frontend state, frontend architecture;
  - UI and accessibility;
  - SEO and infrastructure.

  Each finding was checked independently: 69 confirmed, 6 rejected.
- [x] Fix P0:
  - the Payme allowlist behind a proxy;
  - stale stock written back by admin and API edits (overselling);
  - refunds that left orders live and stock reserved;
  - a reservation-expiry job that never ran in production;
  - OAuth account-link takeover and OAuth login CSRF;
  - sign-out without server-side revocation;
  - the staff inbox replying to the wrong customer;
  - support messages shown across accounts.
- [x] Fix P1:
  - order state transitions;
  - loyalty points only for delivered and paid orders;
  - notifications after commit;
  - cart line and open cash-order caps;
  - admin query counts, order indexes and dashboard caching;
  - cart and wishlist sync between tabs and accounts;
  - splitting the staff workspace out of the shopper bundle.
- [x] Fix P2:
  - remove storefront claims the backend cannot support, and the sample-product fallback;
  - accessible ratings and review input;
  - review pagination;
  - footer routes.
- [x] Fix P3:
  - the production start-up guard for the proxy count;
  - the reservation cron job;
  - documentation.
- [x] Run browser checks against the development server and the compiled build at seven widths.
- [x] Profile the API on PostgreSQL before and after, using the same data and code paths.
- [ ] Validate the production proxy chain, managed Redis, and migration rollout in staging.
- [ ] Run merchant and identity provider sandbox acceptance with the target service configuration.
- [ ] Run a production-like load exercise and collect field Web Vitals once there is representative traffic.

## Verification on December 5, 2026

The baseline column was recorded at `0439cc0` before any change. The final
column was run on the final working tree.

| Check | Baseline at `0439cc0` | Final tree |
| --- | --- | --- |
| `pytest` on SQLite | 587 passed, 7 skipped, 3 errors. The errors came from the sandbox's blocked temporary directory, not the code. | 1197 passed, 28 skipped |
| `pytest --ds=config.settings.test_postgres` on PostgreSQL 18.4 | 593 passed, 1 skipped, the same 3 environment errors | 1223 passed, 2 skipped |
| `ruff check .` and `ruff format --check .` | Passed | Passed. 227 files formatted. |
| `manage.py check` and `makemigrations --check --dry-run` | Passed | Passed. No pending model changes. |
| `check --deploy --settings=config.settings.production --fail-level WARNING` | Not run | Passed with synthetic production-shaped settings and zero issues |
| `tsc --noEmit`, ESLint with `--max-warnings=0`, Prettier | Passed | Passed |
| `npm test` (Vitest) | 132 tests in 15 files | 589 tests in 41 files |
| `npm run build` | Passed | Passed with Next.js 16.4.5 |
| `npm run test:e2e` against the development server | Not run | Passed |
| `npm run test:e2e:production` against the compiled build | Not run | Passed |
| `npm audit --audit-level=high` | Not run | 0 vulnerabilities |
| `pip-audit --path` on the backend environment | Not run | No known vulnerabilities in the installed backend environment |
| Bandit | Not run | 1 high: the MD5 signature the Click protocol requires. 1 medium: the assistant HTTP call, which has a bounded timeout. 8 low, all names or messages flagged as possible passwords (the newest is the email verification signing salt). Reviewed in the [security review](SECURITY.md). |
| mypy | N/A | N/A. The backend has no configured mypy check. |
| Provider sandbox, real ingress and managed Redis | BLOCKED | BLOCKED pending staging configuration and credentials |

New migrations:
- `orders.0013`: the order audit trail;
- `orders.0014`: the order list indexes, built with
  `CREATE INDEX CONCURRENTLY` on PostgreSQL so order writes are not blocked.
  It keeps an index an earlier draft of `0013` already built and rebuilds an
  invalid one left by an interrupted build;
- `orders.0015`: the refund notification event type;
- `users.0015`: the OAuth client challenge;
- `users.0016`: server-side sign-in sessions (`users_authsession`);
- `users.0017`: `email_verified`, set for existing accounts whose address a
  provider already verified;
- `reviews.0003` and `reviews.0004`: they truncate oversized review bodies,
  then add the length limit and newest-first index;
- `contact.0004`: stable message order and the unread index.

They ran against isolated SQLite and PostgreSQL test databases. New private
tables follow the existing RLS and grant policy. `reviews.0003` shortens any
existing review body over 2,000 characters, and that cannot be undone.

## Measured changes, December 5

### Method

The same profiling test ran in two trees: a clean worktree at `0439cc0` and the
final tree. Both used the same PostgreSQL 18.4 server and the same synthetic
data, at 1 and 24 rows per collection.

- Each endpoint was called once to warm up, then timed over five calls.
- Requests went through Django in-process, so latency includes response
  rendering but not the network.
- Checkout runs were rolled back after each call.
- The pair ran twice, in opposite order. SQL counts matched exactly, and every
  median stayed within 1 ms between runs.
- Medians below are from the first run.

### Results

| Endpoint | SQL before (1 / 24 rows) | SQL after (1 / 24 rows) | Median before, 24 rows | Median after, 24 rows |
| --- | ---: | ---: | ---: | ---: |
| Catalog | 2 / 2 | 2 / 2 | 8.66 ms | 7.87 ms |
| Product detail | 2 / 2 | 2 / 2 | 8.12 ms | 7.73 ms |
| Cart | 3 / 3 | 3 / 3 | 6.78 ms | 6.59 ms |
| Order history | 4 / 4 | 4 / 4 | 20.42 ms | 21.33 ms |
| Staff dashboard, first view | 13 / 13 | 12 / 12 | 31.85 ms | 33.89 ms |
| Staff dashboard, repeat view | 13 / 13 | 7 / 7 | 31.32 ms | 25.83 ms |
| Staff inventory API | 2 / 2 | 2 / 2 | 6.81 ms | 6.61 ms |
| Staff support API | 2 / 2 | 2 / 2 | 3.69 ms | 3.57 ms |
| Django admin order list | 13 / 36 | 12 / 12 | 66.08 ms | 45.24 ms |
| Cash checkout | 20 / 20 | 20 / 20 | 22.66 ms | 23.17 ms |
| All emitted JavaScript chunks, raw | 1,006,054 bytes in 23 files (December 3 figure) | 1,062,806 bytes in 24 files (+56,752 bytes, +5.6%) | | |
| Lighthouse, field LCP, INP, CLS | N/A | N/A | | |

### What changed

- **Django admin order list:** it no longer issues a query per row; 24 orders
  went from 36 queries to 12.
- **Staff dashboard:**
  - A repeat view reuses cached analytics until an order changes, which takes
    7 queries instead of 13.
  - The first view is about 2 ms slower in this sample because it also writes
    the cache.
- **Other endpoints:** query counts did not change. Their latency differences
  are within about 1 ms, which is local noise.
- **Order indexes:** they do not change these counts. Their use is covered by
  PostgreSQL `EXPLAIN` tests in `apps/orders/test_orders_core_dashboard.py`.

### JavaScript total

The JavaScript total counts every route, including the staff workspace and
checkout code, which are now loaded only when they are opened. It measures the
whole build output, not one page's transfer size. The baseline figure is the
one recorded at the end of the December 3 pass. `0439cc0` was not rebuilt
separately.

## Browser evidence, December 5

Chrome via Playwright drove the real Next.js and Django servers with a
disposable SQLite fixture and the test payment provider. All other origins were
blocked. The same smoke test passed against:
- the development server;
- the compiled production build.

The smoke test covers:
- keyboard focus and Escape in the cart dialog;
- live catalog search and category filter;
- password sign-in, cart quantity and delivery details;
- invalid promo feedback;
- a test card payment and order history;
- a 100% promotion with no payment and no external redirect;
- order isolation between customers;
- the staff dashboard;
- the staff support inbox and the customer access boundary.

Document width matched the viewport at 320, 375, 390, 768, 1024, 1440 and
1920 px. Axe (WCAG 2.0, 2.1 and 2.2 A and AA tags) reported zero violations on
the homepage and in checkout. This is partial WCAG coverage. The
[screenshots](SCREENSHOTS.md) are this run's captures from the compiled build.

## Deferred work

None of these blocks a staging deployment. Each needs a decision before real
customers.

### Security
- **Token storage.** JWTs live in `localStorage`; an HttpOnly cookie session is
  recommended.
- **Legacy tokens.** Tokens issued before session ids existed can be ended
  early only by "sign out everywhere" or a password change, until they expire
  (at most 7 days after the upgrade).

### Payments and orders
- A Payme transaction times out only when Payme calls again, which is how the
  protocol works. The reservation sweep releases stock on its own schedule:
  every 5 minutes as a cron job, or every 15 minutes through Celery beat.

### Operations
- The checks listed as BLOCKED above need staging credentials and
  infrastructure.
- Deploy the backend and run its migrations before the frontend: the new
  storefront expects session ids, `email_verified` and the `needs_decision`
  filter. Render does not deploy on push.
- The December 5 review recorded Vercel "Resource provisioning failed"
  errors before build startup. Confirm provisioning on the next authorized
  staging rollout.

### Content and language
- Remaining Russian admin wording from the review (slug hint, base price
  unit, show/hide wording for products, payment reference, "№" in email
  subjects) and Django's own untranslated Uzbek admin strings, such as the
  "By …" list filter title.

### Closed in the second December 5 round
- Security: registration email is verified by a signed link, and a
  provider-verified sign-in claims an unverified account (account
  pre-hijacking); reuse of an old refresh token ends its session; sign-out
  ends access tokens at once; the API login has a per-account and per-address
  failure limit; provider unlink expires pending account-link codes;
  registration validates the city.
- Payments and orders: customers are notified of refunds; staff record Click
  refunds (Click has no refund callback) in Django admin; the 409 stock
  conflict carries `code: "stock_conflict"`; `NOTIFICATIONS_ASYNC` moves
  notifications to a Celery worker; "today" figures and admin date
  hierarchies use the Tashkent business day; the staff order list has a
  server-side `needs_decision` filter.
- Frontend and content: the staff order screen filters on the server; saved
  language and currency apply before the first paint and set `html lang`;
  backend messages have Russian and Uzbek catalog entries; accounts without a
  password can set one; the header says "Sign in"; the help button label is
  not set in capitals; the footer Help link opens the support chat; the
  account pollers share one timer.
- Operations: the order index migration builds its indexes with
  `CREATE INDEX CONCURRENTLY`.

### Closed in the third December 5 round
- Language: API messages follow the `Accept-Language` header, and the admin's
  `django_language` cookie no longer changes them; customer emails use the
  language saved on the account, while staff Telegram messages and logs stay
  in English; the admin sign-in limit message is translated;
  `scripts/compile_messages.py` now handles plural forms and context.
- Staff: the "Needs a decision only" box filters on the server, and the row
  badge uses the same rule (an open order that was refunded, or whose payment
  failed after preparation started); an order without a city, vendor or courier returns
  `null` for them instead of leaving the keys out, which had shown
  "Courier undefined"; "Clear filters" in an empty list moves focus to the
  heading; turning the page just as a list appears no longer sends focus to
  the panel title instead of the first order of the new page.
- Storefront: a newer verification link pasted into an open
  `/verify-email` tab is confirmed (only the fragment changes, so the page does
  not reload); the help button widens for longer labels such as "Закрыть";
  the header and support chat labels are translated.

### Closed in the December 6 translation round
- The staff workspace (orders, couriers, dashboard, support inbox) and the
  account order history are in Russian and Uzbek. Staff copy loads only with
  the workspace.
- Dates use the interface language (`DATE_LOCALES`), not the browser's
  locale.
- Every project message in the Django catalogs, including the older admin
  labels, has Russian and Uzbek text. The dashboard's "no city" label is
  translated per request, so the shared cache holds no language.
- Uzbek uses `‘` for oʻ/gʻ and `’` for the tutuq belgisi on both sides, and
  tests reject ASCII apostrophes; a user account is "akkaunt".
- Russian prices end in «сум»; the support chat explains an unreachable
  service in words a shopper can act on; the map's zoom buttons follow a
  language switch.
- Verified on the final tree: `pytest` on SQLite 1217 passed, 28 skipped;
  on PostgreSQL 18.4 1243 passed, 2 skipped; Vitest 726 passed in 47 files;
  ruff, Django checks, migrations, tsc, ESLint, Prettier, the production build
  and `npm audit` clean. The browser runs and a manual check of the Russian
  and Uzbek screens were not repeated for this round.

## Skills and guidelines applied, December 5

The audit agents recorded the files they read. The table lists only guidance
that was actually opened in this pass.

| Guidance | Read for | How it was applied |
| --- | --- | --- |
| `frontend/AGENTS.md` and the installed Next.js 16.4 docs (`loading`, `error`, `connection`, `image`) | Frontend architecture | The installed version's file conventions were checked before changing loading, error and image behavior. |
| Security Best Practices, Django reference | Payments, sign-in, authorization | <ul><li>Forwarded headers and webhook bodies are untrusted.</li><li>Payment callbacks need authentication, idempotency and row locks.</li><li>The real production entrypoints were reviewed, not test settings.</li></ul> |
| Security Threat Model | Sign-in | Mapped the OAuth link, login CSRF and session revocation paths. |
| Stripe Best Practices | Payments | Used only as general payment rules: provider notifications are the source of truth, and the return page only reads status. Stripe stays disabled. |
| Supabase Postgres Best Practices, with its N+1, missing and composite index, foreign-key index, pagination and `EXPLAIN` references | Checkout, performance | <ul><li>Removed the admin N+1.</li><li>Added order indexes with `EXPLAIN` tests.</li><li>Kept list pagination bounded.</li></ul> |
| React Best Practices | Frontend state and architecture | <ul><li>Kept the staff code out of the shopper bundle.</li><li>Avoided duplicate fetches.</li><li>Fixed hydration-order and cross-tab state.</li></ul> |
| Frontend App Builder and Frontend Testing Debugging | UI and accessibility | <ul><li>Audited the rendered pages.</li><li>Replaced unsupported claims.</li><li>Checked focus, labels and widths in the browser.</li></ul> |
| Vercel Deployments/CICD and Verification | SEO and infrastructure | Traced the build, health checks and deployment configuration end to end. |
| Workflow authoring (Claude Code) | Orchestration | Ran the audit, implementation and review as one workflow, with an independent check of every finding and every fix. |
| Frontend Design (Claude Code) | Design direction | Kept the editorial botanical palette and type, and removed decoration that implied unsupported service claims. |
| Built-in browser (Claude Code) | Browser QA | Ran local servers and checked rendered states. |

The audit agent for each area read that area's guidance. React Best Practices,
Security Best Practices and Frontend App Builder were also read directly
before the audit. Other installed skills were listed but not opened, and are
not claimed here.

## December 3 pass

The assessment at the end of that pass was DEVELOPMENT READY. The figures
below are that pass's own measurements, kept for comparison.

### Milestones

- [x] Record the local baseline on SQLite, PostgreSQL, and the locked frontend build.
- [x] Implement checkout replay, zero-total settlement, loyalty adjustments, and database protections.
- [x] Audit dependencies, update affected packages, and sanitize console logs.
- [x] Separate the header, checkout drawer, map loading, and order confirmation.
- [x] Profile API queries before and after the dashboard optimization.
- [x] Reproduce stale cart submissions, check the reviewed cart in the checkout transaction, and measure checkout at one and 24 lines.
- [x] Refine the storefront and run browser checks at the requested widths.
- [x] Reproduce the first-click failure during account cart hydration and cover the product card with a delayed-response test.
- [x] Add public metadata, readiness checks, and local and CI verification commands.
- [ ] Validate the production proxy chain, managed Redis, and migration rollout in staging.
- [ ] Run merchant and identity provider sandbox acceptance with the target service configuration.
- [ ] Run a production-like load exercise and collect field Web Vitals once there is representative traffic.

### Baseline

| Check | Result |
| --- | --- |
| Python / Django / PostgreSQL | Python 3.12.10, Django 5.2.17, PostgreSQL 18.4 |
| Node / Next / React / TypeScript | Node 24.17.0 locally, Next 16.3.8, React 19.2.4, TypeScript 5.9.3 |
| SQLite suite | 576 passed, 6 engine-specific skips |
| PostgreSQL suite | 581 passed, 1 SQLite-only skip |
| Frontend | 128 tests passed. `npm ci`, lint, Prettier, `tsc --noEmit`, and production build passed. |
| Django checks | Ruff lint and format, system check, and migration drift check passed. |
| Baseline browser | Chrome opened the homepage. The document grew to 354px at a 320px viewport. Other tested widths did not overflow. The first run used bundled products because the test origin was missing from local CORS settings. |
| Dependency audit | The npm production graph reported one critical and two high package findings before updates. Package findings are distinct from verified application reachability. |

#### PostgreSQL profile

Synthetic local data, authenticated in-process Django API requests, five warm
trials per endpoint. Latency includes response rendering and excludes network.
Order history used the default 12-order page. The dashboard used a 10-order queue.

| Endpoint | SQL at 1 row | SQL at 24 rows | Median at 24 rows |
| --- | ---: | ---: | ---: |
| Catalog | 2 | 2 | 7.57 ms |
| Product detail | 1 | 1 | 5.60 ms |
| Cart | 3 | 3 | 6.07 ms |
| Order history | 4 | 4 | 25.01 ms |
| Staff dashboard | 20 | 20 | 37.63 ms |
| Staff inventory API | 2 | 2 | 6.25 ms |
| Staff support API | 2 | 2 | 3.46 ms |
| Cash checkout | 18 | 18 | 20.68 ms |

#### Measured changes

Same local PostgreSQL profile with 24 rows and the same endpoint conditions.
The database planned the combined dashboard overview as one aggregate over
one scan of the synthetic orders table. No index was added from this sample.

| Metric | Before | After | Change |
| --- | ---: | ---: | --- |
| Catalog SQL queries | 2 | 2 | Same |
| Order history SQL queries | 4 | 4 | Same |
| Staff dashboard SQL queries | 20 | 14 | 30% fewer |
| Cash checkout SQL queries | 18 | 17 | One fewer query at both one and 24 cart lines |
| Catalog API median | 7.57 ms | 8.04 ms | +0.47 ms in this run |
| Order history API median | 25.01 ms | 26.94 ms | +1.93 ms in this run |
| Staff dashboard API median | 37.63 ms | 35.48 ms | −2.15 ms in this run |
| Product detail API median | 5.60 ms | 5.51 ms | −0.09 ms |
| Cart API median | 6.07 ms | 6.09 ms | +0.02 ms |
| Staff inventory API median | 6.25 ms | 6.67 ms | +0.42 ms |
| Staff support API median | 3.46 ms | 3.36 ms | −0.10 ms |
| Cash checkout API median, 24 lines | 20.68 ms | 60.43 ms | +39.75 ms in the paired local run |
| All emitted JavaScript chunks, raw | 987,793 bytes in 20 files | 1,006,054 bytes in 23 files | +18,261 bytes (+1.85%) |
| Lighthouse mobile, development server | N/A | 77/100, LCP 2.25 s, CLS 0.006, TBT 1,004 ms | Single diagnostic run |
| Field LCP, INP, CLS | N/A | N/A | No field telemetry |

These timings describe local samples, which are too small to estimate
production latency. Checkout was profiled separately using rolled-back cash
orders, disabled notifications and five warm trials. Its median increased even
as the SQL count fell. Staging checkout latency remains an open release check.
The query budgets for checkout and the dashboard have regression coverage.
The chunk totals include every route and the deferred checkout and map code.
They measure the entire build artifact. Initial-page transfer depends on the
chunks actually requested and HTTP compression.
Lighthouse 13.7.0 flagged slow host CPU calibration. Its development-server
result includes development JavaScript and does not establish production
Web Vitals.

### Browser evidence

Chrome via Playwright connected the actual Next.js and Django servers with
synthetic local data. The Browser plugin was absent. The smoke test exercises
catalog search and filtering, product navigation, password sign-in, cart
quantity, delivery date, invalid promo feedback, test card payment, order
history, a 100% promotion with no payment due, order isolation, and the staff
dashboard. A customer sees the staff access restriction, while the synthetic
staff user can sign into the support inbox. The suite also checks keyboard
focus, Escape, and focus restoration. It restricts browser requests to the
local storefront and API.

In a cold browser session, a product could appear before the signed-in cart
was ready. Add to cart now waits for that account's selections to load.
The confirmation uses the quantity actually added, including when stock limits
a request. The cart drawer counts individual bouquets in its summary.

Document width matched the viewport at 320, 375, 390, 768, 1024, 1440, and
1920px. Axe reported zero violations on the homepage and checkout states
tested. This is partial WCAG coverage. The new editorial layout follows the
concept's split composition, forest and ivory palette, category strip, and
image proportions. Product names, availability, prices, and controls come from
the implemented storefront. See the [design notes](DESIGN_SYSTEM.md) and
[browser test instructions](../frontend/README.md#browser-smoke-test).

The local sitemap exposed eight seeded products. A product page returned a
canonical URL and Product JSON-LD. The account page returned `noindex`.
The private routes must remain crawlable for crawlers to read that directive.

### Verification on December 3, 2026

| Check | Result |
| --- | --- |
| `uv --version` | 0.11.32 |
| `ruff check .` and `ruff format --check .` in the backend | Passed. 170 files checked for formatting. |
| `python manage.py check` and `makemigrations --check --dry-run` | Passed. No pending model changes. |
| `python manage.py check --deploy --settings=config.settings.production --fail-level WARNING` | Passed with synthetic, production-shaped settings and zero issues. |
| `pytest -q` | 590 passed, 7 skipped on SQLite. |
| `pytest -q --ds=config.settings.test_postgres` | 596 passed, 1 SQLite-only check skipped. PostgreSQL exercised row locks and private roles. |
| `npm ci`, ESLint with `--max-warnings=0`, Prettier, and `tsc --noEmit` | Passed. |
| `npm test` | 131 Vitest tests passed in 15 files. |
| `npm run build` | Passed with the Next.js 16.4.5 production compiler. |
| `npm run test:e2e` | Passed in Chrome against real local HTTP services and the test payment provider. |
| `npm audit --audit-level high` and `pip-audit --path` on the backend environment | Both reported zero known vulnerabilities in the audited dependencies. |
| Bandit | Findings reviewed. Click's protocol signature and the assistant HTTP timeout are documented in the [security review](SECURITY.md). |
| mypy | N/A. The project has no configured or installed backend mypy check. |
| Provider sandbox, real ingress and managed Redis | BLOCKED pending staging configuration and credentials. |

The four migrations are `marketplace.0003`, `orders.0012`, `users.0013` and
`users.0014`. They add the loyalty ledger, checkout identity and events, debt
balance, and private database protections. They were exercised against isolated
databases. Deployment and remote Git publication remain separate release steps.

### Skills applied

| Guidance | Domain | Implementation |
| --- | --- | --- |
| Repository and Codex `AGENTS.md` | Engineering workflow | Preserve established stack and baseline, verify milestones, and use local commits for this branch. |
| React Best Practices and installed Next.js docs | Frontend | Review client boundaries, defer checkout UI, avoid duplicate requests, and keep private data out of shared caches. |
| Frontend App Builder, Frontend Design, and ImageGen | Product design | Use the botanical brief to define visual hierarchy, a limited palette, and a reference for the storefront. |
| Frontend Testing Debugging | Browser QA | Capture rendered screens and verify interaction; use Chrome via Playwright when the Browser plugin is absent. |
| Security Best Practices | Defensive review | Use server-side permission enforcement, audit dependencies, and remove personal data from console logs. |
| Supabase and Postgres Best Practices | Database | Keep Django tables private, acquire locks consistently, and measure query costs before adding indexes. |
| Vercel Deployments/CICD and Full-Story Verification | Delivery | Validate the build locally and trace browser actions through Django and Postgres before assessing readiness. |
