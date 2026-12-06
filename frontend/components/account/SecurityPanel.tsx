"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  apiErrorMessage,
  beginOAuthSignIn,
  changePassword,
  logoutEverywhere,
  setAccountPassword,
  type AuthUser,
  type OAuthProvider,
} from "@/lib/api";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import { busyButtonClass } from "./EmailVerificationNotice";
import { leaveFor } from "./navigation";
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

export const providerLabels: Record<OAuthProvider, string> = {
  google: "Google",
  github: "GitHub",
  microsoft: "Microsoft",
};

type PasswordField = "old" | "new" | "confirm";

const serverPasswordFields: Record<string, PasswordField> = {
  old_password: "old",
  new_password: "new",
  new_password_confirm: "confirm",
};

function passwordFieldsFor(error: unknown): PasswordField[] {
  if (!(error instanceof ApiError)) return [];
  return Object.keys(error.details).flatMap((key) =>
    serverPasswordFields[key] ? [serverPasswordFields[key]] : [],
  );
}

function PasswordChangeForm() {
  const { language, showToast } = useStore();
  const t = copy[language].security;
  const accountText = copy[language].account;
  const ids = useId();
  const errorId = `${ids}-error`;
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; fields: PasswordField[] } | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (newPassword !== newPasswordConfirm) {
      setError({ message: t.mismatch, fields: ["new", "confirm"] });
      return;
    }

    try {
      setSaving(true);
      // The new token pair is stored by changePassword, so this tab stays signed in.
      await changePassword({
        old_password: oldPassword,
        new_password: newPassword,
        new_password_confirm: newPasswordConfirm,
      });
      setOldPassword("");
      setNewPassword("");
      setNewPasswordConfirm("");
      showToast(t.changed, { tone: "success" });
    } catch (err) {
      setError({
        message: apiErrorMessage(err, t.changeFailed),
        fields: passwordFieldsFor(err),
      });
    } finally {
      setSaving(false);
    }
  }

  const fieldProps = (field: PasswordField) => {
    const invalid = Boolean(error?.fields.includes(field));
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": describedBy(invalid && errorId),
    };
  };

  return (
    <form onSubmit={onSubmit} className="mt-5 grid gap-4" aria-label={t.changeTitle}>
      <div>
        <label htmlFor={`${ids}-old`} className={labelClass}>
          {t.currentPassword}
        </label>
        <input
          id={`${ids}-old`}
          type="password"
          required
          autoComplete="current-password"
          value={oldPassword}
          onChange={(event) => setOldPassword(event.target.value)}
          className={inputClass}
          {...fieldProps("old")}
        />
      </div>

      <div>
        <label htmlFor={`${ids}-new`} className={labelClass}>
          {accountText.newPassword}
        </label>
        <input
          id={`${ids}-new`}
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          className={inputClass}
          aria-invalid={error?.fields.includes("new") || undefined}
          aria-describedby={describedBy(
            `${ids}-new-hint`,
            error?.fields.includes("new") && errorId,
          )}
        />
        <p id={`${ids}-new-hint`} className="mt-1.5 text-sm text-stone">
          {accountText.passwordHint}
        </p>
      </div>

      <div>
        <label htmlFor={`${ids}-confirm`} className={labelClass}>
          {accountText.confirmNewPassword}
        </label>
        <input
          id={`${ids}-confirm`}
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={newPasswordConfirm}
          onChange={(event) => setNewPasswordConfirm(event.target.value)}
          className={inputClass}
          {...fieldProps("confirm")}
        />
      </div>

      <FormError id={errorId} message={error?.message ?? ""} />

      <div>
        <button type="submit" disabled={saving} className={primaryButtonClass}>
          {saving ? t.changing : t.changeTitle}
        </button>
      </div>
    </form>
  );
}

const alertActionClass =
  "inline-flex min-h-11 items-center font-semibold text-berrydeep underline underline-offset-4 aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

/** Validator messages the server gave for the new password (there can be several). */
function newPasswordMessages(error: unknown): string[] {
  if (!(error instanceof ApiError)) return [];
  const value = error.details.new_password;
  return (Array.isArray(value) ? value : [value]).filter(
    (message): message is string => typeof message === "string" && Boolean(message.trim()),
  );
}

/**
 * For accounts that sign in only through a provider. Setting a password needs a
 * recent sign-in; when that is too old, offer to sign in again with a provider.
 */
function SetPasswordForm({ user, onDone }: { user: AuthUser; onDone: () => void }) {
  const { language, showToast, signOut } = useStore();
  const t = copy[language].account;
  const router = useRouter();
  const ids = useId();
  const errorId = `${ids}-error`;
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [leavingFor, setLeavingFor] = useState<OAuthProvider | null>(null);
  const [error, setError] = useState<{
    message: string;
    fields: Array<"new" | "confirm">;
    signInAgain?: boolean;
  } | null>(null);
  const providers = [...new Set((user.social_identities ?? []).map((item) => item.provider))];

  useEffect(() => {
    // Coming back from the provider through the back/forward cache restores this state.
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setLeavingFor(null);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(null);
    if (newPassword !== confirm) {
      setError({ message: t.passwordsMismatch, fields: ["new", "confirm"] });
      return;
    }
    setSaving(true);
    try {
      // Stores the new pair (other sessions end); the panel then offers a password change.
      await setAccountPassword(newPassword);
      setNewPassword("");
      setConfirm("");
      showToast(t.passwordSet, { tone: "success" });
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "reauthentication_required") {
        setError({ message: t.reauthRequired, fields: [], signInAgain: true });
      } else if (err instanceof ApiError && err.code === "password_already_set") {
        // The stored user now says so too, which swaps this form for the change form.
        showToast(t.passwordAlreadySet, { tone: "info" });
        onDone();
      } else {
        const messages = newPasswordMessages(err);
        setError(
          messages.length
            ? { message: messages.join(" "), fields: ["new"] }
            : { message: apiErrorMessage(err, t.setPasswordFailed), fields: [] },
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function signInAgainWith(provider: OAuthProvider) {
    if (leavingFor) return;
    setLeavingFor(provider);
    try {
      leaveFor(await beginOAuthSignIn(provider, "/profile"));
    } catch (err) {
      setLeavingFor(null);
      setError({
        message: err instanceof Error && err.message ? err.message : t.setPasswordFailed,
        fields: [],
        signInAgain: true,
      });
    }
  }

  const fieldProps = (field: "new" | "confirm", hintId?: string) => {
    const invalid = Boolean(error?.fields.includes(field));
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": describedBy(hintId, invalid && errorId),
    };
  };

  return (
    <form onSubmit={onSubmit} className="mt-5 grid gap-4" aria-label={t.setPasswordButton}>
      <p className="text-sm text-stone">{t.setPasswordIntro}</p>
      <div>
        <label htmlFor={`${ids}-new`} className={labelClass}>
          {t.newPassword}
        </label>
        <input
          id={`${ids}-new`}
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          className={inputClass}
          {...fieldProps("new", `${ids}-hint`)}
        />
        <p id={`${ids}-hint`} className="mt-1.5 text-sm text-stone">
          {t.passwordHint}
        </p>
      </div>

      <div>
        <label htmlFor={`${ids}-confirm`} className={labelClass}>
          {t.confirmNewPassword}
        </label>
        <input
          id={`${ids}-confirm`}
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          className={inputClass}
          {...fieldProps("confirm")}
        />
      </div>

      <FormError id={errorId} message={error?.message ?? ""}>
        {error?.signInAgain && (
          <div className="flex flex-wrap gap-x-4">
            {providers.length ? (
              providers.map((provider) => {
                const label = providerLabels[provider] ?? provider;
                return (
                  <button
                    key={provider}
                    type="button"
                    aria-disabled={leavingFor !== null || undefined}
                    onClick={() => void signInAgainWith(provider)}
                    className={alertActionClass}
                  >
                    {leavingFor === provider
                      ? fill(t.openingProvider, { provider: label })
                      : fill(t.signInAgainWith, { provider: label })}
                  </button>
                );
              })
            ) : (
              <button
                type="button"
                className={alertActionClass}
                onClick={() => {
                  signOut();
                  router.push("/profile?mode=login");
                }}
              >
                {t.signInAgain}
              </button>
            )}
          </div>
        )}
      </FormError>

      <div>
        <button
          type="submit"
          aria-disabled={saving || undefined}
          className={`${primaryButtonClass} ${busyButtonClass}`}
        >
          {saving ? t.settingPassword : t.setPasswordButton}
        </button>
      </div>
    </form>
  );
}

function SignOutEverywhere({ hasPassword }: { hasPassword: boolean }) {
  const { language, setUser, showToast } = useStore();
  const t = copy[language].account;
  const words = copy[language].security;
  const ids = useId();
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  // Each step replaces the button that opened it, so focus moves with it.
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (confirming ? confirmRef : triggerRef).current?.focus();
  }, [confirming]);

  function setStep(next: boolean) {
    moveFocus.current = true;
    setConfirming(next);
  }

  async function signOutEverywhere() {
    if (working) return;
    setError("");
    try {
      setWorking(true);
      await logoutEverywhere();
      // Local auth is already cleared; make the store follow immediately.
      setUser(null);
      // The server rejects every earlier access and refresh token at once.
      showToast(t.signedOutEverywhere, { tone: "success" });
    } catch (err) {
      setWorking(false);
      setError(apiErrorMessage(err, words.signOutAllFailed));
    }
  }

  return (
    <div className="mt-6 border-t border-line pt-5">
      <h3 id={`${ids}-title`} className="text-base font-semibold text-ink">
        {words.elsewhereTitle}
      </h3>
      <p id={`${ids}-text`} className="mt-1 text-sm text-stone">
        {t.signOutEverywhereText}
        {hasPassword && ` ${t.signOutEverywherePasswordTip}`}
      </p>
      {confirming ? (
        <div
          role="group"
          aria-labelledby={`${ids}-title`}
          aria-describedby={`${ids}-text`}
          className="mt-3 flex flex-wrap gap-2"
        >
          <button
            ref={confirmRef}
            type="button"
            aria-disabled={working || undefined}
            onClick={() => void signOutEverywhere()}
            className={`${primaryButtonClass} ${busyButtonClass}`}
          >
            {working ? words.signingOut : words.confirmSignOutAll}
          </button>
          <button
            type="button"
            aria-disabled={working || undefined}
            onClick={() => {
              if (working) return;
              setError("");
              setStep(false);
            }}
            className={`${secondaryButtonClass} ${busyButtonClass}`}
          >
            {words.keepSignedIn}
          </button>
        </div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setStep(true)}
          className={`${secondaryButtonClass} mt-3`}
        >
          {words.signOutAll}
        </button>
      )}
      <FormError message={error} className="mt-3" />
    </div>
  );
}

export default function SecurityPanel({ user }: { user: AuthUser }) {
  const { language } = useStore();
  const t = copy[language].security;
  const ids = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hasPassword = user.has_password !== false;
  const signInProviders = (user.social_identities ?? []).map(
    (identity) => providerLabels[identity.provider] ?? identity.provider,
  );

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <h2 id={`${ids}-title`} ref={headingRef} tabIndex={-1} className={headingClass}>
        {t.title}
      </h2>
      {hasPassword ? (
        <>
          <p className="mt-1 text-sm text-stone">{t.changeIntro}</p>
          <PasswordChangeForm />
        </>
      ) : (
        <>
          <p className="mt-2 text-sm text-stone">
            {signInProviders.length
              ? fill(t.signsInWith, { providers: signInProviders.join(` ${t.or} `) })
              : t.noPassword}
          </p>
          {/* The form is replaced once a password exists: keep focus in this panel. */}
          <SetPasswordForm user={user} onDone={() => headingRef.current?.focus()} />
        </>
      )}
      <SignOutEverywhere hasPassword={hasPassword} />
    </section>
  );
}
