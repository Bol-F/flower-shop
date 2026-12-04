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
```

## Frontend

The storefront layout mounts browser state, navigation, and support. Catalog
components share public category requests while they are in flight. The header
loads the cart drawer only when opened. The drawer controls the cart and checkout
form, defers the map picker, and hands order confirmation to its own component.
The native modal dialog handles focus containment and Escape. Public product
details resolve on the server with a request scoped React cache. The client
refreshes product state for stock and price changes.

The catalog waits for customer cart hydration before enabling selection
controls. Product cards fetch the detail route when the shopper opens a
bouquet. Scrolling the grid does not issue speculative product detail requests.

## Orders

An order belongs to a user and contains price and quantity snapshots in order
items. Online orders can have multiple attempts over time. A payment attempt
has its own events and provider references. A free order has a reason in its
order events. Loyalty entries are written against the same order within the
financial transaction that determines eligibility.

Private PostgreSQL tables are accessed by Django. The storefront uses Django's
REST API and never connects to the database or receives merchant credentials.
Protected REST responses use `no-store`. Responses without an explicit cache
policy default to `private, no-store`.
