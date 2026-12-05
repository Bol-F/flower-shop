import { describe, expect, it } from "vitest";
import { copy } from "./i18n";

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
});
