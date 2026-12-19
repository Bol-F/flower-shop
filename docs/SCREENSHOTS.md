# Product screenshots

## Floral studio redesign

| View | Baseline at `b1cfaa9` | Updated storefront |
| --- | --- | --- |
| Desktop homepage | [Before](https://github.com/Bol-F/flower-shop/blob/b1cfaa9/docs/screenshots/review-desktop.png) | [After](screenshots/review-desktop.png) |
| Mobile homepage | [Before](https://github.com/Bol-F/flower-shop/blob/b1cfaa9/docs/screenshots/review-mobile.png) | [After](screenshots/review-mobile.png) |
| Tablet homepage | — | [768 × 900](screenshots/review-tablet.png) |
| Mobile product | — | [Opening a bouquet after closing the cart](screenshots/review-product-mobile.png) |
| Mobile checkout | — | [Two bouquets, delivery details, and delivery zone](screenshots/review-checkout.png) |
| Paid order | — | [Russian](screenshots/review-order-RU.png) and [Uzbek](screenshots/review-order-UZ.png) |

The earlier demo is available for [desktop](screenshots/review-before-desktop.png)
and [mobile](screenshots/review-before-mobile.png). The product view comes from
a separate 375px Playwright navigation check. The other updated views were captured
by `npm run test:e2e:production` (desktop at 1440 × 980, mobile at 390 × 900)
against the compiled build, the synthetic Django catalog, and a disposable
customer account. The address and phone in the checkout view are synthetic
fixture values. See the [design system](DESIGN_SYSTEM.md) for the typography,
responsive layout and control behavior.

## Earlier demo gallery

These are actual browser captures of the seeded local demo, not mockups. The
catalog uses demo products and the paid order uses the **test** provider; no
real card or customer data appears in these images. Captures were taken at
1440 × 900 (desktop) and 390 × 844 (mobile).

The gallery includes legacy sample-account and order data. Those shared logins
are now retired; current startup seeding installs only catalog data, images,
delivery zones, and promotions.

![Bloom & Petal storefront](screenshots/homepage.png)

## Customer journey

| Screen | What it shows |
| --- | --- |
| [Catalog](screenshots/catalog.png) | API-backed products, stock badges, and demo photos |
| [Product detail](screenshots/product-detail.png) | Price, stock, delivery note, and description |
| [Reviews](screenshots/reviews.png) | Product-specific review section |
| [Cart](screenshots/cart.png) | Authenticated cart and total |
| [Checkout](screenshots/checkout.png) | Delivery form and payment choices |
| [Paid test order](screenshots/order-success.png) | Test-only payment confirmation; no money charged |
| [Order history](screenshots/order-history.png) | Payment state and fulfillment timeline |
| [Support chat](screenshots/support-chat.png) | Customer support widget |
| [Sign-in](screenshots/auth.png) | Email login and optional OAuth availability |

## Staff

| Screen | What it shows |
| --- | --- |
| [Workspace](screenshots/staff-dashboard.png) | Order metrics and delivery queue |
| [Support inbox](screenshots/support-inbox.png) | Staff conversation queue |

## Mobile

| Screen | What it shows |
| --- | --- |
| [Homepage](screenshots/mobile-homepage.png) | Responsive landing page |
| [Catalog](screenshots/mobile-catalog.png) | Single-column product browsing |
| [Checkout](screenshots/mobile-checkout.png) | Narrow-screen delivery form |
| [Profile](screenshots/mobile-profile.png) | Customer account settings |

## Reproducing the captures

Start Django and Next.js using the [local setup](../README.md#local-setup),
run `python manage.py seed_demo` **only against a development database**, and
register a private local customer account. Create a private local operator with
`python manage.py createsuperuser`, then provision any ordinary staff account
with the required permissions in Django admin. The seed command does not print
or create login credentials. Create synthetic orders, reviews, and support
messages through the local workflows when reproducing account-specific screens.
Enable the development test provider for the paid-order screen. Do not capture
or commit private login credentials, real customer information, access tokens,
or provider credentials.

The former checklist also named empty search, a dedicated timeline, individual
staff order/stock pages, and Django admin screenshots. Those files were never
created, so they are not linked here. The order-history and workspace captures
already show the timeline, delivery queue, and staff overview.
