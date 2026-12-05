"use client";

import { CHECKOUT_ERROR_ID } from "./checkoutErrors";
import { fill, type CheckoutCopy } from "./checkoutText";
import { fieldHint, inputClass, secondaryButton } from "./ui";

interface Props {
  text: CheckoutCopy;
  value: string;
  onChange: (code: string) => void;
  onApply: () => void;
  loading: boolean;
  appliedCode: string | null;
  invalid: boolean;
}

export default function PromoCodeField({
  text,
  value,
  onChange,
  onApply,
  loading,
  appliedCode,
  invalid,
}: Props) {
  return (
    <div>
      <label htmlFor="checkout-promo" className="sr-only">
        {text.promoLabel}
      </label>
      <div className="flex gap-2">
        <input
          id="checkout-promo"
          value={value}
          readOnly={loading}
          aria-busy={loading || undefined}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="go"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            // Enter applies the code instead of submitting the whole order.
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onApply();
          }}
          placeholder={text.promoPlaceholder}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? CHECKOUT_ERROR_ID : undefined}
          className={`flex-1 uppercase placeholder:normal-case ${inputClass}`}
        />
        <button
          type="button"
          disabled={loading}
          onClick={onApply}
          className={`shrink-0 ${secondaryButton}`}
        >
          {loading ? text.applying : text.apply}
        </button>
      </div>
      <p role="status" className={appliedCode ? fieldHint : "sr-only"}>
        {appliedCode ? fill(text.promoApplied, { code: appliedCode }) : ""}
      </p>
    </div>
  );
}
