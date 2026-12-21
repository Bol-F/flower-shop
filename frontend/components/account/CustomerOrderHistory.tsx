"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import {
  apiErrorMessage,
  cancelOrder,
  fetchOrders,
  initializePayment,
  payTestOrder,
  repeatOrder,
  type ApiOrder,
} from "@/lib/api";
import { copy, fill, plural } from "@/lib/i18n";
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
  const { language, showToast, reloadCart } = useStore();
  const t = copy[language].orders;
  // Handlers finish after awaits; they word their messages in the language shown then.
  const text = useRef(t);
  useEffect(() => {
    text.current = t;
  }, [t]);
  const ids = useId();
  const [orders, setOrders] = useState<ApiOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Shown with the order it concerns; the top of a long list can be off screen.
  const [actionError, setActionError] = useState<{ orderId: number; message: string } | null>(null);
  const [repeatingId, setRepeatingId] = useState<number | null>(null);
  const [testPayingId, setTestPayingId] = useState<number | null>(null);
  const [paymentActionId, setPaymentActionId] = useState<number | null>(null);
  const changingOrder = paymentActionId !== null || testPayingId !== null;
  const loadedLanguage = useRef<typeof language | null>(null);

  useEffect(() => {
    // Status, payment method and delivery labels come from Django. Wait for
    // any local payment or cancellation to settle before refreshing them.
    if (changingOrder || loadedLanguage.current === language) return;
    let active = true;
    fetchOrders().then(
      (data) => {
        if (!active) return;
        loadedLanguage.current = language;
        setOrders(data);
        setError("");
        setActionError(null);
        setLoading(false);
      },
      (err: unknown) => {
        if (!active) return;
        setError(apiErrorMessage(err, text.current.loadFailed));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [language, changingOrder]);

  async function onRepeatOrder(orderId: number) {
    setActionError(null);
    try {
      setRepeatingId(orderId);
      const result = await repeatOrder(orderId);
      await reloadCart();
      const words = text.current;
      // What this reorder put in the cart, not everything the cart already held.
      const addedCount = result.added.reduce((sum, line) => sum + line.quantity, 0);
      const parts = [
        addedCount || !result.skipped.length ? fill(words.added, { count: addedCount }) : "",
        result.skipped.length ? fill(words.skipped, { count: result.skipped.length }) : "",
      ].filter(Boolean);
      showToast(parts.join(" "), {
        tone: result.skipped.length ? "warning" : "success",
      });
    } catch (err) {
      setActionError({ orderId, message: apiErrorMessage(err, text.current.repeatFailed) });
    } finally {
      setRepeatingId(null);
    }
  }

  async function onPayTestOrder(orderId: number) {
    setActionError(null);
    try {
      setTestPayingId(orderId);
      const updated = await payTestOrder(orderId);
      setOrders((current) => current.map((order) => (order.id === updated.id ? updated : order)));
      showToast(fill(text.current.paid, { id: updated.id }), { tone: "success" });
    } catch (err) {
      setActionError({ orderId, message: apiErrorMessage(err, text.current.testPayFailed) });
    } finally {
      setTestPayingId(null);
    }
  }

  async function onContinuePayment(order: ApiOrder) {
    const provider = onlineProvider(order);
    if (!provider) return;
    setActionError(null);
    try {
      setPaymentActionId(order.id);
      // Ask the server even when a checkout link is already known: it returns the
      // open payment, or explains why the order can no longer be paid.
      const payment = await initializePayment(
        order.id,
        provider,
        `retry-${order.id}-${crypto.randomUUID()}`,
      );
      setOrders((items) =>
        items.map((item) => (item.id === order.id ? { ...item, latest_payment: payment } : item)),
      );
      if (!payment.checkout_url) {
        throw new Error(text.current.paymentPageUnavailable);
      }
      leaveFor(payment.checkout_url);
    } catch (err) {
      setActionError({
        orderId: order.id,
        message: apiErrorMessage(err, text.current.openPaymentFailed),
      });
    } finally {
      setPaymentActionId(null);
    }
  }

  async function onCancelOrder(orderId: number) {
    setActionError(null);
    try {
      setPaymentActionId(orderId);
      const updated = await cancelOrder(orderId);
      setOrders((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      showToast(fill(text.current.cancelled, { id: updated.id }), { tone: "success" });
    } catch (err) {
      setActionError({ orderId, message: apiErrorMessage(err, text.current.cancelFailed) });
    } finally {
      setPaymentActionId(null);
    }
  }

  return (
    <section
      id="orders"
      tabIndex={-1}
      aria-labelledby={`${ids}-title`}
      className={`${panelClass} scroll-mt-24`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id={`${ids}-title`} className={headingClass}>
          {t.title}
        </h2>
        {orders.length > 0 && (
          <p className="text-sm text-stone">{plural(language, orders.length, t.count)}</p>
        )}
      </div>

      <FormError message={error} className="mt-4" />

      {loading ? (
        <LoadingRows label={t.loading} />
      ) : orders.length === 0 ? (
        error ? null : (
          <EmptyPanel
            title={t.emptyTitle}
            text={t.emptyText}
            action={
              <Link href="/#catalog" className={primaryButtonClass}>
                {t.browse}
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
                        {fill(t.order, { id: order.id })}
                      </h3>
                      <p className="mt-0.5 text-sm text-stone">
                        {fill(t.placed, { date: formatDateTime(order.created_at, language) })}
                      </p>
                    </div>
                    <div className="sm:text-right">
                      <div className="flex flex-wrap gap-1.5 sm:justify-end">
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

                  <OrderStatusTimeline steps={order.status_timeline} language={language} />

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

                  <dl className="mt-4 grid grid-cols-1 gap-4 rounded-sm bg-paper p-4 text-sm [overflow-wrap:anywhere] sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <dt className={detailLabelClass}>{t.delivery}</dt>
                      <dd className="mt-1 text-ink">
                        {formatDeliveryDate(order.delivery_date, language)}
                      </dd>
                      <dd className="text-stone">
                        {order.delivery_time_slot_display || order.delivery_time_slot}
                      </dd>
                      <dd className="text-stone">
                        {[order.city_name, order.delivery_zone?.name].filter(Boolean).join(", ")}
                      </dd>
                      {order.delivery_requires_confirmation && (
                        <dd className="mt-1 text-stone">{t.confirmArea}</dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>{t.recipient}</dt>
                      <dd className="mt-1 text-ink">{order.recipient_name || t.recipientYou}</dd>
                      <dd className="text-stone">{order.recipient_phone || order.phone}</dd>
                      {order.call_recipient_before_delivery && (
                        <dd className="text-stone">{t.callBefore}</dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>{t.payment}</dt>
                      <dd className="mt-1">
                        <span className={neutralTagClass}>{order.payment_method_display}</span>
                      </dd>
                      {order.paid_at && (
                        <dd className="mt-1 text-stone">
                          {fill(t.paidAt, { date: formatDateTime(order.paid_at, language) })}
                        </dd>
                      )}
                    </div>
                    <div>
                      <dt className={detailLabelClass}>{t.summary}</dt>
                      <dd className="mt-1 text-stone">
                        {fill(t.items, { amount: formatPrice(subtotal, currency) })}
                      </dd>
                      <dd className="text-stone">
                        {deliveryFee === 0
                          ? t.deliveryFree
                          : fill(t.deliveryFee, { amount: formatPrice(deliveryFee, currency) })}
                      </dd>
                      {discount > 0 && (
                        <dd className="text-stone">
                          {fill(t.discount, { amount: formatPrice(discount, currency) })}
                        </dd>
                      )}
                      {order.loyalty_points_earned > 0 && (
                        <dd className="text-stone">
                          {fill(t.pointsEarned, { count: order.loyalty_points_earned })}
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
                          {t.viewOnMap} <span className="sr-only">{t.newTab}</span>
                        </a>
                      </>
                    )}
                  </p>
                  {order.gift_note && (
                    <p className="mt-2 break-words text-sm text-ink">
                      {fill(t.cardMessage, { note: order.gift_note })}
                    </p>
                  )}
                  {order.notes && (
                    <p className="mt-1 break-words text-sm text-stone">{order.notes}</p>
                  )}

                  {canPayTest && <p className="mt-4 text-sm text-stone">{t.testPayments}</p>}

                  <div className="mt-4 flex flex-wrap gap-2">
                    {canPayTest && (
                      <button
                        type="button"
                        disabled={testPayingId === order.id}
                        onClick={() => void onPayTestOrder(order.id)}
                        className={primaryButtonClass}
                      >
                        {testPayingId === order.id ? t.paying : t.payTest}
                      </button>
                    )}
                    {provider && (
                      <button
                        type="button"
                        disabled={paymentActionId === order.id}
                        onClick={() => void onContinuePayment(order)}
                        className={primaryButtonClass}
                      >
                        {paymentActionId === order.id ? t.openingPayment : t.continuePayment}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={repeatingId === order.id}
                      onClick={() => void onRepeatOrder(order.id)}
                      className={secondaryButtonClass}
                    >
                      {repeatingId === order.id ? t.adding : t.orderAgain}
                    </button>
                    {canCancel && (
                      <button
                        type="button"
                        disabled={paymentActionId === order.id}
                        onClick={() => void onCancelOrder(order.id)}
                        className={secondaryButtonClass}
                      >
                        {t.cancel}{" "}
                        <span className="sr-only">{fill(t.cancelNumber, { id: order.id })}</span>
                      </button>
                    )}
                  </div>
                  <FormError
                    message={actionError?.orderId === order.id ? actionError.message : ""}
                    className="mt-3"
                  />
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
