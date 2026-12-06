"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, fetchPayment, type ApiPaymentAttempt } from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";

type PaymentReturnCopy = (typeof copy)["EN"]["paymentReturn"];

/** Why the status could not be shown; worded when rendered, so it follows a language switch. */
type Failure = "stillWaiting" | "signInToSee" | "checkFailed";

export function paymentStateCopy(
  payment: ApiPaymentAttempt | null,
  text: PaymentReturnCopy = copy.EN.paymentReturn,
) {
  if (!payment) return { title: text.confirming, tone: "pending" as const };
  if (payment.status === "paid") return { title: text.paid, tone: "success" as const };
  if (["failed", "cancelled", "refunded"].includes(payment.status)) {
    return {
      title: payment.status === "refunded" ? text.refunded : text.notCompleted,
      tone: "error" as const,
    };
  }
  return { title: text.processing, tone: "pending" as const };
}

/** The attempt's status in the interface language; an unknown status is shown as sent. */
function statusLabel(status: string, text: PaymentReturnCopy) {
  const labels: Record<string, string> = text.statuses;
  return Object.prototype.hasOwnProperty.call(labels, status) ? labels[status] : status;
}

export default function PaymentReturnClient({
  orderId,
  paymentId,
}: {
  orderId: number;
  paymentId: string;
}) {
  const { language } = useStore();
  const t = copy[language].paymentReturn;
  const [payment, setPayment] = useState<ApiPaymentAttempt | null>(null);
  const [failure, setFailure] = useState<{ reason: Failure; requiresLogin: boolean } | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [checking, setChecking] = useState(true);
  const validLink = Number.isSafeInteger(orderId) && orderId > 0 && Boolean(paymentId);

  useEffect(() => {
    if (!validLink) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const poll = async () => {
      try {
        const latest = await fetchPayment(orderId, paymentId);
        if (!active) return;
        setPayment(latest);
        setChecking(false);
        if (["paid", "failed", "cancelled", "refunded"].includes(latest.status)) return;
        attempts += 1;
        if (attempts < 30) timer = setTimeout(() => void poll(), 2000);
        else setFailure({ reason: "stillWaiting", requiresLogin: false });
      } catch (reason) {
        if (!active) return;
        setChecking(false);
        const requiresLogin = reason instanceof ApiError && reason.status === 401;
        setFailure({ reason: requiresLogin ? "signInToSee" : "checkFailed", requiresLogin });
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [orderId, paymentId, validLink, checkAttempt]);

  const state = paymentStateCopy(payment, t);
  const displayFailure = failure ? t[failure.reason] : !validLink ? t.incomplete : "";
  return (
    <section
      className="mx-auto max-w-xl rounded-[2rem] border border-line bg-card p-7 text-center shadow-lift sm:p-10"
      aria-live="polite"
    >
      <div
        className={`mx-auto grid size-16 place-items-center rounded-full text-2xl ${state.tone === "success" ? "bg-mint text-leaf" : state.tone === "error" ? "bg-berrysoft text-berry" : "bg-blush text-blossomdeep"}`}
      >
        {state.tone === "success" ? "✓" : state.tone === "error" ? "×" : "…"}
      </div>
      <p className="mt-5 text-xs font-extrabold uppercase tracking-[0.2em] text-blossomdeep">
        {fill(t.order, { id: orderId || "—" })}
      </p>
      <h1 className="mt-2 font-display text-3xl font-extrabold text-ink">
        {validLink ? state.title : t.linkUnavailable}
      </h1>
      <p className="mt-3 text-sm font-semibold leading-6 text-stone">
        {state.tone === "success"
          ? t.successText
          : state.tone === "error"
            ? t.errorText
            : t.pendingText}
      </p>
      {displayFailure && (
        <p role="alert" className="mt-4 rounded-2xl bg-paper p-4 text-sm font-semibold text-stone">
          {displayFailure}
        </p>
      )}
      {payment && (
        <div className="mt-6 grid grid-cols-2 gap-3 rounded-2xl bg-paper p-4 text-left text-sm">
          <span className="font-semibold text-stone">{t.provider}</span>
          <span className="text-right font-extrabold capitalize text-ink">{payment.provider}</span>
          <span className="font-semibold text-stone">{t.amount}</span>
          <span className="text-right font-extrabold text-ink">
            {payment.amount} {payment.currency}
          </span>
          <span className="font-semibold text-stone">{t.status}</span>
          <span className="text-right font-extrabold text-ink">
            {statusLabel(payment.status, t)}
          </span>
        </div>
      )}
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        {validLink && failure && !failure.requiresLogin && (
          <button
            type="button"
            disabled={checking}
            onClick={() => {
              setFailure(null);
              setChecking(true);
              setCheckAttempt((attempt) => attempt + 1);
            }}
            className="rounded-full border border-line px-6 py-3 text-sm font-extrabold text-ink disabled:opacity-50"
          >
            {t.checkAgain}
          </button>
        )}
        <Link
          href={failure?.requiresLogin ? "/profile?mode=login" : "/profile"}
          className="rounded-full bg-blossomdeep px-6 py-3 text-sm font-extrabold text-white shadow-glow"
        >
          {failure?.requiresLogin ? t.signIn : t.viewOrders}
        </Link>
        <Link
          href="/"
          className="rounded-full border border-line px-6 py-3 text-sm font-extrabold text-stone"
        >
          {t.continueShopping}
        </Link>
      </div>
    </section>
  );
}
