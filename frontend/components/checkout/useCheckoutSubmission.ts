"use client";

import { useCallback, useRef, useState } from "react";
import {
  apiErrorMessage,
  createOrder,
  initializePayment,
  payTestOrder,
  type ApiOrder,
  type ApiPaymentAttempt,
  type ApiPaymentOption,
} from "@/lib/api";
import type { ToastOptions } from "@/lib/store";
import { leaveFor } from "../account/navigation";
import { fill, type CheckoutCopy } from "./checkoutText";

export type CheckoutPayload = Omit<Parameters<typeof createOrder>[0], "checkout_id">;
type PaymentProvider = ApiPaymentOption["provider"];

export type SubmitResult = { ok: true } | { ok: false; error: unknown };

interface Options {
  text: CheckoutCopy;
  clearCart: (options?: { remote?: boolean }) => void;
  showToast: (message: string, options?: ToastOptions) => void;
}

/**
 * Order creation and the payment step that follows it. One checkout ID is
 * reused while the payload is unchanged, so a retry after a lost response
 * replays the same order instead of creating another.
 */
export function useCheckoutSubmission({ text, clearCart, showToast }: Options) {
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const attemptRef = useRef<{ signature: string; id: string } | null>(null);
  const [createdOrder, setCreatedOrder] = useState<ApiOrder | null>(null);
  const [createdPayment, setCreatedPayment] = useState<ApiPaymentAttempt | null>(null);
  const [orderProvider, setOrderProvider] = useState<PaymentProvider>("cash");
  const [paymentPreparing, setPaymentPreparing] = useState(false);
  const [testPaying, setTestPaying] = useState(false);
  const [paymentError, setPaymentError] = useState("");

  const isSubmitting = useCallback(() => submittingRef.current, []);

  const finishSubmitting = useCallback(() => {
    submittingRef.current = false;
    setSubmitting(false);
  }, []);

  async function preparePayment(order: ApiOrder, provider: PaymentProvider) {
    if (order.payment_status === "not_required" || order.payment_status === "paid") return;
    if (provider === "cash") return;
    setPaymentError("");
    if (
      order.latest_payment?.provider === provider &&
      ["created", "pending", "processing"].includes(order.latest_payment.status)
    ) {
      setCreatedPayment(order.latest_payment);
      return;
    }
    try {
      setPaymentPreparing(true);
      const payment = await initializePayment(
        order.id,
        provider,
        `checkout-${order.id}-${provider}`,
      );
      setCreatedPayment(payment);
    } catch (err) {
      setPaymentError(apiErrorMessage(err, text.errors.paymentFailed));
    } finally {
      setPaymentPreparing(false);
    }
  }

  async function submit(
    payload: CheckoutPayload,
    context: { userId: number; provider: PaymentProvider; onCreated: () => void },
  ): Promise<SubmitResult> {
    submittingRef.current = true;
    setSubmitting(true);
    let order: ApiOrder;
    try {
      const signature = JSON.stringify([context.userId, payload]);
      if (attemptRef.current?.signature !== signature) {
        attemptRef.current = { signature, id: crypto.randomUUID() };
      }
      order = await createOrder({ ...payload, checkout_id: attemptRef.current.id });
    } catch (error) {
      return { ok: false, error };
    } finally {
      finishSubmitting();
    }
    attemptRef.current = null;
    // Order creation already clears the server cart atomically. Only clear the
    // local snapshot so a delayed DELETE cannot erase newer items added from
    // another tab.
    clearCart({ remote: false });
    setCreatedOrder(order);
    setCreatedPayment(null);
    setPaymentError("");
    setOrderProvider(context.provider);
    context.onCreated();
    showToast(fill(text.orderCreated, { id: order.id }), { tone: "success" });
    if (order.payment_method !== "cash" && order.payment_status !== "not_required") {
      await preparePayment(order, context.provider);
    }
    return { ok: true };
  }

  async function payCreatedTestOrder() {
    if (!createdOrder) return;
    setPaymentError("");
    try {
      setTestPaying(true);
      const updated = await payTestOrder(createdOrder.id);
      setCreatedOrder(updated);
      setCreatedPayment(updated.latest_payment);
      showToast(fill(text.orderPaid, { id: updated.id }), { tone: "success" });
    } catch (err) {
      setPaymentError(apiErrorMessage(err, text.errors.testPayFailed));
    } finally {
      setTestPaying(false);
    }
  }

  /** Open the hosted page only after the server confirms the order can still be paid. */
  async function continuePayment() {
    if (!createdOrder || orderProvider === "cash") return;
    setPaymentError("");
    try {
      setPaymentPreparing(true);
      const payment = await initializePayment(
        createdOrder.id,
        orderProvider,
        `retry-${createdOrder.id}-${crypto.randomUUID()}`,
      );
      setCreatedPayment(payment);
      if (payment.checkout_url) leaveFor(payment.checkout_url);
    } catch (err) {
      setPaymentError(apiErrorMessage(err, text.errors.paymentFailed));
    } finally {
      setPaymentPreparing(false);
    }
  }

  async function retryPayment() {
    if (createdOrder) await preparePayment(createdOrder, orderProvider);
  }

  return {
    submitting,
    isSubmitting,
    submit,
    createdOrder,
    createdPayment,
    paymentPreparing,
    testPaying,
    paymentError,
    payCreatedTestOrder,
    continuePayment,
    retryPayment,
  };
}
