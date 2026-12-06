// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Language } from "@/lib/types";
import ErrorPage from "./error";

const store = vi.hoisted(() => ({ language: "EN" as Language }));
vi.mock("@/lib/store", () => ({ useStore: () => store }));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  ["EN", "We couldn't load this page", "Check your connection, then try again.", "Try again"],
  [
    "RU",
    "Не удалось загрузить страницу",
    "Проверьте подключение и попробуйте ещё раз.",
    "Попробовать снова",
  ],
  [
    "UZ",
    "Bu sahifani yuklab bo‘lmadi",
    "Internet aloqasini tekshirib, qayta urinib ko‘ring.",
    "Qayta urinish",
  ],
] as const)("explains a page that failed to load in %s", (language, title, text, retryName) => {
  store.language = language;
  const retry = vi.fn();
  render(<ErrorPage error={new Error("digest")} retry={retry} />);

  expect(screen.getByRole("alert")).toHaveTextContent(`${title}${text}`);
  fireEvent.click(screen.getByRole("button", { name: retryName }));
  expect(retry).toHaveBeenCalledOnce();
});
