"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  OfflineError,
  apiErrorMessage,
  completeOAuth,
  completeOAuthLink,
  hasPendingOAuthSignIn,
  type AuthUser,
  type OAuthProvider,
} from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Language } from "@/lib/types";

const fallbackNextPath = "/profile";
const unsafePathCharacters = /[\u0000-\u001f\u007f\\]/u;
const unsafeEncodedPathCharacters = /%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/iu;
const providerLabels: Record<OAuthProvider, string> = {
  google: "Google",
  github: "GitHub",
  microsoft: "Microsoft",
};

function isOAuthProvider(value: string): value is OAuthProvider {
  return value === "google" || value === "github" || value === "microsoft";
}

type CallbackCopy = (typeof copy)[Language]["oauthCallback"];

// Copy is owned by the frontend: anything else in the URL is attacker-controllable.
function callbackErrorMessage(code: string, text: CallbackCopy) {
  const messages: Record<string, string> = text.errors;
  return Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : text.fallback;
}

function safeNextPath(value: string) {
  const encodedPath = value.split(/[?#]/u, 1)[0];
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    unsafePathCharacters.test(value) ||
    unsafeEncodedPathCharacters.test(encodedPath)
  ) {
    return fallbackNextPath;
  }

  try {
    const destination = new URL(value, window.location.origin);
    if (
      destination.origin !== window.location.origin ||
      destination.pathname.startsWith("//") ||
      destination.username ||
      destination.password
    ) {
      return fallbackNextPath;
    }
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return fallbackNextPath;
  }
}

/** Why the connection stopped; worded when shown, so it follows the interface language. */
type FailureReason =
  | { kind: "callback"; code: string }
  | { kind: "noCode" }
  | { kind: "differentBrowser" }
  | { kind: "exchange"; error: unknown };

interface CallbackFailure {
  reason: FailureReason;
  isLink: boolean;
  canRetry: boolean;
}

function failureMessage(reason: FailureReason, language: Language) {
  const text = copy[language].oauthCallback;
  switch (reason.kind) {
    case "callback":
      return callbackErrorMessage(reason.code, text);
    case "noCode":
      return text.noCode;
    case "differentBrowser":
      return copy[language].api.differentBrowser;
    case "exchange": {
      const { error } = reason;
      if (error instanceof OfflineError) return text.offline;
      if (error instanceof ApiError) {
        // The server words its own errors in the interface language (Accept-Language).
        return error.code === "oauth_verifier_missing"
          ? copy[language].api.differentBrowser
          : apiErrorMessage(error, text.fallback);
      }
      return apiErrorMessage(error, text.invalidOrExpired);
    }
  }
}

interface CallbackCredential {
  code: string;
  clientChallenge: string;
  isLink: boolean;
  next: string;
  provider: string;
}

function retryableFailure(reason: unknown) {
  return (
    reason instanceof OfflineError ||
    (reason instanceof ApiError && (reason.status === 429 || reason.status >= 500))
  );
}

export default function OAuthCallbackClient({ error, flow }: { error: string; flow: string }) {
  const router = useRouter();
  const { hydrated, language, setUser, setName, showToast } = useStore();
  const t = copy[language].oauthCallback;
  // The exchange settles after an await; its toast is worded in the language shown then.
  const text = useRef(t);
  useEffect(() => {
    text.current = t;
  }, [t]);
  const initialized = useRef(false);
  const credential = useRef<CallbackCredential | null>(null);
  const invalidResponse = useRef<CallbackFailure | null>(null);
  const exchange = useRef<{ attempt: number; promise: Promise<AuthUser> } | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [failure, setFailure] = useState<CallbackFailure | null>(
    error
      ? {
          reason: { kind: "callback", code: error },
          isLink: flow === "link",
          canRetry: false,
        }
      : null,
  );

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const loginCode = (fragment.get("code") || "").trim();
      const accountLinkCode = (fragment.get("link_code") || "").trim();
      const clientChallenge = (fragment.get("client_challenge") || "").trim();

      // Remove one-time credentials before any network request, navigation, or error rendering.
      window.history.replaceState(null, "", window.location.pathname);

      if (error) return;
      if ((!loginCode && !accountLinkCode) || (loginCode && accountLinkCode)) {
        invalidResponse.current = {
          reason: { kind: "noCode" },
          isLink: Boolean(accountLinkCode) || flow === "link",
          canRetry: false,
        };
      } else if (loginCode && !hasPendingOAuthSignIn(clientChallenge)) {
        // Only a sign-in this tab started may replace its session (login CSRF).
        invalidResponse.current = {
          reason: { kind: "differentBrowser" },
          isLink: false,
          canRetry: false,
        };
      } else {
        credential.current = {
          code: accountLinkCode || loginCode,
          clientChallenge,
          isLink: Boolean(accountLinkCode),
          next: fragment.get("next") || fallbackNextPath,
          provider: fragment.get("provider") || "",
        };
      }
    }

    if (invalidResponse.current) {
      const timer = window.setTimeout(() => setFailure(invalidResponse.current), 0);
      return () => window.clearTimeout(timer);
    }
    const pending = credential.current;
    // The store applies the saved request language in its hydration layout effect.
    if (!pending || error || !hydrated) return;
    let active = true;
    const destination = safeNextPath(pending.next);
    // Reuse the exchange during effect replays: the server code is single-use.
    if (exchange.current?.attempt !== retryAttempt) {
      exchange.current = {
        attempt: retryAttempt,
        promise: pending.isLink
          ? completeOAuthLink(pending.code)
          : completeOAuth(pending.code, pending.clientChallenge),
      };
    }
    void exchange.current.promise
      .then((user) => {
        if (!active) return;
        setUser(user);
        setName(user.username);
        const words = text.current;
        if (pending.isLink) {
          const label = isOAuthProvider(pending.provider)
            ? providerLabels[pending.provider]
            : words.accountFallback;
          showToast(fill(words.connected, { provider: label }), { tone: "success" });
        } else {
          showToast(fill(words.welcome, { name: user.username }), { tone: "success" });
        }
        router.replace(destination);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setFailure({
          reason: { kind: "exchange", error: reason },
          isLink: pending.isLink,
          canRetry: retryableFailure(reason),
        });
      });
    return () => {
      active = false;
    };
  }, [error, flow, hydrated, retryAttempt, router, setName, setUser, showToast]);

  if (failure) {
    return (
      <section className="mx-auto max-w-lg rounded-[2rem] border border-line bg-card p-7 text-center shadow-lift">
        <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-berrysoft text-2xl">
          ×
        </div>
        <h1 className="mt-4 font-display text-3xl font-extrabold text-ink">
          {failure.isLink ? t.linkPaused : t.signInPaused}
        </h1>
        <p role="alert" className="mt-3 text-sm font-semibold leading-6 text-stone">
          {failureMessage(failure.reason, language)}
        </p>
        {failure.canRetry && (
          <button
            type="button"
            onClick={() => {
              setFailure(null);
              setRetryAttempt((attempt) => attempt + 1);
            }}
            className="mt-6 inline-flex rounded-full bg-blossomdeep px-6 py-3 text-sm font-extrabold text-white shadow-glow"
          >
            {t.tryAgain}
          </button>
        )}
        <Link
          href={failure.isLink ? "/profile" : "/profile?mode=login"}
          className="mt-6 inline-flex rounded-full border border-line bg-card px-6 py-3 text-sm font-extrabold text-ink"
        >
          {failure.isLink ? t.returnToProfile : t.returnToSignIn}
        </Link>
      </section>
    );
  }

  return (
    <section
      className="mx-auto max-w-lg rounded-[2rem] border border-line bg-card p-7 text-center shadow-lift"
      aria-live="polite"
    >
      <div className="mx-auto size-12 animate-spin rounded-full border-4 border-blush border-t-blossomdeep" />
      <h1 className="mt-5 font-display text-3xl font-extrabold text-ink">{t.finishing}</h1>
      <p className="mt-2 text-sm font-semibold text-stone">{t.exchanging}</p>
    </section>
  );
}
