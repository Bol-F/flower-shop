"use client";

import type { ApiPaymentOption } from "@/lib/api";
import { CardIcon, CashIcon } from "../icons";
import { CHECKOUT_ERROR_ID } from "./checkoutErrors";
import { fill, paymentOptionText, providerName, type CheckoutCopy } from "./checkoutText";
import { fieldHint, noticeBox, sectionTitle } from "./ui";

interface Props {
  text: CheckoutCopy;
  options: ApiPaymentOption[];
  selectedId: ApiPaymentOption["id"];
  onSelect: (id: ApiPaymentOption["id"]) => void;
  loading: boolean;
  unavailable: boolean;
  invalid: boolean;
}

export default function PaymentMethodPicker({
  text,
  options,
  selectedId,
  onSelect,
  loading,
  unavailable,
  invalid,
}: Props) {
  const selected = options.find((option) => option.id === selectedId);
  const redirectProvider =
    selected?.provider === "payme" || selected?.provider === "click"
      ? providerName(selected.provider)
      : null;

  return (
    <fieldset aria-describedby={invalid ? CHECKOUT_ERROR_ID : undefined} className="min-w-0">
      <legend className={sectionTitle}>{text.payment}</legend>
      <div className="mt-3 grid gap-2">
        {options.map((option) => {
          const active = selectedId === option.id;
          const Icon = option.provider === "cash" ? CashIcon : CardIcon;
          const { label, detail } = paymentOptionText(option, text);
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              disabled={!option.enabled}
              onClick={() => onSelect(option.id)}
              className={`flex min-h-11 w-full items-start gap-3 rounded-sm border px-3 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                active
                  ? "border-pine bg-mint/60 ring-1 ring-pine"
                  : "border-line bg-card hover:border-pine"
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${
                  active ? "border-pine" : "border-stone"
                }`}
              >
                {active && <span className="size-2 rounded-full bg-pine" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Icon className="size-4 shrink-0 text-pine" />
                  {label}
                </span>
                {detail && (
                  <span className="mt-0.5 block text-xs leading-relaxed text-stone">{detail}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {loading && (
        <p role="status" className={fieldHint}>
          {text.paymentChecking}
        </p>
      )}
      {unavailable && <p className={`mt-2 ${noticeBox}`}>{text.paymentUnavailable}</p>}
      {redirectProvider && (
        <p className={fieldHint}>{fill(text.cardNote, { provider: redirectProvider })}</p>
      )}
    </fieldset>
  );
}
