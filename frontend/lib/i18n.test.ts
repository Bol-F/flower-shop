import { describe, expect, it } from "vitest";
import { copy, DATE_LOCALES, formatShortDate, languages, plural } from "./i18n";

/** Every string in the copy tree by its path, e.g. "cart.syncFailed". */
function leaves(value: unknown, path = ""): Map<string, unknown> {
  const result = new Map<string, unknown>();
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      for (const [childPath, text] of leaves(child, path ? `${path}.${key}` : key)) {
        result.set(childPath, text);
      }
    }
  } else {
    result.set(path, value);
  }
  return result;
}

const placeholders = (text: unknown) =>
  typeof text === "string" ? [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort() : [];

describe("translations", () => {
  const english = leaves(copy.EN);

  it.each(["RU", "UZ"] as const)(
    "%s has every English string with the same placeholders",
    (lang) => {
      const translated = leaves(copy[lang]);
      expect([...translated.keys()].sort()).toEqual([...english.keys()].sort());
      for (const [path, text] of translated) {
        expect(typeof text, `${lang}.${path}`).toBe(typeof english.get(path));
        if (typeof text === "string") expect(text.trim(), `${lang}.${path}`).not.toBe("");
        expect(placeholders(text), `${lang}.${path}`).toEqual(placeholders(english.get(path)));
      }
    },
  );

  it.each(["EN", "RU", "UZ"] as const)("%s words every message the store shows", (lang) => {
    const cart = copy[lang].cart;
    for (const key of [
      "syncFailed",
      "syncPending",
      "changeRefused",
      "selectionsAdjusted",
      "selectionsRejected",
      "syncBeforeEditing",
      "wishlistSyncFailed",
      "lineLimitReached",
      "addedUpToLimit",
      "dismissNotification",
    ] as const) {
      expect(cart[key].trim(), `${lang}.cart.${key}`).not.toBe("");
    }
    expect(copy[lang].nav.chooseCity.trim()).not.toBe("");
  });

  it("counts with the plural forms of each language", () => {
    expect([1, 2, 5, 21].map((count) => plural("RU", count, copy.RU.orders.count))).toEqual([
      "1 заказ",
      "2 заказа",
      "5 заказов",
      "21 заказ",
    ]);
    expect([1, 2].map((count) => plural("EN", count, copy.EN.orders.count))).toEqual([
      "1 order",
      "2 orders",
    ]);
    expect(plural("UZ", 3, copy.UZ.orders.count)).toBe("3 ta buyurtma");
    expect(plural("RU", 3, copy.RU.profile.points)).toBe("3 бонусных балла");
  });

  it("formats dates in the interface language", () => {
    const date = new Date("2026-12-06T00:00:00");
    const format = (lang: keyof typeof DATE_LOCALES) =>
      new Intl.DateTimeFormat(DATE_LOCALES[lang], { month: "short", day: "numeric" }).format(date);
    expect(format("EN")).toBe("6 Dec");
    expect(format("RU")).toBe("6 дек.");
    expect(format("UZ")).toBe("6-dek");
  });

  it.each(["EN", "RU", "UZ"] as const)("shows nothing for an unreadable date in %s", (lang) => {
    expect(formatShortDate(new Date("not a date"), lang, "time")).toBe("");
    expect(formatShortDate(new Date("not a date"), lang, "year")).toBe("");
  });

  // Uzbek spelling: oʻ/gʻ take U+2018 (‘), the tutuq belgisi U+2019 (’), never an ASCII apostrophe.
  it.each(Object.keys(copy.UZ) as Array<keyof typeof copy.UZ>)(
    "writes Uzbek %s copy without ASCII apostrophes",
    (section) => {
      for (const [path, text] of leaves(copy.UZ[section])) {
        expect(String(text), `UZ.${section}.${path}`).not.toMatch(/['`ʻʼ´]/);
        expect(String(text), `UZ.${section}.${path}`).not.toMatch(/[oOgG]’/);
      }
    },
  );

  it("labels Uzbek in the language picker with oʻ", () => {
    expect(languages.find(({ id }) => id === "UZ")?.label).toBe("O‘zbekcha");
  });
});
