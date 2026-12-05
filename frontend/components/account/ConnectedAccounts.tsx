"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  apiErrorMessage,
  fetchOAuthProviders,
  refreshCurrentUser,
  startOAuthLink,
  unlinkOAuthProvider,
  type AuthUser,
  type OAuthProvider,
} from "@/lib/api";
import { useStore } from "@/lib/store";
import { leaveFor } from "./navigation";
import { providerLabels } from "./SecurityPanel";
import {
  FormError,
  describedBy,
  headingClass,
  inputClass,
  labelClass,
  panelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./ui";

const providerOrder: OAuthProvider[] = ["google", "github", "microsoft"];

type Action = "connect" | "disconnect";

const alertActionClass =
  "inline-flex min-h-11 items-center font-semibold text-berrydeep underline underline-offset-4";

/** Disabled for pointer and keyboard, but still focusable, so focus is not lost while busy. */
const busyButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

interface ActionError {
  message: string;
  passwordInvalid?: boolean;
  signInAgain?: boolean;
}

export default function ConnectedAccounts({ user }: { user: AuthUser }) {
  const router = useRouter();
  const { signOut, showToast } = useStore();
  const ids = useId();
  const errorId = `${ids}-error`;
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRefs = useRef(new Map<OAuthProvider, HTMLButtonElement>());
  // The confirmation replaces its provider's button; focus returns there when it closes.
  const returnFocusTo = useRef<OAuthProvider | null>(null);
  const [available, setAvailable] = useState<Set<OAuthProvider> | null>(null);
  const [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [pending, setPending] = useState<{ provider: OAuthProvider; action: Action } | null>(null);
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [activeProvider, setActiveProvider] = useState<OAuthProvider | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const hasPassword = user.has_password !== false;

  useEffect(() => {
    let active = true;
    fetchOAuthProviders().then(
      (items) => {
        if (active) {
          setAvailable(new Set(items.filter((item) => item.enabled).map((item) => item.id)));
        }
      },
      () => {
        if (active) setDiscoveryFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [discoveryAttempt]);

  useEffect(() => {
    // Coming back from the provider through the back/forward cache restores this state.
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setWorking(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  useEffect(() => {
    if (pending) {
      (hasPassword ? passwordRef : confirmRef).current?.focus();
      return;
    }
    const provider = returnFocusTo.current;
    returnFocusTo.current = null;
    if (provider) triggerRefs.current.get(provider)?.focus();
  }, [pending, hasPassword]);

  const identities = new Map(
    (user.social_identities ?? []).map((identity) => [identity.provider, identity]),
  );
  // Providers the shop has not configured are hidden unless already connected.
  const visible = providerOrder.filter(
    (provider) => identities.has(provider) || available?.has(provider),
  );

  if (!discoveryFailed && visible.length === 0) return null;

  function close() {
    if (pending) returnFocusTo.current = pending.provider;
    setPending(null);
    setPassword("");
    setError(null);
  }

  function open(provider: OAuthProvider, action: Action) {
    setError(null);
    setPassword("");
    if (action === "connect" && !hasPassword) {
      // Accounts without a password rely on a recent sign-in instead.
      void run(provider, action);
      return;
    }
    setPending({ provider, action });
  }

  function errorFor(err: unknown, provider: OAuthProvider, action: Action): ActionError {
    const label = providerLabels[provider];
    if (err instanceof ApiError && err.code === "reauthentication_required") {
      return hasPassword
        ? {
            message: "That password isn't right. Enter your current password and try again.",
            passwordInvalid: true,
          }
        : {
            message: "For your security, sign in again before changing how you sign in.",
            signInAgain: true,
          };
    }
    if (err instanceof ApiError && err.code === "last_login_method") {
      return {
        message: `${label} is the only way you sign in. Connect another account before disconnecting it.`,
      };
    }
    if (err instanceof ApiError && err.status === 404 && action === "disconnect") {
      return { message: `${label} is no longer connected to your account.` };
    }
    return {
      message: apiErrorMessage(
        err,
        `We couldn't ${action} ${label}. Check your connection and try again.`,
      ),
    };
  }

  async function run(provider: OAuthProvider, action: Action) {
    setError(null);
    setWorking(true);
    setActiveProvider(provider);
    const secret = hasPassword ? password : undefined;
    try {
      if (action === "connect") {
        const authorizationUrl = await startOAuthLink(provider, secret);
        leaveFor(authorizationUrl);
        return;
      }
      await unlinkOAuthProvider(provider, secret);
      close();
      setWorking(false);
      showToast(`${providerLabels[provider]} disconnected`, { tone: "success" });
    } catch (err) {
      setWorking(false);
      const next = errorFor(err, provider, action);
      setError(next);
      if (next.passwordInvalid) {
        setPassword("");
        passwordRef.current?.focus();
      }
      if (err instanceof ApiError && err.status === 404) {
        returnFocusTo.current = provider;
        setPending(null);
        void refreshCurrentUser();
      }
    }
  }

  function onConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending && !working) void run(pending.provider, pending.action);
  }

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <h2 id={`${ids}-title`} className={headingClass}>
        Connected accounts
      </h2>
      <p className="mt-1 text-sm text-stone">
        Sign in with another account instead of typing your password.
      </p>

      {discoveryFailed && (
        <FormError
          message="We couldn't check which sign-in options are available."
          className="mt-4"
        >
          <button
            type="button"
            className={alertActionClass}
            onClick={() => {
              setDiscoveryFailed(false);
              setDiscoveryAttempt((attempt) => attempt + 1);
            }}
          >
            Try again
          </button>
        </FormError>
      )}

      {visible.length > 0 && (
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {visible.map((provider) => {
            const label = providerLabels[provider];
            const identity = identities.get(provider);
            const isPending = pending?.provider === provider;
            const busy = working && activeProvider === provider;
            return (
              <li key={provider} className="py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{label}</p>
                    <p className="truncate text-sm text-stone" title={identity?.email || undefined}>
                      {identity ? identity.email || "Connected" : "Not connected"}
                    </p>
                  </div>
                  {!isPending && (
                    <button
                      ref={(element) => {
                        if (element) triggerRefs.current.set(provider, element);
                        else triggerRefs.current.delete(provider);
                      }}
                      type="button"
                      disabled={working || (!identity && !available?.has(provider))}
                      onClick={() => open(provider, identity ? "disconnect" : "connect")}
                      className={secondaryButtonClass}
                    >
                      {busy && !identity ? (
                        `Opening ${label}…`
                      ) : (
                        <>
                          {identity ? "Disconnect" : "Connect"}{" "}
                          <span className="sr-only">{label}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {isPending && (
                  <form onSubmit={onConfirm} className="mt-3 grid gap-3 rounded-sm bg-paper p-4">
                    {hasPassword ? (
                      <div>
                        <label htmlFor={`${ids}-password`} className={labelClass}>
                          Current password
                        </label>
                        <input
                          ref={passwordRef}
                          id={`${ids}-password`}
                          type="password"
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          className={inputClass}
                          aria-invalid={error?.passwordInvalid || undefined}
                          aria-describedby={describedBy(
                            `${ids}-password-hint`,
                            error?.passwordInvalid && errorId,
                          )}
                        />
                        <p id={`${ids}-password-hint`} className="mt-1.5 text-sm text-stone">
                          {pending.action === "connect"
                            ? `Confirm it's you before connecting ${label}.`
                            : `Confirm it's you before disconnecting ${label}.`}
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm text-ink">
                        Disconnect {label}? You won&apos;t be able to sign in with it any more.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        ref={confirmRef}
                        type="submit"
                        aria-disabled={working || undefined}
                        className={`${primaryButtonClass} ${busyButtonClass}`}
                      >
                        {pending.action === "connect"
                          ? working
                            ? `Opening ${label}…`
                            : `Continue to ${label}`
                          : working
                            ? "Disconnecting…"
                            : `Disconnect ${label}`}
                      </button>
                      <button
                        type="button"
                        aria-disabled={working || undefined}
                        onClick={() => {
                          if (!working) close();
                        }}
                        className={`${secondaryButtonClass} ${busyButtonClass}`}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <FormError id={errorId} message={error?.message ?? ""} className="mt-4">
        {error?.signInAgain && (
          <button
            type="button"
            className={alertActionClass}
            onClick={() => {
              signOut();
              router.push("/profile?mode=login");
            }}
          >
            Sign in again
          </button>
        )}
      </FormError>
    </section>
  );
}
