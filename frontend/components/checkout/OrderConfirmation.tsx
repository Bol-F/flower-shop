import Link from "next/link";
import type { ApiOrder, ApiPaymentAttempt } from "@/lib/api";
import { CashIcon } from "../icons";

interface Props {
  createdOrder: ApiOrder;
  createdPayment: ApiPaymentAttempt | null;
  testPaying: boolean;
  paymentPreparing: boolean;
  testPayError: string;
  onPayTestOrder: () => Promise<void>;
  onRetryPayment: () => Promise<void>;
  onClose: () => void;
}

export default function OrderConfirmation({
  createdOrder,
  createdPayment,
  testPaying,
  paymentPreparing,
  testPayError,
  onPayTestOrder,
  onRetryPayment,
  onClose,
}: Props) {
  const createdOrderNeedsTestPayment =
    createdPayment?.provider === "test" &&
    (createdOrder.payment_method === "card" || createdOrder.payment_method === "online") &&
    createdPayment.status === "pending";

  return (
    <div className="mt-4 rounded-2xl bg-paper p-4" role="status" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-display text-xl font-bold">Order #{createdOrder.id}</p>
          {createdOrder.payment_status !== "not_required" && (
            <p className="mt-1 text-sm font-semibold text-stone">
              {createdOrder.payment_method_display} · {createdOrder.payment_status_display}
            </p>
          )}
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-extrabold ${
            createdOrder.payment_status === "paid" || createdOrder.payment_status === "not_required"
              ? "bg-mint text-leaf"
              : "bg-[#fff3d8] text-[#9a6410]"
          }`}
        >
          {createdOrder.payment_status_display}
        </span>
      </div>

      {(createdPayment?.provider_reference || createdOrder.payment_reference) && (
        <p className="mt-3 rounded-xl bg-card px-3 py-2 text-xs font-bold text-stone">
          Payment ref {createdPayment?.provider_reference || createdOrder.payment_reference}
        </p>
      )}

      {createdOrder.payment_status === "not_required" ||
      (createdOrder.payment_status === "paid" &&
        createdPayment?.provider !== "test") ? null : createdOrder.payment_method === "cash" ? (
        <div className="mt-3 flex gap-3 rounded-2xl border border-[#bfe6cc] bg-mint p-3 text-leaf">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-card">
            <CashIcon className="size-5" />
          </span>
          <div>
            <p className="text-sm font-extrabold">Cash on delivery confirmed</p>
            <p className="mt-1 text-xs font-semibold leading-relaxed">
              Pay the courier when your flowers arrive. No card payment is required now.
            </p>
          </div>
        </div>
      ) : createdPayment?.provider === "test" ? (
        <div className="mt-3 rounded-2xl border border-line bg-card p-3">
          <p className="text-sm font-bold text-ink">
            This is a test payment. No real money will be charged.
          </p>
          <p className="mt-1 text-xs font-semibold text-stone">
            No card details are needed or saved.
          </p>
          {createdOrderNeedsTestPayment ? (
            <button
              type="button"
              disabled={testPaying}
              onClick={() => void onPayTestOrder()}
              className="mt-3 w-full rounded-full bg-ink py-2.5 text-sm font-extrabold text-white transition hover:bg-raspberry disabled:cursor-wait disabled:opacity-70"
            >
              {testPaying ? "Paying..." : "Pay test order"}
            </button>
          ) : createdOrder.payment_status === "paid" ? (
            <p className="mt-3 rounded-xl bg-mint px-3 py-2 text-sm font-bold text-leaf">
              Test payment complete.
            </p>
          ) : (
            <p className="mt-3 rounded-xl bg-berrysoft px-3 py-2 text-sm font-bold text-berry">
              Payment is {createdOrder.payment_status_display.toLowerCase()}.
            </p>
          )}
        </div>
      ) : createdPayment?.checkout_url ? (
        <div className="mt-3 rounded-2xl border border-line bg-card p-3">
          <p className="text-sm font-bold text-ink">
            Continue to <span className="capitalize">{createdPayment.provider}</span> to pay
            securely.
          </p>
          <p className="mt-1 text-xs font-semibold text-stone">
            Card details are entered on the provider page and never touch Bloom &amp; Petal.
          </p>
          <button
            type="button"
            onClick={() => window.location.assign(createdPayment.checkout_url)}
            className="mt-3 w-full rounded-full bg-blossomdeep py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
          >
            Continue to <span className="capitalize">{createdPayment.provider}</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={paymentPreparing}
          onClick={() => void onRetryPayment()}
          className="mt-3 w-full rounded-full border border-blossomdeep py-2.5 text-sm font-extrabold text-blossomdeep disabled:cursor-wait disabled:opacity-60"
        >
          {paymentPreparing ? "Preparing secure checkout…" : "Retry secure checkout"}
        </button>
      )}

      {testPayError && (
        <p className="mt-3 rounded-2xl bg-berrysoft px-3 py-2 text-xs font-bold text-berry">
          {testPayError}
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2">
        <Link
          href="/profile"
          onClick={onClose}
          className="rounded-full border border-line py-2.5 text-center text-sm font-bold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
        >
          Order history
        </Link>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-blossomdeep py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
        >
          Done
        </button>
      </div>
    </div>
  );
}
