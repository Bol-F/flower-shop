import { describe, expect, it } from "vitest";
import { copy } from "@/lib/i18n";
import { itemCount } from "./checkoutText";

type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ""): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") result.set(path, value);
    else for (const [child, text] of leaves(value, path)) result.set(child, text);
  }
  return result;
}

function placeholders(text: string) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

describe.each(["cart", "checkout"] as const)("%s copy", (section) => {
  const english = leaves(copy.EN[section] as unknown as Tree);

  it.each(["RU", "UZ"] as const)("%s has every English key with the same placeholders", (lang) => {
    const translated = leaves(copy[lang][section] as unknown as Tree);
    expect([...translated.keys()].sort()).toEqual([...english.keys()].sort());
    for (const [path, text] of translated) {
      expect(text.trim(), `${lang}.${section}.${path}`).not.toBe("");
      expect(placeholders(text), `${lang}.${section}.${path}`).toEqual(
        placeholders(english.get(path)!),
      );
    }
  });
});

it("uses Russian plural forms for item counts", () => {
  const forms = copy.RU.cart.items;
  expect([1, 3, 5, 21].map((count) => itemCount("RU", count, forms))).toEqual([
    "1 товар",
    "3 товара",
    "5 товаров",
    "21 товар",
  ]);
  expect(itemCount("EN", 1, copy.EN.cart.items)).toBe("1 item");
  expect(itemCount("EN", 2, copy.EN.cart.items)).toBe("2 items");
});
