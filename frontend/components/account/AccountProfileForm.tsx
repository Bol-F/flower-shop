"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, apiErrorMessage, updateProfile, type AuthUser } from "@/lib/api";
import { copy, fill, languages } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Currency, Language } from "@/lib/types";
import {
  FormError,
  describedBy,
  headingClass,
  hintClass,
  inputClass,
  labelClass,
  panelClass,
  primaryButtonClass,
  selectClass,
} from "./ui";
import { findDeliveryCity, useDeliveryCities } from "./useDeliveryCities";

const currencyOptions: Array<{ id: Currency; label: "currencyUsd" | "currencyUzs" }> = [
  { id: "USD", label: "currencyUsd" },
  { id: "UZS", label: "currencyUzs" },
];

type Field = "username" | "phone" | "city" | "language" | "currency" | "bio" | "address";
const fields: Field[] = ["username", "phone", "city", "language", "currency", "bio", "address"];

function invalidFields(error: unknown): Field[] {
  if (!(error instanceof ApiError)) return [];
  return fields.filter((field) => field in error.details);
}

/**
 * A preference picked in this form, remembered with the shop-wide value it
 * replaced. The header switches stay on screen and change that value directly;
 * once they do, the newer choice wins and the draft is dropped.
 */
interface Draft<T> {
  value: T;
  base: T;
}

function draftOr<T>(draft: Draft<T> | null, current: T): T {
  return draft && draft.base === current ? draft.value : current;
}

/**
 * Account details for shoppers ("customer") and staff ("staff"). Choices only
 * apply to the rest of the shop once they are saved to the account.
 */
export default function AccountProfileForm({
  user,
  variant,
}: {
  user: AuthUser;
  variant: "customer" | "staff";
}) {
  const {
    name,
    city,
    currency,
    language,
    setUser,
    setName,
    setCity,
    setCurrency,
    setLanguage,
    showToast,
  } = useStore();
  const t = copy[language].profile;
  const ids = useId();
  const errorId = `${ids}-error`;
  const cityHintId = `${ids}-city-hint`;
  const isCustomer = variant === "customer";
  const deliveryCities = useDeliveryCities(isCustomer);
  const [cityDraft, setCityDraft] = useState<Draft<string> | null>(null);
  const [languageDraft, setLanguageDraft] = useState<Draft<Language> | null>(null);
  const [currencyDraft, setCurrencyDraft] = useState<Draft<Currency> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Field[] } | null>(null);
  // The shop-wide values right now, for a save that finishes after the header changed them.
  const current = useRef({ city, language, currency });
  useEffect(() => {
    current.current = { city, language, currency };
  }, [city, language, currency]);

  const cityChoice = draftOr(cityDraft, city);
  const languageChoice = draftOr(languageDraft, language);
  const currencyChoice = draftOr(currencyDraft, currency);
  const matchedCity = findDeliveryCity(deliveryCities.cities, cityChoice);
  const cityUnavailable = deliveryCities.status === "ready" && !matchedCity;
  const cityValue = matchedCity?.name ?? cityChoice;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (isCustomer && cityUnavailable) {
      setError({ message: t.chooseCity, fields: ["city"] });
      return;
    }

    const form = new FormData(event.currentTarget);
    const text = (field: string) => String(form.get(field) ?? "");
    // What the form shows is what gets saved: a choice made here, or else the
    // shop-wide value (which the header switches may have changed since mount).
    const sent = { language: languageChoice, currency: currencyChoice, city: matchedCity?.name };
    const before = current.current;

    try {
      setSaving(true);
      const updated = await updateProfile({
        username: text("username").trim() || user.username,
        phone: text("phone"),
        language: sent.language,
        ...(isCustomer
          ? {
              address: text("address"),
              bio: text("bio"),
              currency: sent.currency,
              // Only a city the shop serves is saved; while the list is unavailable
              // the account keeps its current city.
              ...(sent.city ? { city: sent.city } : {}),
            }
          : {}),
      });
      setUser(updated);
      setName(updated.username);
      // A header switch used while the request was in flight is newer than this save.
      const now = current.current;
      const followsSave = now.language === before.language;
      if (followsSave) setLanguage(updated.language);
      if (isCustomer) {
        if (now.city === before.city) setCity(updated.city);
        if (now.currency === before.currency) setCurrency(updated.currency);
      }
      setLanguageDraft(null);
      setCurrencyDraft(null);
      setCityDraft(null);
      // Worded in the language the page shows from now on.
      const saved = copy[followsSave ? updated.language : now.language].profile;
      showToast(isCustomer ? saved.saved : saved.accountUpdated, { tone: "success" });
    } catch (err) {
      setError({
        message: apiErrorMessage(err, t.saveFailed),
        fields: invalidFields(err),
      });
    } finally {
      setSaving(false);
    }
  }

  const fieldProps = (field: Field) => {
    const invalid = Boolean(error?.fields.includes(field));
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": describedBy(invalid && errorId),
    };
  };

  const title = isCustomer ? t.detailsTitle : t.teamTitle;

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <h2 id={`${ids}-title`} className={headingClass}>
        {title}
      </h2>
      <p className="mt-1 text-sm text-stone">{isCustomer ? t.detailsIntro : t.teamIntro}</p>

      <form onSubmit={onSubmit} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${ids}-username`} className={labelClass}>
            {isCustomer ? t.yourName : t.displayName}
          </label>
          <input
            id={`${ids}-username`}
            name="username"
            autoComplete="name"
            defaultValue={(isCustomer && name) || user.username}
            className={inputClass}
            {...fieldProps("username")}
          />
        </div>

        <div>
          <label htmlFor={`${ids}-phone`} className={labelClass}>
            {t.phone}
          </label>
          <input
            id={`${ids}-phone`}
            name="phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            defaultValue={user.phone}
            placeholder="+998 90 123 45 67"
            className={inputClass}
            {...fieldProps("phone")}
          />
        </div>

        {!isCustomer && (
          <div>
            <label htmlFor={`${ids}-email`} className={labelClass}>
              {t.email}
            </label>
            <input
              id={`${ids}-email`}
              type="email"
              autoComplete="email"
              value={user.email}
              readOnly
              className={`${inputClass} read-only:bg-field read-only:text-stone`}
            />
          </div>
        )}

        {isCustomer && (
          <div className="sm:col-span-2">
            <label htmlFor={`${ids}-city`} className={labelClass}>
              {t.city}
            </label>
            <select
              id={`${ids}-city`}
              name="city"
              value={cityValue}
              onChange={(event) => setCityDraft({ value: event.target.value, base: city })}
              className={`form-picker ${selectClass}`}
              aria-invalid={cityUnavailable || error?.fields.includes("city") || undefined}
              aria-describedby={describedBy(
                error?.fields.includes("city") && errorId,
                (cityUnavailable || deliveryCities.status === "error") && cityHintId,
              )}
            >
              {(cityUnavailable || deliveryCities.status !== "ready") && (
                <option value={cityChoice} disabled={cityUnavailable}>
                  {cityUnavailable ? fill(t.cityNotAvailable, { city: cityChoice }) : cityChoice}
                </option>
              )}
              {deliveryCities.cities.map((item) => (
                <option key={item.slug} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
            {cityUnavailable && (
              <p id={cityHintId} className={hintClass}>
                {fill(t.cityUnsupported, { city: cityChoice })}
              </p>
            )}
            {deliveryCities.status === "error" && (
              <p id={cityHintId} className={hintClass}>
                {t.citiesFailed}
              </p>
            )}
          </div>
        )}

        <div>
          <label htmlFor={`${ids}-language`} className={labelClass}>
            {t.language}
          </label>
          <select
            id={`${ids}-language`}
            name="language"
            value={languageChoice}
            onChange={(event) =>
              setLanguageDraft({ value: event.target.value as Language, base: language })
            }
            className={`form-picker ${selectClass}`}
            {...fieldProps("language")}
          >
            {languages.map((option) => (
              <option key={option.id} value={option.id} lang={option.id.toLowerCase()}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {isCustomer && (
          <div>
            <label htmlFor={`${ids}-currency`} className={labelClass}>
              {t.currency}
            </label>
            <select
              id={`${ids}-currency`}
              name="currency"
              value={currencyChoice}
              onChange={(event) =>
                setCurrencyDraft({ value: event.target.value as Currency, base: currency })
              }
              className={`form-picker ${selectClass}`}
              {...fieldProps("currency")}
            >
              {currencyOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {t[option.label]}
                </option>
              ))}
            </select>
          </div>
        )}

        {isCustomer && (
          <>
            <div className="sm:col-span-2">
              <label htmlFor={`${ids}-address`} className={labelClass}>
                {t.address}
              </label>
              <textarea
                id={`${ids}-address`}
                name="address"
                autoComplete="street-address"
                defaultValue={user.address}
                placeholder={t.addressPlaceholder}
                rows={3}
                className={`${inputClass} resize-y`}
                {...fieldProps("address")}
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor={`${ids}-bio`} className={labelClass}>
                {t.notes} <span className="font-normal text-stone">{t.optional}</span>
              </label>
              <textarea
                id={`${ids}-bio`}
                name="bio"
                defaultValue={user.bio ?? ""}
                placeholder={t.notesPlaceholder}
                rows={3}
                className={`${inputClass} resize-y`}
                {...fieldProps("bio")}
              />
            </div>
          </>
        )}

        <FormError id={errorId} message={error?.message ?? ""} className="sm:col-span-2" />

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={saving}
            className={`${primaryButtonClass} w-full sm:w-auto`}
          >
            {saving ? t.saving : t.save}
          </button>
        </div>
      </form>
    </section>
  );
}
