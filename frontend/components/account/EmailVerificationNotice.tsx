"use client";

import { useCallback, useId, useRef, useState } from "react";
import { ApiError, requestEmailVerification, type AuthUser } from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import { FormError, FormStatus, secondaryButtonClass } from "./ui";
import { rateLimitMessage } from "./waitTime";

type ResendState = { status: "idle" | "sending" | "sent" } | { status: "failed"; error: unknown };

/** Disabled for pointer and keyboard, but still focusable, so focus is not lost while busy. */
export const busyButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

/**
 * Ask for a new verification link for the signed-in account. `failure` is the
 * reason it could not be sent, in the interface language, or "".
 */
export function useVerificationResend() {
  const { language, showToast } = useStore();
  const t = copy[language].account;
  const [state, setState] = useState<ResendState>({ status: "idle" });
  const busy = useRef(false);

  const resend = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ status: "sending" });
    try {
      await requestEmailVerification();
      setState({ status: "sent" });
    } catch (error) {
      if (error instanceof ApiError && error.code === "already_verified") {
        // The stored user is now marked verified, so the prompt to confirm goes away.
        setState({ status: "idle" });
        showToast(copy[language].account.emailAlreadyVerified, { tone: "success" });
      } else {
        setState({ status: "failed", error });
      }
    } finally {
      busy.current = false;
    }
  }, [language, showToast]);

  let failure = "";
  if (state.status === "failed") {
    failure =
      state.error instanceof ApiError && state.error.code === "email_unavailable"
        ? t.emailUnavailable
        : (rateLimitMessage(state.error, language, t.emailRateLimited, t.emailRateLimitedSoon) ??
          t.emailSendFailed);
  }
  return { state, resend, failure };
}

/** Shown while the account's email address is not confirmed. */
export default function EmailVerificationNotice({ user }: { user: AuthUser }) {
  const { language } = useStore();
  const t = copy[language].account;
  const ids = useId();
  const { state, resend, failure } = useVerificationResend();

  // Unknown (a user stored before the server reported it) is not "unconfirmed".
  if (user.email_verified !== false) return null;
  const sending = state.status === "sending";

  return (
    <section
      aria-labelledby={`${ids}-title`}
      className="mt-6 rounded-md border border-bronze/50 bg-card p-4 sm:p-5"
    >
      <h2 id={`${ids}-title`} className="text-base font-semibold text-ink">
        {t.emailNoticeTitle}
      </h2>
      <p className="mt-1 break-words text-sm text-stone">
        {fill(t.emailNoticeText, { email: user.email })}
      </p>
      <button
        type="button"
        aria-disabled={sending || undefined}
        onClick={() => void resend()}
        className={`${secondaryButtonClass} ${busyButtonClass} mt-3`}
      >
        {sending ? t.emailSending : t.emailResend}
      </button>
      <FormStatus
        message={state.status === "sent" ? fill(t.emailSent, { email: user.email }) : ""}
        className="mt-3 break-words"
      />
      <FormError message={failure} className="mt-3" />
    </section>
  );
}
