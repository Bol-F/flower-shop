# Checkout and settlement rules

- Django calculates the payable total using current product prices, quantities,
  city delivery rules, and the eligible promotion. Products are locked in
  primary key order before inventory is reserved. Cart changes and checkout
  take the same customer cart lock.
- Checkout accepts a customer-scoped `checkout_id`. An exact replay returns the
  original order even if the cart or delivery options have since changed.
  Reusing the key with different input returns a conflict. Django stores a
  request digest with the order. The storefront reuses its ID for an unchanged
  checkout in the open drawer and prevents a second request while one is pending.
- The storefront waits for queued cart writes before checkout. It submits the
  quantities and payable total the customer reviewed. If they differ from the
  locked cart or Django's calculation, the transaction stops before stock,
  promotions, or payments are updated. The customer can confirm the revised cart.
- A successful checkout consumes a promotion use, including when the order is
  free. Failed checkouts roll the transaction back. A cancellation releases the
  stock reservation once. It does not restore promotion usage. The storefront
  requires a fresh promotion quote if the subtotal or code changes. Django
  revalidates the promotion when it creates the order.
- A payable total of exactly `0.00` records `not_required` and a
  `no_payment_required` order event. It has no payment attempt, provider
  reference, or paid timestamp. A free order can enter normal fulfillment and
  can be cancelled before fulfillment. It contributes no revenue or points.
- Hosted payments are resolved by verified provider callbacks. The browser
  return page reads status. Staff payment adjustments are restricted to cash and
  require a reason; the acting user is recorded. Payme and Click retain their
  provider-specific contracts. Stripe is disabled.
- New-order and status-change notifications are sent after the transaction
  commits, so a rolled-back checkout is never announced.

## Cart limits

- One cart line holds at most `CART_MAX_ITEM_QUANTITY` units (default 10). The
  cart API, the cart admin, and checkout reject more. Guest-cart merge and
  repeat order clamp to the lower of stock and the cap and report what they
  adjusted.
- Checkout reserves stock for every payment method. Cash orders are never
  expired automatically, so a customer may hold at most
  `MAX_OPEN_CASH_ORDERS_PER_CUSTOMER` (default 3) cash orders that are unpaid,
  not delivered or cancelled, and still reserve stock. Further cash checkouts
  with a payable total are refused; card checkout stays available.

## Stock

- Checkout subtracts stock under product row locks. Cancellation and refund
  settlement return it at most once, guarded by the order's
  `inventory_released_at`.
- Staff never write back a stock value read earlier. The API takes either a
  new `stock` with the `expected_stock` the editor loaded (a mismatch returns
  `409` and changes nothing) or a relative `stock_adjustment`.
- In Django admin, an existing product's stock is read-only and changes only
  through the relative **Stock adjustment** field, applied under a row lock
  when the form is saved. The change history records the before and after
  values. Stock is not editable from the product list. New products set their
  initial stock directly.
- A stock adjustment cannot take stock below zero.
- `seed_demo` creates missing demo rows and leaves existing stock, prices,
  availability, and staff edits unchanged. Only `--reset` overwrites them, and
  it ignores stock reserved by open orders.

## Reservation expiry

`release_expired_reservations` (or the `expire_unpaid_orders` Celery beat task,
which runs the same function) cancels online orders that:

- were paid by `card` or `online`;
- are pending or confirmed;
- have payment status pending, failed, or refunded;
- still hold their reservation; and
- have not changed for `PAYMENT_RESERVATION_TTL_MINUTES` (default 720).

Each order is re-checked under its row lock, cancelled with its stock
returned, and recorded in the order history with the reason "Payment
reservation expired before confirmation." An order whose provider transaction
is processing or attached is skipped until the provider settles it. Cash and
zero-total orders never expire. Separately, when Payme sends a create or
perform call for a transaction created 12 or more hours earlier and not yet
performed, the app cancels that transaction, cancels the unpaid order, and
returns its stock.

## Refunds

A refund is a confirmed provider cancellation of a paid transaction (Payme
`CancelTransaction`) or a staff cash adjustment from paid to refunded. The
order is settled in the same transaction:

- Pending or confirmed: the order is cancelled and its stock returned once.
- Preparing or courier picked up (and the legacy processing and shipped
  stages): the flowers may already be cut or on the way, so stock is not
  returned. The order keeps its stage with payment `refunded`, and a
  `refund_stock_review` payment event records the stage and items. The order
  cannot advance or be paid again. Staff cancel it with a reason and decide
  whether the items return to stock.
- Delivered or already cancelled: status and stock are unchanged.

A loyalty award is reversed once in every case. Promotion usage is not
restored. Repeated callbacks or adjustments do not settle an order twice.

## Loyalty points

An order earns points once it is both delivered and paid, with a positive
total: one point per whole base price unit, with a minimum of one point. A
cash order earns when staff record the cash as paid, never while it is merely
unpaid. The order's existing gross award field remains the historical amount.
The ledger has one earning and at most one reversal per order. The order and
account rows are locked while a balance changes. A refund or cancellation
reverses the historical award once.

If the available balance cannot cover a reversal, the shortfall becomes points
debt. New earnings pay down that debt before increasing available points.
Existing balances and historical awards are preserved when the migration runs.
The balance and debt are read-only in Django admin, including for superusers;
only the ledger changes them. The application has no points redemption or
partial refund checkout contract.

See the [API reference](API.md) for response codes and the
[production readiness report](PRODUCTION_READINESS.md) for verification.
