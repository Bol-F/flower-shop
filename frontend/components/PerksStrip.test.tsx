// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Language } from "@/lib/types";
import PerksStrip from "./PerksStrip";

const store = vi.hoisted(() => ({ language: "EN" as Language }));
vi.mock("@/lib/store", () => ({ useStore: () => store }));

afterEach(cleanup);

it.each([
  ["EN", "Shopping with Bloom & Petal", "Delivery your way", "Help when you need it"],
  ["RU", "Покупки в Bloom & Petal", "Удобная доставка", "Мы на связи"],
  ["UZ", "Bloom & Petal’da xarid", "Qulay yetkazish", "Yordam doim yoningizda"],
] as const)("names the shopping perks in %s", (language, label, first, last) => {
  store.language = language;
  render(<PerksStrip />);

  const region = screen.getByRole("region", { name: label });
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(4);
  expect(items[0]).toHaveTextContent(first);
  expect(items[3]).toHaveTextContent(last);
  expect(region.textContent).not.toMatch(/[A-Za-z]'[a-z]/);
});
