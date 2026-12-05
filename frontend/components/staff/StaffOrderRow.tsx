"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { apiErrorMessage, type ApiCourier, type ApiOrder, type ApiOrderStatus } from "@/lib/api";
import type { Currency } from "@/lib/types";
import {
  OrderStatusTimeline,
  deliveryMapUrl,
  formatDateTime,
  formatDeliveryDate,
  neutralTagClass,
  orderStatusTagClass,
  paymentStatusTagClass,
} from "../account/orderDisplay";
import {
  FormError,
  controlClass,
  describedBy,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "../account/ui";
import {
  fulfillmentBlock,
  needsStaffDecision,
  nextOrderStatuses,
  staffCancelKind,
  staffOrderStatuses,
} from "./orderFilters";

const detailLabelClass = "text-xs font-medium text-stone";

/** Disabled for pointer and keyboard, but still focusable, so focus is not lost while busy. */
const busyButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export interface StaffCancelOptions {
  reason: string;
  /** Only for orders already being prepared or delivered. */
  restock?: boolean;
}

const statusLabel = (status: ApiOrderStatus) =>
  staffOrderStatuses.find((item) => item.id === status)?.label ?? status;

/** Why an order offers no (or fewer) fulfilment steps, in plain words. */
function statusNote(order: ApiOrder): string {
  if (order.status === "delivered") return "Delivered orders are final.";
  if (order.status === "cancelled") return "Cancelled orders are final.";
  const block = fulfillmentBlock(order);
  if (needsStaffDecision(order)) {
    const what = block === "refunded" ? "was refunded" : "failed";
    // Before fulfilment the items always return to stock; once started, staff choose.
    const choice =
      staffCancelKind(order) === "during" ? " and choose what happens to the flowers" : "";
    return `The payment ${what}, so this order can't move forward. Cancel it${choice}.`;
  }
  if (block === "unpaid") return "Preparing and delivery unlock once the payment is confirmed.";
  if (block) {
    return `The payment ${block === "refunded" ? "was refunded" : "failed"}, so this order can't be prepared.`;
  }
  return "";
}

export default function StaffOrderRow({
  order,
  couriers,
  currency,
  formatPrice,
  onStatusChange,
  onCourierChange,
  onCancel,
  onRemovedWithFocus,
}: {
  order: ApiOrder;
  /** null when this account cannot list couriers. */
  couriers: ApiCourier[] | null;
  currency: Currency;
  formatPrice: (amount: number, currency: Currency) => string;
  onStatusChange: (orderId: number, status: ApiOrderStatus) => Promise<ApiOrder>;
  onCourierChange: (orderId: number, courierId: number | null) => Promise<ApiOrder>;
  onCancel: (orderId: number, options: StaffCancelOptions) => Promise<ApiOrder>;
  /** Called as the row leaves the page while focus is inside it, so the list can move focus on. */
  onRemovedWithFocus?: (orderId: number) => void;
}) {
  const ids = useId();
  const articleRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState<"status" | "courier" | "cancel" | null>(null);
  const [error, setError] = useState("");
  // Delivered is final (and may award loyalty points); cancelling needs details.
  const [step, setStep] = useState<"deliver" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState<boolean | null>(null);
  const [cancelError, setCancelError] = useState<{
    message: string;
    field?: "reason" | "restock";
  } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const deliverRef = useRef<HTMLButtonElement>(null);
  const cancelTriggerRef = useRef<HTMLButtonElement>(null);
  const deliverConfirmRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  // Where focus goes after a step opens or closes (its trigger is replaced or removed).
  const focusTarget = useRef<"step" | "trigger" | null>(null);
  const lastStep = useRef<"deliver" | "cancel" | null>(null);

  const nextStatuses = nextOrderStatuses(order);
  const cancelKind = staffCancelKind(order);
  const note = statusNote(order);
  const flagged = needsStaffDecision(order);

  // Layout cleanups run before React removes the row, while focus is still inside it.
  useLayoutEffect(() => {
    const article = articleRef.current;
    const orderId = order.id;
    return () => {
      if (article?.contains(document.activeElement)) onRemovedWithFocus?.(orderId);
    };
  }, [order.id, onRemovedWithFocus]);

  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    // Only the render that opened or closed the step may take the request: an
    // earlier effect still being flushed (the row's mount, say) must leave it.
    if ((target === "step") !== (step !== null)) return;
    focusTarget.current = null;
    if (target === "step") {
      (step === "deliver" ? deliverConfirmRef : reasonRef).current?.focus();
    } else {
      // Back to what opened the step, or the order title if that is gone.
      const trigger = (lastStep.current === "deliver" ? deliverRef : cancelTriggerRef).current;
      (trigger ?? titleRef.current)?.focus();
    }
  }, [step]);

  function openStep(next: "deliver" | "cancel") {
    setError("");
    setCancelError(null);
    if (next === "cancel") {
      setReason("");
      setRestock(null);
    }
    lastStep.current = next;
    focusTarget.current = "step";
    setStep(next);
  }

  function closeStep() {
    if (busy) return;
    setCancelError(null);
    focusTarget.current = "trigger";
    setStep(null);
  }

  const subtotal = Number.parseFloat(order.subtotal_price) || 0;
  const deliveryFee = Number.parseFloat(order.delivery_fee) || 0;
  const total = Number.parseFloat(order.total_price) || 0;
  const mapUrl = deliveryMapUrl(order);

  async function changeStatus(status: ApiOrderStatus) {
    if (busy) return;
    setError("");
    setBusy("status");
    try {
      await onStatusChange(order.id, status);
      // The step just taken is no longer offered; the order title stays.
      focusTarget.current = null;
      setStep(null);
      titleRef.current?.focus();
    } catch (err) {
      setError(apiErrorMessage(err, `We couldn't update order #${order.id}. Try again.`));
    } finally {
      setBusy(null);
    }
  }

  async function submitCancel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !cancelKind) return;
    setCancelError(null);
    const trimmed = reason.trim();
    if (cancelKind === "during" && !trimmed) {
      setCancelError({ message: "Give a reason for cancelling this order.", field: "reason" });
      reasonRef.current?.focus();
      return;
    }
    if (cancelKind === "during" && restock === null) {
      setCancelError({
        message: "Choose whether the flowers go back to stock or are written off.",
        field: "restock",
      });
      return;
    }
    setBusy("cancel");
    try {
      await onCancel(
        order.id,
        cancelKind === "during"
          ? { reason: trimmed, restock: restock === true }
          : { reason: trimmed },
      );
      focusTarget.current = null;
      setStep(null);
      titleRef.current?.focus();
    } catch (err) {
      setCancelError({
        message: apiErrorMessage(err, `We couldn't cancel order #${order.id}. Try again.`),
      });
    } finally {
      setBusy(null);
    }
  }

  async function changeCourier(courierId: number | null) {
    setError("");
    setBusy("courier");
    try {
      await onCourierChange(order.id, courierId);
    } catch (err) {
      setError(apiErrorMessage(err, `We couldn't change the courier for order #${order.id}.`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="py-5">
      <article ref={articleRef} aria-labelledby={`${ids}-title`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3
              ref={titleRef}
              id={`${ids}-title`}
              tabIndex={-1}
              className="font-display text-xl text-ink focus:outline-none"
            >
              Order #{order.id}
            </h3>
            <p className="mt-0.5 text-sm text-stone">
              {formatDateTime(order.created_at)} · {order.user_username || "Customer"}
              {order.user_email ? ` (${order.user_email})` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <span className={orderStatusTagClass(order.status)}>{order.status_display}</span>
            <span className={neutralTagClass}>{order.payment_method_display}</span>
            <span className={paymentStatusTagClass(order.payment_status)}>
              {order.payment_status_display}
            </span>
            <span className="ml-1 text-base font-semibold text-ink">
              {formatPrice(total, currency)}
            </span>
          </div>
        </div>

        {flagged && (
          <p className="mt-3 rounded-sm border border-line bg-paper px-3 py-2 text-sm text-ink">
            <span className="font-semibold">Needs a decision.</span> {note}
          </p>
        )}

        <OrderStatusTimeline steps={order.status_timeline} />

        <dl className="mt-4 grid gap-4 text-sm md:grid-cols-3">
          <div>
            <dt className={detailLabelClass}>Recipient</dt>
            <dd className="mt-1 text-ink">{order.recipient_name || "Not provided"}</dd>
            <dd className="text-stone">{order.recipient_phone || order.phone}</dd>
            {order.call_recipient_before_delivery && (
              <dd className="text-ink">Call before delivery</dd>
            )}
          </div>
          <div>
            <dt className={detailLabelClass}>Delivery</dt>
            <dd className="mt-1 text-ink">{formatDeliveryDate(order.delivery_date)}</dd>
            <dd className="text-stone">
              {order.delivery_time_slot_display || order.delivery_time_slot}
            </dd>
            <dd className="text-stone">
              {[order.city_name || "No city", order.delivery_zone?.name || "No zone"].join(", ")}
            </dd>
            <dd className="text-stone">{order.vendor_name || "No florist assigned"}</dd>
            <dd className="text-stone">Courier: {order.assigned_courier_name || "not assigned"}</dd>
            {order.delivery_requires_confirmation && (
              <dd className="text-ink">Delivery area needs manual confirmation</dd>
            )}
          </div>
          <div>
            <dt className={detailLabelClass}>Payment</dt>
            <dd className="mt-1 text-stone">
              {order.payment_method_display}, {order.payment_status_display.toLowerCase()}
            </dd>
            <dd className="text-stone">Provider: {order.payment_provider || "manual"}</dd>
            {order.payment_reference && (
              <dd className="break-all text-stone">Reference: {order.payment_reference}</dd>
            )}
            {order.paid_at && <dd className="text-stone">Paid {formatDateTime(order.paid_at)}</dd>}
            <dd className="mt-1 text-stone">Items {formatPrice(subtotal, currency)}</dd>
            <dd className="text-stone">
              Delivery {deliveryFee === 0 ? "free" : formatPrice(deliveryFee, currency)}
            </dd>
          </div>
        </dl>

        <p className="mt-3 break-words text-sm text-stone">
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
          <p className="mt-2 break-words rounded-sm bg-paper px-3 py-2 text-sm text-ink">
            Card message: {order.gift_note}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2">
          {couriers ? (
            <div className="w-full sm:w-56">
              <label htmlFor={`${ids}-courier`} className="sr-only">
                Courier for order #{order.id}
              </label>
              <select
                id={`${ids}-courier`}
                value={order.assigned_courier_id ?? "none"}
                disabled={busy !== null}
                onChange={(event) => {
                  const next = event.target.value;
                  void changeCourier(next === "none" ? null : Number(next));
                }}
                className={`${controlClass} cursor-pointer`}
              >
                <option value="none">No courier</option>
                {order.assigned_courier_id != null &&
                  !couriers.some((courier) => courier.id === order.assigned_courier_id) && (
                    <option value={order.assigned_courier_id}>
                      {order.assigned_courier_name || `Courier ${order.assigned_courier_id}`}
                    </option>
                  )}
                {couriers.map((courier) => (
                  <option key={courier.id} value={courier.id}>
                    {courier.user_username || courier.user_email}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div
            role="group"
            aria-label={`Status for order #${order.id}`}
            aria-describedby={note && !flagged ? `${ids}-status-note` : undefined}
            className="flex flex-wrap items-center gap-2"
          >
            {/* The current stage, then only the stages the order may move on to. */}
            <button
              type="button"
              disabled
              aria-pressed="true"
              className={`${secondaryButtonClass} border-pine text-pine`}
            >
              {order.status_display || statusLabel(order.status)}
            </button>
            {nextStatuses.map((status) => (
              <button
                key={status}
                ref={status === "delivered" ? deliverRef : undefined}
                type="button"
                disabled={busy !== null || step !== null}
                onClick={() =>
                  status === "delivered" ? openStep("deliver") : void changeStatus(status)
                }
                className={secondaryButtonClass}
              >
                {statusLabel(status)}
              </button>
            ))}
            {cancelKind && step !== "cancel" && (
              <button
                ref={cancelTriggerRef}
                type="button"
                disabled={busy !== null || step !== null}
                onClick={() => openStep("cancel")}
                className={secondaryButtonClass}
              >
                Cancel order
              </button>
            )}
          </div>
        </div>
        {note && !flagged && (
          <p id={`${ids}-status-note`} className="mt-2 text-sm text-stone">
            {note}
          </p>
        )}

        {step === "deliver" && nextStatuses.includes("delivered") && (
          <div
            role="group"
            aria-labelledby={`${ids}-deliver-text`}
            className="mt-3 grid gap-3 rounded-sm border border-line bg-paper p-4"
          >
            <p id={`${ids}-deliver-text`} className="text-sm text-ink">
              Mark order #{order.id} as delivered? This can&apos;t be undone.
              {order.payment_status === "paid" && " The customer earns loyalty points for it."}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                ref={deliverConfirmRef}
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={() => void changeStatus("delivered")}
                className={`${primaryButtonClass} ${busyButtonClass}`}
              >
                {busy === "status" ? "Saving…" : "Mark as delivered"}
              </button>
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={closeStep}
                className={`${secondaryButtonClass} ${busyButtonClass}`}
              >
                Not yet
              </button>
            </div>
          </div>
        )}

        {step === "cancel" && cancelKind && (
          <form
            onSubmit={submitCancel}
            noValidate
            aria-labelledby={`${ids}-cancel-title`}
            className="mt-3 grid gap-3 rounded-sm border border-line bg-paper p-4"
          >
            <p id={`${ids}-cancel-title`} className="text-sm font-semibold text-ink">
              Cancel order #{order.id}
            </p>
            <div>
              <label htmlFor={`${ids}-cancel-reason`} className={labelClass}>
                Reason{" "}
                {cancelKind === "before" && (
                  <span className="font-normal text-stone">(optional)</span>
                )}
              </label>
              <textarea
                ref={reasonRef}
                id={`${ids}-cancel-reason`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                rows={2}
                required={cancelKind === "during"}
                aria-invalid={cancelError?.field === "reason" || undefined}
                aria-describedby={describedBy(
                  cancelError?.field === "reason" && `${ids}-cancel-error`,
                )}
                className={`${inputClass} resize-y`}
              />
            </div>
            {cancelKind === "during" ? (
              <fieldset
                aria-invalid={cancelError?.field === "restock" || undefined}
                aria-describedby={describedBy(
                  cancelError?.field === "restock" && `${ids}-cancel-error`,
                )}
              >
                <legend className={labelClass}>What happens to the flowers?</legend>
                <div className="mt-1.5 grid gap-1">
                  <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name={`${ids}-restock`}
                      checked={restock === true}
                      onChange={() => setRestock(true)}
                      className="size-4 accent-pine"
                    />
                    Return them to stock
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name={`${ids}-restock`}
                      checked={restock === false}
                      onChange={() => setRestock(false)}
                      className="size-4 accent-pine"
                    />
                    Write them off (already used or damaged)
                  </label>
                </div>
              </fieldset>
            ) : (
              <p className="text-sm text-stone">The items go back to stock.</p>
            )}
            <FormError id={`${ids}-cancel-error`} message={cancelError?.message ?? ""} />
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                aria-disabled={busy !== null || undefined}
                className={`${primaryButtonClass} ${busyButtonClass}`}
              >
                {busy === "cancel" ? "Cancelling…" : `Cancel order #${order.id}`}
              </button>
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={closeStep}
                className={`${secondaryButtonClass} ${busyButtonClass}`}
              >
                Keep order
              </button>
            </div>
          </form>
        )}
        {busy && (
          <p role="status" className="mt-2 text-sm text-stone">
            Updating order #{order.id}…
          </p>
        )}
        <FormError message={error} className="mt-3" />
      </article>
    </li>
  );
}
