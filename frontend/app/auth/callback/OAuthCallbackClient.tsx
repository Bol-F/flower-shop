"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  OAUTH_DIFFERENT_BROWSER_MESSAGE,
  OfflineError,
  completeOAuth,
  completeOAuthLink,
  hasPendingOAuthSignIn,
  type AuthUser,
  type OAuthProvider,
} from "@/lib/api";
import { useStore } from "@/lib/store";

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

const fallbackErrorMessage = "The connection was not completed.";

// Copy is owned by the frontend: anything else in the URL is attacker-controllable.
const callbackErrorMessages: Record<string, string> = {
  account_exists: "Sign in with your existing account, then connect this provider in Profile.",
  account_inactive: "This account is not available.",
  already_used: "This sign-in request has already been used. Start sign-in again.",
  cancelled: "Sign-in was cancelled.",
  email_required: "A usable email address is required to create an account.",
  expired: "This request has expired. Please try again.",
  identity_in_use: "This provider account is already connected to another account.",
  invalid_profile: "The provider returned an incomplete profile. Try another sign-in method.",
  invalid_request: "The sign-in request was incomplete. Start sign-in again.",
  invalid_state: "The sign-in request could not be verified. Start sign-in again.",
  invalid_token: "The provider's identity could not be verified. Please try again.",
  legacy_identity_requires_link:
    "Sign in with your existing account, then reconnect this provider in Profile.",
  missing_code: "The provider did not return a sign-in code. Please try again.",
  oauth_failed: "Sign-in could not be completed. Please try again.",
  provider_already_linked: "This provider is already connected to your account.",
  provider_configuration: "This sign-in provider is not available right now.",
  provider_error: "The sign-in provider could not be reached. Please try again.",
  provider_rejected: "The sign-in provider rejected the request. Please try again.",
  provider_unavailable: "This sign-in provider is not available right now.",
  rate_limited: "Too many sign-in attempts. Wait a minute, then start sign-in again.",
  session_expired: "Please sign in again before connecting an account.",
  unsupported_provider: "This sign-in provider is not supported.",
  verified_email_required: "Sign in with email first, then connect this provider in Profile.",
};

function callbackErrorMessage(code: string) {
  return Object.prototype.hasOwnProperty.call(callbackErrorMessages, code)
    ? callbackErrorMessages[code]
    : fallbackErrorMessage;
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

interface CallbackFailure {
  message: string;
  isLink: boolean;
  canRetry: boolean;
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
  const { setUser, setName, showToast } = useStore();
  const initialized = useRef(false);
  const credential = useRef<CallbackCredential | null>(null);
  const invalidResponse = useRef<CallbackFailure | null>(null);
  const exchange = useRef<{ attempt: number; promise: Promise<AuthUser> } | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [failure, setFailure] = useState<CallbackFailure | null>(
    error
      ? {
          message: callbackErrorMessage(error),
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
          message: "The connection response did not include one usable code.",
          isLink: Boolean(accountLinkCode) || flow === "link",
          canRetry: false,
        };
      } else if (loginCode && !hasPendingOAuthSignIn(clientChallenge)) {
        // Only a sign-in this tab started may replace its session (login CSRF).
        invalidResponse.current = {
          message: OAUTH_DIFFERENT_BROWSER_MESSAGE,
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
    if (!pending || error) return;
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
        if (pending.isLink) {
          const label = isOAuthProvider(pending.provider)
            ? providerLabels[pending.provider]
            : "Account";
          showToast(`${label} is now connected.`, { tone: "success" });
        } else {
          showToast(`Welcome, ${user.username}`, { tone: "success" });
        }
        router.replace(destination);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setFailure({
          message:
            reason instanceof Error ? reason.message : "This connection is invalid or expired.",
          isLink: pending.isLink,
          canRetry: retryableFailure(reason),
        });
      });
    return () => {
      active = false;
    };
  }, [error, flow, retryAttempt, router, setName, setUser, showToast]);

  if (failure) {
    return (
      <section className="mx-auto max-w-lg rounded-[2rem] border border-line bg-card p-7 text-center shadow-lift">
        <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-berrysoft text-2xl">
          ×
        </div>
        <h1 className="mt-4 font-display text-3xl font-extrabold text-ink">
          {failure.isLink ? "Connection paused" : "Sign-in paused"}
        </h1>
        <p role="alert" className="mt-3 text-sm font-semibold leading-6 text-stone">
          {failure.message}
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
            Try again
          </button>
        )}
        <Link
          href={failure.isLink ? "/profile" : "/profile?mode=login"}
          className="mt-6 inline-flex rounded-full border border-line bg-card px-6 py-3 text-sm font-extrabold text-ink"
        >
          {failure.isLink ? "Return to profile" : "Return to sign in"}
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
      <h1 className="mt-5 font-display text-3xl font-extrabold text-ink">
        Finishing secure connection
      </h1>
      <p className="mt-2 text-sm font-semibold text-stone">
        Securely exchanging your one-time code…
      </p>
    </section>
  );
}
