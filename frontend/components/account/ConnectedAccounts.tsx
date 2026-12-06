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
import { copy, fill } from "@/lib/i18n";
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
  const { language, signOut, showToast } = useStore();
  const t = copy[language].connected;
  const accountText = copy[language].account;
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
        ? { message: t.wrongPassword, passwordInvalid: true }
        : { message: t.reauth, signInAgain: true };
    }
    if (err instanceof ApiError && err.code === "last_login_method") {
      return { message: fill(t.lastMethod, { provider: label }) };
    }
    if (err instanceof ApiError && err.status === 404 && action === "disconnect") {
      return { message: fill(t.gone, { provider: label }) };
    }
    return {
      message: apiErrorMessage(
        err,
        fill(action === "connect" ? t.connectFailed : t.disconnectFailed, { provider: label }),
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
      showToast(fill(t.disconnected, { provider: providerLabels[provider] }), {
        tone: "success",
      });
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
        {t.title}
      </h2>
      <p className="mt-1 text-sm text-stone">{t.intro}</p>

      {discoveryFailed && (
        <FormError message={t.discoveryFailed} className="mt-4">
          <button
            type="button"
            className={alertActionClass}
            onClick={() => {
              setDiscoveryFailed(false);
              setDiscoveryAttempt((attempt) => attempt + 1);
            }}
          >
            {accountText.tryAgain}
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
                      {identity ? identity.email || t.connected : t.notConnected}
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
                        fill(accountText.openingProvider, { provider: label })
                      ) : (
                        <>
                          {identity ? t.disconnect : t.connect}{" "}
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
                          {copy[language].security.currentPassword}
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
                          {fill(
                            pending.action === "connect" ? t.confirmConnect : t.confirmDisconnect,
                            { provider: label },
                          )}
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm text-ink">
                        {fill(t.disconnectQuestion, { provider: label })}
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
                          ? fill(working ? accountText.openingProvider : t.continueTo, {
                              provider: label,
                            })
                          : working
                            ? t.disconnecting
                            : fill(t.disconnectProvider, { provider: label })}
                      </button>
                      <button
                        type="button"
                        aria-disabled={working || undefined}
                        onClick={() => {
                          if (!working) close();
                        }}
                        className={`${secondaryButtonClass} ${busyButtonClass}`}
                      >
                        {t.cancel}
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
            {accountText.signInAgain}
          </button>
        )}
      </FormError>
    </section>
  );
}
