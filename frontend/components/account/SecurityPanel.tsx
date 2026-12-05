"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  apiErrorMessage,
  changePassword,
  logoutEverywhere,
  type AuthUser,
  type OAuthProvider,
} from "@/lib/api";
import { useStore } from "@/lib/store";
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
  const { showToast } = useStore();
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
      setError({
        message: "The new passwords don't match. Type the same password in both fields.",
        fields: ["new", "confirm"],
      });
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
      showToast("Password changed. Other devices are now signed out.", { tone: "success" });
    } catch (err) {
      setError({
        message: apiErrorMessage(
          err,
          "We couldn't change your password. Check your connection and try again.",
        ),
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
    <form onSubmit={onSubmit} className="mt-5 grid gap-4" aria-label="Change password">
      <div>
        <label htmlFor={`${ids}-old`} className={labelClass}>
          Current password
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
          New password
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
          At least 8 characters.
        </p>
      </div>

      <div>
        <label htmlFor={`${ids}-confirm`} className={labelClass}>
          Confirm new password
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
          {saving ? "Changing password…" : "Change password"}
        </button>
      </div>
    </form>
  );
}

/** Disabled for pointer and keyboard, but still focusable, so focus is not lost while busy. */
const busyButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

function SignOutEverywhere({ hasPassword }: { hasPassword: boolean }) {
  const { setUser, showToast } = useStore();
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
      // Other devices keep their current access (at most an hour) until it expires.
      showToast("You're signed out. Other devices are signed out within an hour.", {
        tone: "success",
      });
    } catch (err) {
      setWorking(false);
      setError(
        apiErrorMessage(
          err,
          "We couldn't sign you out everywhere. Check your connection and try again.",
        ),
      );
    }
  }

  return (
    <div className="mt-6 border-t border-line pt-5">
      <h3 id={`${ids}-title`} className="text-base font-semibold text-ink">
        Signed in somewhere else?
      </h3>
      <p id={`${ids}-text`} className="mt-1 text-sm text-stone">
        Sign out of every browser and device, including this one. Other devices are signed out
        within an hour, when their current sign-in expires.
        {hasPassword &&
          " If you think someone else is using your account, change your password instead: that signs other devices out straight away."}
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
            {working ? "Signing out…" : "Yes, sign out everywhere"}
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
            Keep me signed in
          </button>
        </div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setStep(true)}
          className={`${secondaryButtonClass} mt-3`}
        >
          Sign out of all devices
        </button>
      )}
      <FormError message={error} className="mt-3" />
    </div>
  );
}

export default function SecurityPanel({ user }: { user: AuthUser }) {
  const ids = useId();
  const hasPassword = user.has_password !== false;
  const signInProviders = (user.social_identities ?? []).map(
    (identity) => providerLabels[identity.provider] ?? identity.provider,
  );

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <h2 id={`${ids}-title`} className={headingClass}>
        Password and sign-in
      </h2>
      {hasPassword ? (
        <>
          <p className="mt-1 text-sm text-stone">
            Changing your password signs you out on your other devices.
          </p>
          <PasswordChangeForm />
        </>
      ) : (
        <p className="mt-2 text-sm text-stone">
          {signInProviders.length
            ? `You sign in with ${signInProviders.join(" or ")}. This account doesn't use a password.`
            : "This account doesn't use a password."}
        </p>
      )}
      <SignOutEverywhere hasPassword={hasPassword} />
    </section>
  );
}
