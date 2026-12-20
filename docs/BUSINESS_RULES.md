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
- Each customer may use a promotion code once. An order that was cancelled
  keeps its counted use, and its customer may spend that same use on one new
  order, even after the code has reached its limit. Ordering and cancelling
  repeatedly therefore cannot use up a limited code.
- The contact and recipient phones must be numbers the courier can call.
  Uzbek numbers may leave out `+998`; other countries need their code. Orders
  store them as `+<country code><digits>`.
- A payable total of exactly `0.00` records `not_required` and a
  `no_payment_required` order event. It has no payment attempt, provider
  reference, or paid timestamp. A free order can enter normal fulfillment and
  can be cancelled before fulfillment. It contributes no revenue or points.
- Hosted payments are resolved by verified provider callbacks. The browser
  return page reads status. Staff payment adjustments are restricted to cash and
  require a reason; the acting user is recorded. Payme and Click retain their
  provider-specific contracts. Stripe is disabled.
- No online payment may start once the order's delivery window has ended in
  Tashkent time, because staff cannot prepare an unpaid online order. Opening
  or resuming a payment, the test payment, Payme's check and create calls, and
  Click's prepare call are all refused from that moment. The two-hour checkout
  limit does not apply here, since staff may move an order to a shorter window.
  An order without a delivery date or window stays payable. A transaction the
  provider created before the window ended still settles: Payme perform and
  Click complete do not look at the window.
- New-order, status-change, payment and refund notifications are sent after
  the transaction commits, so a rolled-back checkout is never announced. With
  `NOTIFICATIONS_ASYNC=true` they are queued to a Celery worker instead of
  being sent in the request; if the broker cannot take one, it is sent in the
  request as before. A failed notification never fails or rolls back the
  order. Customer email is written in the customer's saved language (English,
  Russian or Uzbek). Staff Telegram messages and the notification log stay in
  English.

## Business calendar

The shop works on Asia/Tashkent time. The server's `TIME_ZONE` stays UTC for
storage and logs, but every "today", calendar date and day boundary that
customers or staff see, or that a rule compares with a delivery date, uses the
Tashkent day (`apps/orders/business_day.py`):

- Checkout refuses a delivery date before today's Tashkent date or more than 60
  days after it, and a delivery window that ends in two hours or less, so the
  florist has time to make and deliver the bouquet. Today's last order is
  therefore just before 19:00. Both limits are constants in
  `apps/orders/delivery_schedule.py`, mirrored in the storefront's
  `lib/delivery-slots.ts`.
- When staff change the date or window in the Django admin order form, it
  refuses only past dates and windows that have already ended: they may book
  later dates or a shorter preparation time.
- Delivery and recipient details of a delivered or cancelled order are
  read-only there; its notes stay editable. If the order closes while staff
  have its form open (for example the reservation sweep cancels it), saving is
  refused with a message that nothing was saved.
- The staff dashboard's today and month figures, the admin's overdue filter,
  and the admin dashboard's date use the Tashkent day.
- Django admin date filters ("Today", "Past 7 days"), date hierarchies and
  displayed times on orders, payment attempts and events, notification logs,
  products, reviews and support messages use the Tashkent clock.

Between 00:00 and 05:00 Tashkent time these all show the new day, although
the date in UTC is still the previous one.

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
  `409` with code `stock_conflict` and changes nothing) or a relative
  `stock_adjustment`.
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
- have not changed for `PAYMENT_RESERVATION_TTL_MINUTES` (default 720), or have
  a delivery window that has ended, after which they can no longer be paid.

Each order is re-checked under its row lock, cancelled with its stock
returned, and recorded in the order history with the reason "Payment
reservation expired before confirmation." or "Delivery window ended before
payment was confirmed." An order whose provider transaction
is processing or attached is skipped until the provider settles it. Cash and
zero-total orders never expire. Separately, when Payme sends a create or
perform call for a transaction created 12 or more hours earlier and not yet
performed, the app cancels that transaction, cancels the unpaid order, and
returns its stock.

## Refunds

A refund is a confirmed provider cancellation of a paid transaction (Payme
`CancelTransaction`), a staff cash adjustment from paid to refunded, or a
Click refund that staff made in the Click merchant cabinet and recorded in
Django admin with a reason (Click sends no reversal callback). The order is
settled in the same transaction:

- Pending or confirmed: the order is cancelled and its stock returned once.
- Preparing or courier picked up (and the legacy processing and shipped
  stages): the flowers may already be cut or on the way, so stock is not
  returned. The order keeps its stage with payment `refunded`, and a
  `refund_stock_review` payment event records the stage and items. The order
  cannot advance or be paid again. Staff cancel it with a reason and decide
  whether the items return to stock.
- Delivered or already cancelled: status and stock are unchanged.

A loyalty award is reversed once in every case. Promotion usage is not
restored. Repeated callbacks, adjustments or recordings do not settle an order
twice. The customer is notified of the refund once, after it commits, through
the order notification channels.

Recording a Click refund needs both `orders.change_order` and
`orders.change_paymentattempt`, a reason, and confirmation that the money was
already returned in the Click merchant cabinet. It applies only to an order
whose payment is `paid` through a completed Click payment. Nothing is sent to
Click, so staff must reconcile the cabinet and the recorded refunds.

## Reviews

A customer may review a product once an order of theirs that contains it has
been delivered, one review per product. Reviews written before this rule stay;
their authors can still edit or delete them, but not write a new one without a
delivered order.

## Accounts

- A new email/password account starts with an unverified address and is
  sent a verification link when email delivery is configured. An unverified
  account can sign in, shop and order like any other.
- An account whose address is unverified can be claimed by whoever signs in
  with Google or GitHub using that address, verified by the provider. The
  claim ends every session, removes the password and any linked providers,
  links the new provider and marks the address verified; orders, points and
  other account data stay. Staff, superuser and disabled accounts are never
  claimed, and verified accounts are only ever linked from inside the account.
- An account without a password (created through a provider, or claimed) can
  set one after a recent provider sign-in.
- Registration and profile changes accept only an active city, by name or
  slug, and store its name. A registration without a city keeps the default,
  Tashkent; a profile may keep a city the shop no longer serves until it is
  changed.
- "Sign out everywhere", changing the password, setting a first password,
  disconnecting a provider and a claim end every earlier session of the
  account at once. Except after "sign out everywhere", the person who acted
  (for a claim, the person who signed in with the provider) continues in a
  new session. Failed password sign-ins are limited per account and per
  client address.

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
