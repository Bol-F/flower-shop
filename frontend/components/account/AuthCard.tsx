"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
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

  const isRegister = mode === "register";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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

  const fieldError = (field: Field) => {
    const invalid = Boolean(error?.fields.includes(field));
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": describedBy(invalid && errorId),
    };
  };

  return (
    <main className="min-h-[calc(100vh-66px)] bg-paper px-4 py-10 sm:py-14">
      <section
        aria-labelledby={`${ids}-title`}
        className="mx-auto w-full max-w-[30rem] rounded-md border border-line bg-card px-5 py-7 sm:px-9 sm:py-9"
      >
        <h1 id={`${ids}-title`} className="font-display text-3xl leading-tight text-pinedeep">
          {isRegister ? t.createTitle : t.loginTitle}
        </h1>
        <p className="mt-2 text-base text-stone">
          {isRegister ? t.createSubtitle : t.loginSubtitle}
        </p>

        <SocialLoginButtons />

        <form onSubmit={onSubmit} className="mt-6 grid gap-4 min-[520px]:grid-cols-2">
          {isRegister && (
            <div>
              <label htmlFor={`${ids}-username`} className={labelClass}>
                {t.username}
              </label>
              <input
                id={`${ids}-username`}
                required
                autoComplete="nickname"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder={t.usernamePlaceholder}
                className={inputClass}
                {...fieldError("username")}
              />
            </div>
          )}

          <div className={isRegister ? undefined : "min-[520px]:col-span-2"}>
            <label htmlFor={`${ids}-email`} className={labelClass}>
              {t.email}
            </label>
            <input
              id={`${ids}-email`}
              required
              type="email"
              autoComplete="email"
              inputMode="email"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t.emailPlaceholder}
              className={inputClass}
              {...fieldError("email")}
            />
          </div>

          <div className="min-[520px]:col-span-2">
            <label htmlFor={`${ids}-password`} className={labelClass}>
              {t.password}
            </label>
            <input
              id={`${ids}-password`}
              required
              type="password"
              minLength={8}
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t.passwordPlaceholder}
              className={inputClass}
              {...fieldError("password")}
            />
          </div>

          {isRegister && (
            <>
              <div className="min-[520px]:col-span-2">
                <label htmlFor={`${ids}-confirm`} className={labelClass}>
                  {t.confirmPassword}
                </label>
                <input
                  id={`${ids}-confirm`}
                  required
                  type="password"
                  minLength={8}
                  autoComplete="new-password"
                  value={passwordConfirm}
                  onChange={(event) => setPasswordConfirm(event.target.value)}
                  placeholder={t.confirmPlaceholder}
                  className={inputClass}
                  {...fieldError("confirm")}
                />
              </div>

              <div className="min-[520px]:col-span-2">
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
                  className={inputClass}
                  {...fieldError("phone")}
                />
              </div>
            </>
          )}

          <FormError
            id={errorId}
            message={error?.message ?? ""}
            className="min-[520px]:col-span-2"
          />

          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className={`${primaryButtonClass} mt-1 w-full min-[520px]:col-span-2`}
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

        <p className="mt-6 border-t border-line pt-5 text-center text-sm text-stone">
          {isRegister ? t.haveAccount : t.needAccount}{" "}
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode(isRegister ? "login" : "register");
              router.replace(isRegister ? "/profile?mode=login" : "/profile");
            }}
            className={textButtonClass}
          >
            {isRegister ? t.signIn : t.signUp}
          </button>
        </p>
      </section>
    </main>
  );
}
