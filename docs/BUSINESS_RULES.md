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
  record a reason and acting user. Payme and Click retain their provider-specific
  contracts. Stripe is disabled.

## Loyalty points

Delivered, eligible positive-value orders earn one point per whole base price
unit, with a minimum of one point. The order's existing gross award field
remains the historical amount. The ledger has one earning and at most one
reversal per order. The order and account rows are locked while a balance
changes. A full refund or cancellation reverses the historical award once.

If the available balance cannot cover a reversal, the shortfall becomes points
debt. New earnings pay down that debt before increasing available points.
Existing balances and historical awards are preserved when the migration runs.
The application has no points redemption or partial refund checkout contract.

See the [API reference](API.md) for response codes and the
[production readiness report](PRODUCTION_READINESS.md) for verification.
