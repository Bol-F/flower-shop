"use client";

import type { Currency } from "@/lib/types";
import { fill, type CartCopy, type CheckoutCopy } from "./checkoutText";
import { sectionTitle } from "./ui";

interface Props {
  cartText: CartCopy;
  text: CheckoutCopy;
  currency: Currency;
  formatPrice: (amount: number, currency: Currency) => string;
  subtotal: number;
  deliveryFee: number | null;
  deliveryFailed: boolean;
  zoneName: string | null;
  promoDiscount: number;
  paymentLabel: string | null;
  formattedTotal: string;
}

const row = "flex items-baseline justify-between gap-3 py-1.5";

export default function OrderSummary({
  cartText,
  text,
  currency,
  formatPrice,
  subtotal,
  deliveryFee,
  deliveryFailed,
  zoneName,
  promoDiscount,
  paymentLabel,
  formattedTotal,
}: Props) {
  return (
    <section aria-labelledby="checkout-summary-title" className="rounded-md bg-paper p-4">
      <h3 id="checkout-summary-title" className={sectionTitle}>
        {text.summary}
      </h3>
      <dl className="mt-2 text-sm [&_dd]:text-right [&_dd]:tabular-nums">
        <div className={row}>
          <dt className="text-stone">{cartText.subtotal}</dt>
          <dd className="font-medium">{formatPrice(subtotal, currency)}</dd>
        </div>
        <div className={row}>
          <dt className="text-stone">
            {zoneName ? fill(text.summaryDeliveryZone, { zone: zoneName }) : text.summaryDelivery}
          </dt>
          <dd className="font-medium">
            {deliveryFee === null
              ? deliveryFailed
                ? text.unavailable
                : text.loading
              : deliveryFee === 0
                ? text.free
                : formatPrice(deliveryFee, currency)}
          </dd>
        </div>
        {promoDiscount > 0 && (
          <div className={row}>
            <dt className="text-stone">{text.summaryPromo}</dt>
            <dd className="font-semibold text-pine">−{formatPrice(promoDiscount, currency)}</dd>
          </div>
        )}
        <div className={row}>
          <dt className="text-stone">{text.summaryPayment}</dt>
          <dd className="text-right">{paymentLabel ?? text.noPaymentDue}</dd>
        </div>
        <div className={`${row} mt-2 border-t border-line pt-3`}>
          <dt className="font-semibold text-ink">{cartText.total}</dt>
          <dd className="text-xl font-semibold text-pinedeep">{formattedTotal}</dd>
        </div>
      </dl>
    </section>
  );
}
