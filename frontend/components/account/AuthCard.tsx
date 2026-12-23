"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  OfflineError,
  apiErrorMessage,
  login as apiLogin,
  register as apiRegister,
} from "@/lib/api";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import SocialLoginButtons from "../SocialLoginButtons";
import PasswordInput from "./PasswordInput";
import {
  FormError,
  describedBy,
  inputClass,
  labelClass,
  primaryButtonClass,
  textButtonClass,
} from "./ui";
import { rateLimitMessage } from "./waitTime";

export type AuthMode = "register" | "login";

type Field = "username" | "email" | "password" | "confirm" | "phone";

const serverFields: Record<string, Field> = {
  username: "username",
  email: "email",
  password: "password",
  password_confirm: "confirm",
  phone: "phone",
};

/** Fields an error is about, so they can be marked invalid and linked to it. */
function fieldsForError(error: unknown, isRegister: boolean): Field[] {
  if (!(error instanceof ApiError)) return [];
  const named = Object.keys(error.details).flatMap((key) =>
    serverFields[key] ? [serverFields[key]] : [],
  );
  if (named.length) return named;
  // A rejected sign-in does not say which of the two was wrong.
  if (!isRegister && (error.status === 400 || error.status === 401)) return ["email", "password"];
  return [];
}

export default function AuthCard({ initialMode }: { initialMode: AuthMode }) {
  const { language, currency, city, setUser, setName, showToast } = useStore();
  const t = copy[language].auth;
  const accountText = copy[language].account;
  const router = useRouter();
  const ids = useId();
  const errorId = `${ids}-error`;
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<{ message: string; fields: Field[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error?.fields.length) {
      formRef.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
    }
  }, [error]);

  const isRegister = mode === "register";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);

    if (isRegister && password !== passwordConfirm) {
      setError({ message: t.passwordsMismatch, fields: ["password", "confirm"] });
      return;
    }

    try {
      setSubmitting(true);
      const user = isRegister
        ? await apiRegister({
            username,
            email,
            password,
            password_confirm: passwordConfirm,
            phone: phone || undefined,
            city,
            language,
            currency,
          })
        : await apiLogin(email, password);

      setUser(user);
      setName(user.username);
      showToast(isRegister ? t.successRegister : t.successLogin, { tone: "success" });
      router.push("/");
    } catch (err) {
      // Too many failed sign-ins: say how long to wait, and blame neither field.
      const limited = isRegister
        ? null
        : rateLimitMessage(
            err,
            language,
            accountText.loginRateLimited,
            accountText.loginRateLimitedSoon,
          );
      setError(
        limited
          ? { message: limited, fields: [] }
          : {
              message: apiErrorMessage(err, err instanceof OfflineError ? t.offline : t.failed),
              fields: fieldsForError(err, isRegister),
            },
      );
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass = `${inputClass} scroll-mt-28 border-control`;
  const fieldError = (field: Field) => {
    const invalid = Boolean(error?.fields.includes(field));
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": describedBy(
        invalid && errorId,
        isRegister && field === "password" && `${ids}-hint`,
      ),
    };
  };

  return (
    <main className="min-h-[calc(100svh-65px)] bg-paper px-3 py-5 sm:px-6 sm:py-12 lg:min-h-[calc(100svh-79px)]">
      <section
        aria-labelledby={`${ids}-title`}
        className="mx-auto w-full max-w-[31rem] rounded-md border border-line bg-card px-4 py-6 [overflow-wrap:anywhere] sm:px-9 sm:py-9"
      >
        <h1
          id={`${ids}-title`}
          className="text-balance font-display text-[2.125rem] leading-tight tracking-tight text-pinedeep sm:text-4xl"
        >
          {isRegister ? t.createTitle : t.loginTitle}
        </h1>
        <p className="mt-2 text-pretty text-sm leading-relaxed text-stone sm:text-base">
          {isRegister ? t.createSubtitle : t.loginSubtitle}
        </p>

        <SocialLoginButtons />

        <form ref={formRef} onSubmit={onSubmit} className="mt-5 grid grid-cols-1 gap-4">
          {isRegister && (
            <div>
              <label htmlFor={`${ids}-username`} className={labelClass}>
                {t.username}
              </label>
              <input
                id={`${ids}-username`}
                required
                autoComplete="nickname"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder={t.usernamePlaceholder}
                className={fieldClass}
                {...fieldError("username")}
              />
            </div>
          )}

          <div>
            <label htmlFor={`${ids}-email`} className={labelClass}>
              {t.email}
            </label>
            <input
              id={`${ids}-email`}
              required
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              inputMode="email"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t.emailPlaceholder}
              className={fieldClass}
              {...fieldError("email")}
            />
          </div>

          <div>
            <label htmlFor={`${ids}-password`} className={labelClass}>
              {t.password}
            </label>
            <PasswordInput
              key={mode}
              id={`${ids}-password`}
              required
              minLength={8}
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={isRegister ? undefined : t.password}
              className={fieldClass}
              {...fieldError("password")}
            />
            {isRegister && (
              <p id={`${ids}-hint`} className="mt-1.5 text-sm text-stone">
                {accountText.passwordHint}
              </p>
            )}
          </div>

          {isRegister && (
            <>
              <div>
                <label htmlFor={`${ids}-confirm`} className={labelClass}>
                  {t.confirmPassword}
                </label>
                <PasswordInput
                  confirmation
                  id={`${ids}-confirm`}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={passwordConfirm}
                  onChange={(event) => setPasswordConfirm(event.target.value)}
                  placeholder={t.confirmPlaceholder}
                  className={fieldClass}
                  {...fieldError("confirm")}
                />
              </div>

              <div>
                <label htmlFor={`${ids}-phone`} className={labelClass}>
                  {t.phone} <span className="font-normal text-stone">({t.optional})</span>
                </label>
                <input
                  id={`${ids}-phone`}
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  placeholder={t.phonePlaceholder}
                  className={fieldClass}
                  {...fieldError("phone")}
                />
              </div>
            </>
          )}

          <FormError id={errorId} message={error?.message ?? ""} />

          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className={`${primaryButtonClass} mt-1 w-full min-h-12`}
          >
            {submitting
              ? isRegister
                ? t.creating
                : t.signingIn
              : isRegister
                ? t.createButton
                : t.loginButton}
          </button>
        </form>

        <p className="mt-5 flex flex-wrap items-center justify-center gap-x-1.5 border-t border-line pt-3 text-center text-sm text-stone">
          {isRegister ? t.haveAccount : t.needAccount}{" "}
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setPassword("");
              setPasswordConfirm("");
              setError(null);
              setMode(isRegister ? "login" : "register");
              router.replace(isRegister ? "/profile?mode=login" : "/profile");
            }}
            className={`${textButtonClass} underline disabled:opacity-60`}
          >
            {isRegister ? t.signIn : t.signUp}
          </button>
        </p>
      </section>
    </main>
  );
}
