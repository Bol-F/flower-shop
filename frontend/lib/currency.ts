import type { Currency, Language } from "./types";

/** Default used only for bundled demo data; live checkout reads the API rate. */
export const UZS_PER_USD = 12650;

export function toUzs(usd: number, rate = UZS_PER_USD): number {
  return Math.round(usd * rate * 100) / 100;
}

/** The name written after a price in so‘m: Russian says «сум», Uzbek and English "so‘m". */
const SUM_SUFFIX: Record<Language, string> = { EN: "so‘m", RU: "сум", UZ: "so‘m" };

export function formatPrice(
  usd: number,
  currency: Currency,
  rate = UZS_PER_USD,
  language: Language = "EN",
): string {
  if (currency === "UZS") {
    return `${toUzs(usd, rate).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).replace(/,/g, " ")} ${SUM_SUFFIX[language]}`;
  }
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}
