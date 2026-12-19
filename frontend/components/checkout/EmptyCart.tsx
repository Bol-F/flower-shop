"use client";

import Link from "next/link";
import { CartIcon } from "../icons";
import type { CartCopy } from "./checkoutText";
import { CHECKOUT_ERROR_ID } from "./checkoutErrors";
import { errorBox, primaryButton, secondaryButton, textButton } from "./ui";

interface Props {
  text: CartCopy;
  loading: boolean;
  signedIn: boolean;
  syncError: string;
  /** Left over from a checkout attempt, e.g. the server cart was already ordered. */
  checkoutError: string;
  onRetrySync: () => void;
  onClose: () => void;
}

export default function EmptyCart({
  text,
  loading,
  signedIn,
  syncError,
  checkoutError,
  onRetrySync,
  onClose,
}: Props) {
  const message = checkoutError || syncError;
  return (
    <div className="my-auto py-10 text-center">
      <CartIcon className="mx-auto mb-5 size-9 text-pine" />
      <p className="font-display text-2xl text-pinedeep">
        {loading ? text.syncingTitle : text.emptyTitle}
      </p>
      <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-stone" aria-live="polite">
        {loading ? text.syncing : text.empty}
      </p>
      {message && (
        <p id={CHECKOUT_ERROR_ID} role="alert" className={`mt-4 text-left ${errorBox}`}>
          {message}
        </p>
      )}
      {checkoutError && signedIn && (
        <Link href="/profile" onClick={onClose} className={`mt-2 ${textButton}`}>
          {text.checkOrders}
        </Link>
      )}
      <div className="mt-6 flex flex-col items-center gap-2">
        {syncError && signedIn && (
          <button
            type="button"
            disabled={loading}
            onClick={onRetrySync}
            className={secondaryButton}
          >
            {text.retrySync}
          </button>
        )}
        {!loading && (
          <Link href="/#catalog" onClick={onClose} className={primaryButton}>
            {text.browse}
          </Link>
        )}
      </div>
    </div>
  );
}
