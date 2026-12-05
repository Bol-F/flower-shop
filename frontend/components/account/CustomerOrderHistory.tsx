"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import {
  apiErrorMessage,
  cancelOrder,
  fetchOrders,
  initializePayment,
  payTestOrder,
  repeatOrder,
  type ApiOrder,
} from "@/lib/api";
import { usePriceFormatter, useStore } from "@/lib/store";
import type { Currency } from "@/lib/types";
import { leaveFor } from "./navigation";
import {
  OrderStatusTimeline,
  deliveryMapUrl,
  formatDateTime,
  formatDeliveryDate,
  neutralTagClass,
  orderStatusTagClass,
  paymentStatusTagClass,
} from "./orderDisplay";
import {
  EmptyPanel,
  FormError,
  LoadingRows,
  headingClass,
  panelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./ui";

const activePaymentStatuses = ["created", "pending", "processing"];

/** The hosted checkout an unpaid order can still be paid through, if any. */
function onlineProvider(order: ApiOrder): "payme" | "click" | null {
  if (order.payment_method === "cash" || order.status === "cancelled") return null;
  if (order.payment_status === "paid" || order.payment_status === "not_required") return null;
  if (order.payment_status === "refunded") return null;
  const provider = order.latest_payment?.provider ?? order.payment_provider;
  return provider === "payme" || provider === "click" ? provider : null;
}

const detailLabelClass = "text-xs font-medium text-stone";

export default function CustomerOrderHistory({ currency }: { currency: Currency }) {
  const formatPrice = usePriceFormatter();
  const { showToast, reloadCart } = useStore();
  const ids = useId();
  const [orders, setOrders] = useState<ApiOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [repeatingId, setRepeatingId] = useState<number | null>(null);
  const [testPayingId, setTestPayingId] = useState<number | null>(null);
  const [paymentActionId, setPaymentActionId] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    fetchOrders().then(
      (data) => {
        if (!active) return;
        setOrders(data);
        setError("");
        setLoading(false);
      },
      (err: unknown) => {
        if (!active) return;
        setError(
          apiErrorMessage(
            err,
            "We couldn't load your orders. Check your connection and try again.",
          ),
        );
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function onRepeatOrder(orderId: number) {
    setError("");
    try {
      setRepeatingId(orderId);
      const result = await repeatOrder(orderId);
      await reloadCart();
      const skipped = result.skipped.length
        ? ` ${result.skipped.length} item(s) are no longer available.`
        : "";
      showToast(`Added ${result.cart.total_items} item(s) to your cart.${skipped}`, {
        tone: skipped ? "warning" : "success",
      });
    } catch (err) {
      setError(apiErrorMessage(err, "We couldn't add this order to your cart. Try again."));
    } finally {
      setRepeatingId(null);
    }
  }

  async function onPayTestOrder(orderId: number) {
    setError("");
    try {
      setTestPayingId(orderId);
      const updated = await payTestOrder(orderId);
      setOrders((current) => current.map((order) => (order.id === updated.id ? updated : order)));
      showToast(`Order #${updated.id} paid`, { tone: "success" });
    } catch (err) {
      setError(apiErrorMessage(err, "We couldn't complete this test payment. Try again."));
    } finally {
      setTestPayingId(null);
    }
  }

  async function onContinuePayment(order: ApiOrder) {
    const provider = onlineProvider(order);
    if (!provider) return;
    const current = order.latest_payment;
    setError("");
    try {
      setPaymentActionId(order.id);
      const payment =
        current?.checkout_url && activePaymentStatuses.includes(current.status)
          ? current
          : await initializePayment(order.id, provider, `retry-${order.id}-${crypto.randomUUID()}`);
      setOrders((items) =>
        items.map((item) => (item.id === order.id ? { ...item, latest_payment: payment } : item)),
      );
      if (!payment.checkout_url) {
        throw new Error("The payment page isn't available right now. Try again in a moment.");
      }
      leaveFor(payment.checkout_url);
    } catch (err) {
      setError(apiErrorMessage(err, "We couldn't open the payment page. Try again."));
    } finally {
      setPaymentActionId(null);
    }
  }

  async function onCancelOrder(orderId: number) {
    setError("");
    try {
      setPaymentActionId(orderId);
      const updated = await cancelOrder(orderId);
      setOrders((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      showToast(`Order #${updated.id} cancelled`, { tone: "success" });
    } catch (err) {
      setError(apiErrorMessage(err, "We couldn't cancel this order. Try again."));
    } finally {
      setPaymentActionId(null);
    }
  }

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id={`${ids}-title`} className={headingClass}>
          Your orders
        </h2>
        {orders.length > 0 && (
          <p className="text-sm text-stone">
            {orders.length} {orders.length === 1 ? "order" : "orders"}
          </p>
        )}
      </div>

      <FormError message={error} className="mt-4" />

      {loading ? (
        <LoadingRows label="Loading your orders" />
      ) : orders.length === 0 ? (
        error ? null : (
          <EmptyPanel
            title="No orders yet"
            text="When you place an order, you can follow its delivery and payment here."
            action={
              <Link href="/#catalog" className={primaryButtonClass}>
                Browse bouquets
              </Link>
            }
          />
        )
      ) : (
        <ol className="mt-4 divide-y divide-line border-t border-line">
          {orders.map((order) => {
            const total = Number.parseFloat(order.total_price);
            const subtotal = Number.parseFloat(order.subtotal_price) || 0;
            const deliveryFee = Number.parseFloat(order.delivery_fee) || 0;
            const discount = Number.parseFloat(order.discount_amount) || 0;
            const mapUrl = deliveryMapUrl(order);
            const canPayTest =
              order.payment_provider === "test" &&
              (order.payment_method === "card" || order.payment_method === "online") &&
              order.payment_status === "pending";
            const provider = canPayTest ? null : onlineProvider(order);
            const canCancel =
              ["pending", "confirmed"].includes(order.status) && order.payment_status !== "paid";
            return (
              <li key={order.id} className="py-5">
                <article aria-labelledby={`${ids}-order-${order.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 id={`${ids}-order-${order.id}`} className="font-display text-xl text-ink">
                        Order #{order.id}
                      </h3>
                      <p className="mt-0.5 text-sm text-stone">
                        Placed {formatDateTime(order.created_at)}
                      </p>
                    </div>
                    <div className="text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <span className={orderStatusTagClass(order.status)}>
                          {order.status_display}
                        </span>
                        <span className={paymentStatusTagClass(order.payment_status)}>
                          {order.payment_status_display}
                        </span>
                      </div>
                      <p className="mt-2 text-lg font-semibold text-ink">
                        {formatPrice(Number.isFinite(total) ? total : 0, currency)}
                      </p>
                    </div>
                  </div>

                  <OrderStatusTimeline steps={order.status_timeline} />

                  <ul className="mt-4 grid gap-1.5 text-sm">
                    {order.items.map((item) => (
                      <li key={item.id} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 break-words text-ink">
                          {item.quantity} × {item.product_name}
                        </span>
                        <span className="shrink-0 text-stone">
                          {formatPrice(Number.parseFloat(item.subtotal) || 0, currency)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <dl className="mt-4 grid gap-4 rounded-sm bg-paper p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className={detailLabelClass}>Delivery</dt>
                      <dd className="mt-1 text-ink">{formatDeliveryDate(order.delivery_date)}</dd>
                      <dd className="text-stone">
                        {order.delivery_time_slot_display || order.delivery_time_slot}
                      </dd>
                      <dd className="text-stone">
                        {[order.city_name, order.delivery_zone?.name].filter(Boolean).join(", ")}
                      </dd>
                      {order.delivery_requires_confirmation && (
                        <dd className="mt-1 text-stone">
                          We&apos;ll confirm delivery to this area with you.
                        </dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>Recipient</dt>
                      <dd className="mt-1 text-ink">{order.recipient_name || "You"}</dd>
                      <dd className="text-stone">{order.recipient_phone || order.phone}</dd>
                      {order.call_recipient_before_delivery && (
                        <dd className="text-stone">We&apos;ll call before delivering.</dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>Payment</dt>
                      <dd className="mt-1">
                        <span className={neutralTagClass}>{order.payment_method_display}</span>
                      </dd>
                      {order.paid_at && (
                        <dd className="mt-1 text-stone">Paid {formatDateTime(order.paid_at)}</dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>Summary</dt>
                      <dd className="mt-1 text-stone">Items {formatPrice(subtotal, currency)}</dd>
                      <dd className="text-stone">
                        Delivery {deliveryFee === 0 ? "free" : formatPrice(deliveryFee, currency)}
                      </dd>
                      {discount > 0 && (
                        <dd className="text-stone">Discount −{formatPrice(discount, currency)}</dd>
                      )}
                      {order.loyalty_points_earned > 0 && (
                        <dd className="text-stone">
                          {order.loyalty_points_earned} loyalty points earned
                        </dd>
                      )}
                    </div>
                  </dl>

                  <p className="mt-4 break-words text-sm text-stone">
                    {order.delivery_address || order.shipping_address}
                    {mapUrl && (
                      <>
                        {" "}
                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-pine underline-offset-4 hover:underline"
                        >
                          View on map <span className="sr-only">(opens in a new tab)</span>
                        </a>
                      </>
                    )}
                  </p>
                  {order.gift_note && (
                    <p className="mt-2 break-words text-sm text-ink">
                      Card message: {order.gift_note}
                    </p>
                  )}
                  {order.notes && (
                    <p className="mt-1 break-words text-sm text-stone">{order.notes}</p>
                  )}

                  {canPayTest && (
                    <p className="mt-4 text-sm text-stone">
                      This order uses test payments. No money will be charged.
                    </p>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2">
                    {canPayTest && (
                      <button
                        type="button"
                        disabled={testPayingId === order.id}
                        onClick={() => void onPayTestOrder(order.id)}
                        className={primaryButtonClass}
                      >
                        {testPayingId === order.id ? "Paying…" : "Pay test order"}
                      </button>
                    )}
                    {provider && (
                      <button
                        type="button"
                        disabled={paymentActionId === order.id}
                        onClick={() => void onContinuePayment(order)}
                        className={primaryButtonClass}
                      >
                        {paymentActionId === order.id ? "Opening payment…" : "Continue payment"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={repeatingId === order.id}
                      onClick={() => void onRepeatOrder(order.id)}
                      className={secondaryButtonClass}
                    >
                      {repeatingId === order.id ? "Adding to cart…" : "Order again"}
                    </button>
                    {canCancel && (
                      <button
                        type="button"
                        disabled={paymentActionId === order.id}
                        onClick={() => void onCancelOrder(order.id)}
                        className={secondaryButtonClass}
                      >
                        Cancel order <span className="sr-only">#{order.id}</span>
                      </button>
                    )}
                  </div>
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
