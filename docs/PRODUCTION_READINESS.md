# Production engineering checklist

Baseline commit `461170e`. Delivery branch `feat/production-architecture`.

**Assessment: DEVELOPMENT READY.** The local stack exercises real checkout,
test payment, inventory, fulfillment rules, and order access. Staging acceptance
requires the intended TLS and proxy configuration, managed Redis, migration
verification against representative data, and merchant and OAuth credentials for
sandbox use. Live settlement and refund procedures require their own sign-off.

## Milestones

- [x] Record the local baseline on SQLite, PostgreSQL, and the locked frontend build.
- [x] Implement checkout replay, zero-total settlement, loyalty adjustments, and database protections.
- [x] Audit dependencies, update affected packages, and sanitize console logs.
- [x] Separate the header, checkout drawer, map loading, and order confirmation.
- [x] Profile API queries before and after the dashboard optimization.
- [x] Reproduce stale cart submissions, check the reviewed cart in the checkout transaction, and measure checkout at one and 24 lines.
- [x] Refine the storefront and run browser checks at the requested widths.
- [x] Add public metadata, readiness checks, and local and CI verification commands.
- [ ] Validate the production proxy chain, managed Redis, and migration rollout in staging.
- [ ] Run merchant and identity provider sandbox acceptance with the target service configuration.
- [ ] Run a production-like load exercise and collect field Web Vitals once there is representative traffic.

## Baseline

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

### PostgreSQL profile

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

### Measured changes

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
| Lighthouse mobile, development server | N/A | 77/100, LCP 2.25 s, CLS 0.006, TBT 1,004 ms | Single diagnostic run |
| Field LCP, INP, CLS | N/A | N/A | No field telemetry |

These timings describe local samples, which are too small to estimate
production latency. Checkout was profiled separately using rolled-back cash
orders, disabled notifications and five warm trials. Its median increased even
as the SQL count fell. Staging checkout latency remains an open release check.
The query budgets for checkout and the dashboard have regression coverage.
Lighthouse 13.7.0 flagged slow host CPU calibration. Its development-server
result includes development JavaScript and does not establish production
Web Vitals.

## Browser evidence

Chrome via Playwright connected the actual Next.js and Django servers with
synthetic local data. The Browser plugin was absent. The smoke test exercises
catalog search and filtering, product navigation, password sign-in, cart
quantity, delivery date, invalid promo feedback, test card payment, order
history, a 100% promotion with no payment due, order isolation, and the staff
dashboard. A customer sees the staff access restriction, while the synthetic
staff user can sign into the support inbox. The suite also checks keyboard
focus, Escape, and focus restoration. It restricts browser requests to the
local storefront and API.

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

## Verification on December 3, 2026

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

## Skills applied

| Guidance | Domain | Implementation |
| --- | --- | --- |
| Repository and Codex `AGENTS.md` | Engineering workflow | Preserve established stack and baseline, verify milestones, and use local commits for this branch. |
| React Best Practices and installed Next.js docs | Frontend | Review client boundaries, defer checkout UI, avoid duplicate requests, and keep private data out of shared caches. |
| Frontend App Builder, Frontend Design, and ImageGen | Product design | Use the botanical brief to define visual hierarchy, a limited palette, and a reference for the storefront. |
| Frontend Testing Debugging | Browser QA | Capture rendered screens and verify interaction; use Chrome via Playwright when the Browser plugin is absent. |
| Security Best Practices | Defensive review | Use server-side permission enforcement, audit dependencies, and remove personal data from console logs. |
| Supabase and Postgres Best Practices | Database | Keep Django tables private, acquire locks consistently, and measure query costs before adding indexes. |
| Vercel Deployments/CICD and Full-Story Verification | Delivery | Validate the build locally and trace browser actions through Django and Postgres before assessing readiness. |
