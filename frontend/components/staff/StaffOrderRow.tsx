"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ApiCourier, ApiOrder, ApiOrderStatus } from "@/lib/api";
import { DATE_LOCALES, fill } from "@/lib/i18n";
import type { Currency } from "@/lib/types";
import {
  OrderStatusTimeline,
  deliveryMapUrl,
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
} from "./orderFilters";
import {
  formatStaffDate,
  formatStaffDateTime,
  staffErrorMessage,
  staffMessageText,
  useStaffText,
  type StaffCopy,
  type StaffMessage,
} from "./staffCopy";

const detailLabelClass = "text-xs font-medium text-stone";

/** Disabled for pointer and keyboard, but still focusable, so focus is not lost while busy. */
const busyButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export interface StaffCancelOptions {
  reason: string;
  /** Only for orders already being prepared or delivered. */
  restock?: boolean;
}

/** Why an order offers no (or fewer) fulfilment steps, in plain words. */
function statusNote(order: ApiOrder, text: StaffCopy["row"]): string {
  if (order.status === "delivered") return text.deliveredFinal;
  if (order.status === "cancelled") return text.cancelledFinal;
  const block = fulfillmentBlock(order);
  if (needsStaffDecision(order)) {
    const stuck = block === "refunded" ? text.refundedStuck : text.failedStuck;
    // Before fulfilment the items always return to stock; once started, staff choose.
    const cancel = staffCancelKind(order) === "during" ? text.cancelItAndChoose : text.cancelIt;
    return `${stuck} ${cancel}`;
  }
  if (block === "unpaid") return text.unpaidBlocked;
  if (block) return block === "refunded" ? text.refundedBlocked : text.failedBlocked;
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
  const { language, t } = useStaffText();
  const text = t.row;
  const articleRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState<"status" | "courier" | "cancel" | null>(null);
  const [error, setError] = useState<StaffMessage | null>(null);
  // Delivered is final (and may award loyalty points); cancelling needs details.
  const [step, setStep] = useState<"deliver" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState<boolean | null>(null);
  const [cancelError, setCancelError] = useState<{
    message: StaffMessage;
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
  const note = statusNote(order, text);
  const flagged = needsStaffDecision(order);
  const orderNumber = { id: order.id };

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
    setError(null);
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
    setError(null);
    setBusy("status");
    try {
      await onStatusChange(order.id, status);
      // The step just taken is no longer offered; the order title stays.
      focusTarget.current = null;
      setStep(null);
      titleRef.current?.focus();
    } catch (err) {
      setError(staffErrorMessage(err, { key: "updateFailed", values: orderNumber }));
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
      setCancelError({ message: { key: "reasonRequired" }, field: "reason" });
      reasonRef.current?.focus();
      return;
    }
    if (cancelKind === "during" && restock === null) {
      setCancelError({ message: { key: "restockRequired" }, field: "restock" });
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
        message: staffErrorMessage(err, { key: "cancelFailed", values: orderNumber }),
      });
    } finally {
      setBusy(null);
    }
  }

  async function changeCourier(courierId: number | null) {
    setError(null);
    setBusy("courier");
    try {
      await onCourierChange(order.id, courierId);
    } catch (err) {
      setError(staffErrorMessage(err, { key: "courierFailed", values: orderNumber }));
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
              {fill(t.common.order, orderNumber)}
            </h3>
            <p className="mt-0.5 text-sm text-stone">
              {formatStaffDateTime(order.created_at, language)} ·{" "}
              {order.user_username || t.common.customer}
              {order.user_email ? ` (${order.user_email})` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
            <span className={orderStatusTagClass(order.status)}>{t.orderStatus[order.status]}</span>
            <span className={neutralTagClass}>{t.paymentMethod[order.payment_method]}</span>
            <span className={paymentStatusTagClass(order.payment_status)}>
              {t.paymentStatus[order.payment_status]}
            </span>
            <span className="ml-1 text-base font-semibold text-ink">
              {formatPrice(total, currency)}
            </span>
          </div>
        </div>

        {flagged && (
          <p className="mt-3 rounded-sm border border-line bg-paper px-3 py-2 text-sm text-ink">
            <span className="font-semibold">{text.needsDecision}</span> {note}
          </p>
        )}

        <OrderStatusTimeline steps={order.status_timeline} language={language} />

        <dl className="mt-4 grid grid-cols-1 gap-4 text-sm md:grid-cols-3">
          <div>
            <dt className={detailLabelClass}>{text.recipient}</dt>
            <dd className="mt-1 text-ink">{order.recipient_name || text.notProvided}</dd>
            <dd className="text-stone">{order.recipient_phone || order.phone}</dd>
            {order.call_recipient_before_delivery && <dd className="text-ink">{text.callFirst}</dd>}
          </div>
          <div>
            <dt className={detailLabelClass}>{text.delivery}</dt>
            <dd className="mt-1 text-ink">{formatStaffDate(order.delivery_date, language)}</dd>
            <dd className="text-stone">
              {order.delivery_time_slot_display || order.delivery_time_slot}
            </dd>
            <dd className="text-stone">
              {[
                order.city_name || t.common.noCity,
                order.delivery_zone?.name || t.common.noZone,
              ].join(", ")}
            </dd>
            <dd className="text-stone">{order.vendor_name || text.noFlorist}</dd>
            <dd className="text-stone">
              {order.assigned_courier_name
                ? fill(text.courierName, { name: order.assigned_courier_name })
                : text.courierNone}
            </dd>
            {order.delivery_requires_confirmation && (
              <dd className="text-ink">{text.manualConfirmation}</dd>
            )}
          </div>
          <div>
            <dt className={detailLabelClass}>{text.payment}</dt>
            <dd className="mt-1 text-stone">
              {t.paymentMethod[order.payment_method]},{" "}
              {t.paymentStatus[order.payment_status].toLocaleLowerCase(DATE_LOCALES[language])}
            </dd>
            <dd className="text-stone">
              {order.payment_provider
                ? fill(text.provider, { provider: order.payment_provider })
                : text.providerManual}
            </dd>
            {order.payment_reference && (
              <dd className="break-all text-stone">
                {fill(text.reference, { reference: order.payment_reference })}
              </dd>
            )}
            {order.paid_at && (
              <dd className="text-stone">
                {fill(text.paidAt, { date: formatStaffDateTime(order.paid_at, language) })}
              </dd>
            )}
            <dd className="mt-1 text-stone">
              {fill(text.items, { total: formatPrice(subtotal, currency) })}
            </dd>
            <dd className="text-stone">
              {deliveryFee === 0
                ? text.deliveryFree
                : fill(text.deliveryFee, { total: formatPrice(deliveryFee, currency) })}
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
                {text.viewOnMap} <span className="sr-only">{t.common.newTab}</span>
              </a>
            </>
          )}
        </p>
        {order.gift_note && (
          <p className="mt-2 break-words rounded-sm bg-paper px-3 py-2 text-sm text-ink">
            {fill(text.cardMessage, { note: order.gift_note })}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2">
          {couriers ? (
            <div className="w-full sm:w-56">
              <label htmlFor={`${ids}-courier`} className="sr-only">
                {fill(text.courierFor, orderNumber)}
              </label>
              <select
                id={`${ids}-courier`}
                value={order.assigned_courier_id ?? "none"}
                disabled={busy !== null}
                onChange={(event) => {
                  const next = event.target.value;
                  void changeCourier(next === "none" ? null : Number(next));
                }}
                className={`form-picker ${controlClass} cursor-pointer`}
              >
                <option value="none">{t.common.noCourier}</option>
                {order.assigned_courier_id != null &&
                  !couriers.some((courier) => courier.id === order.assigned_courier_id) && (
                    <option value={order.assigned_courier_id}>
                      {order.assigned_courier_name ||
                        fill(t.common.courierNumber, { id: order.assigned_courier_id })}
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
            aria-label={fill(text.statusFor, orderNumber)}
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
              {t.orderStatus[order.status]}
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
                {t.orderStatus[status]}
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
                {text.cancelOrder}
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
              {fill(text.deliverConfirm, orderNumber)}
              {order.payment_status === "paid" && ` ${text.deliverPoints}`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                ref={deliverConfirmRef}
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={() => void changeStatus("delivered")}
                className={`${primaryButtonClass} ${busyButtonClass}`}
              >
                {busy === "status" ? text.saving : text.markDelivered}
              </button>
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={closeStep}
                className={`${secondaryButtonClass} ${busyButtonClass}`}
              >
                {text.notYet}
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
              {fill(text.cancelTitle, orderNumber)}
            </p>
            <div>
              <label htmlFor={`${ids}-cancel-reason`} className={labelClass}>
                {text.reason}{" "}
                {cancelKind === "before" && (
                  <span className="font-normal text-stone">{text.optional}</span>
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
                <legend className={labelClass}>{text.flowersQuestion}</legend>
                <div className="mt-1.5 grid gap-1">
                  <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name={`${ids}-restock`}
                      checked={restock === true}
                      onChange={() => setRestock(true)}
                      className="size-5 shrink-0 accent-pine"
                    />
                    {text.restock}
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name={`${ids}-restock`}
                      checked={restock === false}
                      onChange={() => setRestock(false)}
                      className="size-5 shrink-0 accent-pine"
                    />
                    {text.writeOff}
                  </label>
                </div>
              </fieldset>
            ) : (
              <p className="text-sm text-stone">{text.itemsReturn}</p>
            )}
            <FormError
              id={`${ids}-cancel-error`}
              message={staffMessageText(cancelError?.message ?? null, language)}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                aria-disabled={busy !== null || undefined}
                className={`${primaryButtonClass} ${busyButtonClass}`}
              >
                {busy === "cancel" ? text.cancelling : fill(text.cancelSubmit, orderNumber)}
              </button>
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={closeStep}
                className={`${secondaryButtonClass} ${busyButtonClass}`}
              >
                {text.keepOrder}
              </button>
            </div>
          </form>
        )}
        {busy && (
          <p role="status" className="mt-2 text-sm text-stone">
            {fill(text.updating, orderNumber)}
          </p>
        )}
        <FormError message={staffMessageText(error, language)} className="mt-3" />
      </article>
    </li>
  );
}
