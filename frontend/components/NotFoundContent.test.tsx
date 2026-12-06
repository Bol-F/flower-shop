// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Language } from "@/lib/types";
import NotFoundContent from "./NotFoundContent";
import SkipLink from "./SkipLink";

const store = vi.hoisted(() => ({ language: "EN" as Language }));
vi.mock("@/lib/store", () => ({ useStore: () => store }));

afterEach(cleanup);

it.each([
  [
    "EN",
    "We can't find that page",
    "The link may be out of date, or the bouquet is no longer listed.",
    "Browse bouquets",
  ],
  [
    "RU",
    "Страница не найдена",
    "Возможно, ссылка устарела или этого букета больше нет в каталоге.",
    "Смотреть букеты",
  ],
  [
    "UZ",
    "Bu sahifa topilmadi",
    "Havola eskirgan yoki bu guldasta endi katalogda yo‘q bo‘lishi mumkin.",
    "Guldastalarni ko‘rish",
  ],
] as const)("explains a missing page in %s", (language, title, text, browse) => {
  store.language = language;
  render(<NotFoundContent />);

  expect(screen.getByRole("heading", { level: 1, name: title })).toBeVisible();
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByRole("link", { name: browse })).toHaveAttribute("href", "/#catalog");
});

it.each([
  ["EN", "Skip to content"],
  ["RU", "Перейти к содержимому"],
  ["UZ", "Asosiy qismga o‘tish"],
] as const)("names the skip link in %s", (language, name) => {
  store.language = language;
  render(<SkipLink />);
  expect(screen.getByRole("link", { name })).toHaveAttribute("href", "#main-content");
});
