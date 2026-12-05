import { ApiError } from "@/lib/api";
import { fill } from "@/lib/i18n";
import type { Language } from "@/lib/types";

const locales: Record<Language, string> = { EN: "en", RU: "ru", UZ: "uz" };

/** How long to wait, in the interface language: "2 minutes", "30 секунд". */
export function formatWait(seconds: number, language: Language): string {
  const [value, unit] =
    seconds < 60
      ? [Math.max(1, Math.ceil(seconds)), "second"]
      : [Math.ceil(seconds / 60), "minute"];
  try {
    return new Intl.NumberFormat(locales[language], {
      style: "unit",
      unit,
      unitDisplay: "long",
    }).format(value);
  } catch {
    return `${value} ${unit === "second" ? "s" : "min"}`;
  }
}

/**
 * The message for a 429: `withTime` (with a {time} placeholder) when the
 * server's Retry-After was readable, `withoutTime` otherwise. Null for any
 * other error.
 */
export function rateLimitMessage(
  error: unknown,
  language: Language,
  withTime: string,
  withoutTime: string,
): string | null {
  if (!(error instanceof ApiError) || error.status !== 429) return null;
  const wait = error.retryAfter;
  return wait && wait > 0 ? fill(withTime, { time: formatWait(wait, language) }) : withoutTime;
}
