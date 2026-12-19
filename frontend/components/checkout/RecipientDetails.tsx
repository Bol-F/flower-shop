"use client";

import { CHECKOUT_ERROR_ID, type CheckoutField } from "./checkoutErrors";
import type { CheckoutCopy } from "./checkoutText";
import { fieldHint, fieldLabel, inputClass, sectionTitle, textButton } from "./ui";

export interface RecipientDraft {
  sendAsGift: boolean;
  name: string;
  phone: string;
  giftNote: string;
  callBeforeDelivery: boolean;
  courierNote: string;
  showCourierNote: boolean;
}

interface Props {
  text: CheckoutCopy;
  value: RecipientDraft;
  onChange: (patch: Partial<RecipientDraft>) => void;
  invalid: (field: CheckoutField) => boolean;
}

const checkboxRow = "flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink";
const checkbox = "size-5 shrink-0 accent-pine";

/** Gift recipient and the courier note. */
export default function RecipientDetails({ text, value, onChange, invalid }: Props) {
  const errorFor = (field: CheckoutField) =>
    invalid(field) ? { "aria-invalid": true, "aria-describedby": CHECKOUT_ERROR_ID } : {};

  return (
    <section
      aria-labelledby="checkout-recipient-title"
      className="grid min-w-0 gap-3 border-t border-line pt-6"
    >
      <div>
        <h3 id="checkout-recipient-title" className={sectionTitle}>
          {text.recipient}
        </h3>
        <p className={fieldHint}>{text.recipientHint}</p>
      </div>

      <label className={checkboxRow}>
        <input
          type="checkbox"
          checked={value.sendAsGift}
          onChange={(event) => onChange({ sendAsGift: event.target.checked })}
          className={checkbox}
        />
        {text.sendAsGift}
      </label>

      {value.sendAsGift && (
        <div className="grid gap-3 border-l border-line pl-4">
          <div>
            <label htmlFor="checkout-recipient-name" className={`mb-1.5 ${fieldLabel}`}>
              {text.recipientName}
            </label>
            <input
              id="checkout-recipient-name"
              required
              autoComplete="off"
              value={value.name}
              onChange={(event) => onChange({ name: event.target.value })}
              className={inputClass}
              {...errorFor("recipientName")}
            />
          </div>
          <div>
            <label htmlFor="checkout-recipient-phone" className={`mb-1.5 ${fieldLabel}`}>
              {text.recipientPhone}
            </label>
            <input
              id="checkout-recipient-phone"
              type="tel"
              required
              autoComplete="off"
              value={value.phone}
              onChange={(event) => onChange({ phone: event.target.value })}
              placeholder="+998 90 123 45 67"
              className={inputClass}
              {...errorFor("recipientPhone")}
            />
          </div>
          <div>
            <label htmlFor="checkout-gift-note" className={`mb-1.5 ${fieldLabel}`}>
              {text.giftNote}
            </label>
            <textarea
              id="checkout-gift-note"
              rows={2}
              value={value.giftNote}
              onChange={(event) => onChange({ giftNote: event.target.value })}
              className={`resize-y ${inputClass}`}
            />
          </div>
          <label className={checkboxRow}>
            <input
              type="checkbox"
              checked={value.callBeforeDelivery}
              onChange={(event) => onChange({ callBeforeDelivery: event.target.checked })}
              className={checkbox}
            />
            {text.callRecipient}
          </label>
        </div>
      )}

      <div>
        <button
          type="button"
          aria-expanded={value.showCourierNote}
          aria-controls={value.showCourierNote ? "checkout-courier-note-field" : undefined}
          onClick={() => onChange({ showCourierNote: !value.showCourierNote })}
          className={textButton}
        >
          {value.showCourierNote ? text.hideCourierNote : text.addCourierNote}
        </button>
        {value.showCourierNote && (
          <div id="checkout-courier-note-field">
            <label htmlFor="checkout-courier-note" className={`mb-1.5 ${fieldLabel}`}>
              {text.courierNote}
            </label>
            <textarea
              id="checkout-courier-note"
              rows={2}
              value={value.courierNote}
              onChange={(event) => onChange({ courierNote: event.target.value })}
              placeholder={text.courierNotePlaceholder}
              className={`resize-y ${inputClass}`}
            />
          </div>
        )}
      </div>
    </section>
  );
}
