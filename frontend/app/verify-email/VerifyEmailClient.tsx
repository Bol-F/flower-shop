"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import {
  busyButtonClass,
  useVerificationResend,
} from "@/components/account/EmailVerificationNotice";
import {
  FormError,
  FormStatus,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/account/ui";
import { ApiError, refreshCurrentUser, verifyEmail } from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";

type Outcome = "verifying" | "verified" | "expired" | "invalid" | "failed";

function outcomeFor(error: unknown): Outcome {
  if (error instanceof ApiError) {
    if (error.code === "expired_token") return "expired";
    // Throttling and server errors say nothing about the link: it can be tried again.
    if (error.status === 429 || error.status >= 500) return "failed";
    return "invalid";
  }
  return "failed";
}

export default function VerifyEmailClient() {
  const { language, user } = useStore();
  const t = copy[language].account;
  const ids = useId();
  const initialized = useRef(false);
  // Kept in memory only, for a retry after a connection failure.
  const token = useRef("");
  const verification = useRef<{ attempt: number; promise: Promise<void> } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome>("verifying");
  const resend = useVerificationResend();

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      token.current = (fragment.get("token") || "").trim();
      // Remove the token from the address bar and history before any request.
      window.history.replaceState(null, "", window.location.pathname);
    }

    if (!token.current) {
      const timer = window.setTimeout(() => setOutcome("invalid"), 0);
      return () => window.clearTimeout(timer);
    }
    let active = true;
    // Reuse the request when StrictMode replays this effect.
    if (verification.current?.attempt !== attempt) {
      verification.current = { attempt, promise: verifyEmail(token.current) };
    }
    verification.current.promise.then(
      () => {
        if (!active) return;
        setOutcome("verified");
        // If the address is this account's, the stored user learns it is confirmed.
        void refreshCurrentUser();
      },
      (error: unknown) => {
        if (active) setOutcome(outcomeFor(error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  // Pasting a newer link into this tab changes only the fragment, so the page
  // does not load again: take the new token from the hashchange instead.
  useEffect(() => {
    const onHashChange = () => {
      const next = (new URLSearchParams(window.location.hash.slice(1)).get("token") || "").trim();
      if (!next) return;
      window.history.replaceState(null, "", window.location.pathname);
      token.current = next;
      setOutcome("verifying");
      setAttempt((value) => value + 1);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const view = {
    verifying: { title: t.verifyingTitle, text: t.verifyingText },
    verified: { title: t.verifiedTitle, text: t.verifiedText },
    expired: { title: t.expiredTitle, text: t.expiredText },
    invalid: { title: t.invalidTitle, text: t.invalidText },
    failed: { title: t.verifyFailedTitle, text: t.verifyFailedText },
  }[outcome];
  const settled = outcome !== "verifying";
  // A signed-in account that still needs confirming can ask for a new link here.
  const canResend =
    (outcome === "expired" || outcome === "invalid") && user?.email_verified === false;
  const leadsWithLink = outcome === "verified" || (!canResend && outcome !== "failed");
  const accountLinkClass = leadsWithLink ? primaryButtonClass : secondaryButtonClass;
  const sending = resend.state.status === "sending";

  return (
    <section
      aria-labelledby={`${ids}-title`}
      aria-busy={!settled || undefined}
      className="mx-auto w-full max-w-[30rem] rounded-md border border-line bg-card px-5 py-7 sm:px-9 sm:py-9"
    >
      <h1 id={`${ids}-title`} className="font-display text-3xl leading-tight text-pinedeep">
        {view.title}
      </h1>
      <p role="status" className="mt-2 text-base text-stone">
        {view.text}
      </p>

      {settled && (
        <div className="mt-6 flex flex-wrap gap-3">
          {outcome === "failed" && (
            <button
              type="button"
              onClick={() => {
                setOutcome("verifying");
                setAttempt((current) => current + 1);
              }}
              className={primaryButtonClass}
            >
              {t.tryAgain}
            </button>
          )}
          {canResend && (
            <button
              type="button"
              aria-disabled={sending || undefined}
              onClick={() => void resend.resend()}
              className={`${primaryButtonClass} ${busyButtonClass}`}
            >
              {sending ? t.emailSending : t.sendNewLink}
            </button>
          )}
          {user ? (
            <Link href="/profile" className={accountLinkClass}>
              {t.goToAccount}
            </Link>
          ) : (
            <Link href="/profile?mode=login" className={accountLinkClass}>
              {outcome === "verified" ? t.signIn : t.signInForNewLink}
            </Link>
          )}
          <Link href="/" className={secondaryButtonClass}>
            {t.continueShopping}
          </Link>
        </div>
      )}

      {canResend && user && (
        <>
          <FormStatus
            message={resend.state.status === "sent" ? fill(t.emailSent, { email: user.email }) : ""}
            className="mt-4 break-words"
          />
          <FormError message={resend.failure} className="mt-4" />
        </>
      )}
    </section>
  );
}
