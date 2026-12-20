"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { ApiOrder, ApiPaymentAttempt } from "@/lib/api";
import { CashIcon } from "../icons";
import { fill, providerName, type ConfirmationCopy } from "./checkoutText";
import { errorBox, primaryButton, secondaryButton } from "./ui";

interface Props {
  text: ConfirmationCopy;
  createdOrder: ApiOrder;
  createdPayment: ApiPaymentAttempt | null;
  testPaying: boolean;
  paymentPreparing: boolean;
  testPayError: string;
  onPayTestOrder: () => Promise<void>;
  onContinuePayment: () => Promise<void>;
  onRetryPayment: () => Promise<void>;
  onClose: () => void;
}

const panel = "mt-5 rounded-md border border-line bg-card p-4";

export default function OrderConfirmation({
  text,
  createdOrder,
  createdPayment,
  testPaying,
  paymentPreparing,
  testPayError,
  onPayTestOrder,
  onContinuePayment,
  onRetryPayment,
  onClose,
}: Props) {
  const createdOrderNeedsTestPayment =
    createdPayment?.provider === "test" &&
    (createdOrder.payment_method === "card" || createdOrder.payment_method === "online") &&
    createdPayment.status === "pending";
  const settled =
    createdOrder.payment_status === "paid" || createdOrder.payment_status === "not_required";
  const reference = createdPayment?.provider_reference || createdOrder.payment_reference;
  const headingRef = useRef<HTMLParagraphElement>(null);

  // The checkout form that had focus is gone; move focus to the result.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <div className="mt-4">
      <div role="status" className="rounded-md bg-mint/70 p-5">
        <p ref={headingRef} tabIndex={-1} className="font-display text-2xl text-pinedeep">
          {fill(text.order, { id: createdOrder.id })}
        </p>
        <p className="mt-1 text-sm text-stone">
          {createdOrder.payment_status !== "not_required" && (
            <>{createdOrder.payment_method_display} · </>
          )}
          <span className={settled ? "font-semibold text-leaf" : "font-semibold text-ink"}>
            {createdOrder.payment_status_display}
          </span>
        </p>
        {reference && (
          <p className="mt-2 break-all text-xs text-stone">
            {fill(text.paymentReference, { reference })}
          </p>
        )}
      </div>

      {createdOrder.payment_status === "not_required" ||
      (createdOrder.payment_status === "paid" &&
        createdPayment?.provider !== "test") ? null : createdOrder.payment_method === "cash" ? (
        <div className={`flex gap-3 ${panel}`}>
          <CashIcon className="mt-0.5 size-5 shrink-0 text-pine" />
          <div>
            <p className="text-sm font-semibold text-ink">{text.cashTitle}</p>
            <p className="mt-1 text-sm leading-relaxed text-stone">{text.cashText}</p>
          </div>
        </div>
      ) : createdPayment?.provider === "test" ? (
        <div className={panel}>
          <p className="text-sm font-semibold text-ink">{text.testTitle}</p>
          <p className="mt-1 text-sm text-stone">{text.testText}</p>
          {createdOrderNeedsTestPayment ? (
            <button
              type="button"
              disabled={testPaying}
              onClick={() => void onPayTestOrder()}
              className={`mt-3 w-full ${primaryButton}`}
            >
              {testPaying ? text.paying : text.payTest}
            </button>
          ) : createdOrder.payment_status === "paid" ? (
            <p className="mt-3 text-sm font-semibold text-leaf">{text.testComplete}</p>
          ) : (
            <p className={`mt-3 ${errorBox}`}>
              {fill(text.paymentStatus, { status: createdOrder.payment_status_display })}
            </p>
          )}
        </div>
      ) : createdPayment?.checkout_url ? (
        <div className={panel}>
          <p className="text-sm font-semibold text-ink">
            {fill(text.continueTitle, { provider: providerName(createdPayment.provider) })}
          </p>
          <p className="mt-1 text-sm text-stone">
            {fill(text.continueText, { provider: providerName(createdPayment.provider) })}
          </p>
          <button
            type="button"
            disabled={paymentPreparing}
            onClick={() => void onContinuePayment()}
            className={`mt-3 w-full ${primaryButton}`}
          >
            {paymentPreparing
              ? text.preparing
              : fill(text.continueButton, { provider: providerName(createdPayment.provider) })}
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={paymentPreparing}
          onClick={() => void onRetryPayment()}
          className={`mt-4 w-full ${secondaryButton}`}
        >
          {paymentPreparing ? text.preparing : text.retryPayment}
        </button>
      )}

      {testPayError && (
        <p role="alert" className={`mt-3 ${errorBox}`}>
          {testPayError}
        </p>
      )}

      <div className="mt-6 grid gap-2 sm:grid-cols-2">
        <Link href="/profile" onClick={onClose} className={secondaryButton}>
          {text.history}
        </Link>
        <button type="button" onClick={onClose} className={primaryButton}>
          {text.done}
        </button>
      </div>
    </div>
  );
}
