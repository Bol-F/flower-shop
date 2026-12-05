// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copy } from "./i18n";
import {
  htmlLang,
  PERSISTED_STATE_KEY,
  PREFERENCES_BOOT_SCRIPT,
  PREFERENCES_PENDING_ATTRIBUTE,
  PREFERENCES_PENDING_STYLE,
  PREFERENCES_REVEAL_TIMEOUT_MS,
  savedCurrency,
  savedLanguage,
  SERVER_CURRENCY,
  SERVER_LANGUAGE,
} from "./preferences";
import { StoreProvider, usePriceFormatter, useStore } from "./store";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  loadAuth: () => null,
  subscribeAuth: () => () => {},
  subscribeSessionEnd: () => () => {},
  refreshCurrentUser: async () => null,
  fetchCities: async () => [],
  fetchPaymentConfiguration: async () => ({ uzs_per_price_unit: "13000" }),
  setRequestLanguage: () => {},
}));

const html = document.documentElement;

/** Runs the inline script the way the browser does while parsing <head>. */
function runBootScript() {
  // The script is a string literal compiled from constants, never user input.
  new Function(PREFERENCES_BOOT_SCRIPT)();
}

function save(value: unknown) {
  localStorage.setItem(
    PERSISTED_STATE_KEY,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

function resetDocument() {
  localStorage.clear();
  html.lang = "en";
  html.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
}

describe("pre-paint preferences script", () => {
  beforeEach(resetDocument);
  afterEach(() => {
    vi.useRealTimers();
    resetDocument();
  });

  it.each([
    ["RU", "USD", "ru", true],
    ["UZ", "USD", "uz", true],
    ["EN", "UZS", "en", true],
    ["EN", "USD", "en", false],
  ] as const)(
    "sets lang for %s/%s and hides the page only when the server render would be wrong",
    (language, currency, lang, pending) => {
      save({ schemaVersion: 2, language, currency, cart: {} });
      runBootScript();
      expect(html.lang).toBe(lang);
      expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(pending);
    },
  );

  it.each([
    ["nothing saved", null],
    ["corrupted JSON", "{not json"],
    ["a bare value", "42"],
    ["unknown values", { language: "DE", currency: "EUR" }],
    ["lower-case values", { language: "ru", currency: "uzs" }],
  ])("falls back to the server render for %s", (_label, value) => {
    if (value !== null) save(value);
    expect(() => runBootScript()).not.toThrow();
    expect(html.lang).toBe("en");
    expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(false);
  });

  it("parses saved values exactly like the store", () => {
    const samples: unknown[] = [
      undefined,
      null,
      "",
      "EN",
      "RU",
      "UZ",
      "ru",
      "USD",
      "UZS",
      "uzs",
      42,
      { language: "RU" },
    ];
    for (const language of samples) {
      for (const currency of samples) {
        resetDocument();
        save({ language, currency });
        runBootScript();
        const expectedLanguage = savedLanguage(language);
        expect(html.lang).toBe(htmlLang(expectedLanguage));
        expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(
          expectedLanguage !== SERVER_LANGUAGE || savedCurrency(currency) !== SERVER_CURRENCY,
        );
      }
    }
  });

  it("shows the page anyway, declared as the server's English, when the app does not hydrate", () => {
    vi.useFakeTimers();
    save({ language: "RU" });
    runBootScript();
    expect(html.lang).toBe("ru");
    vi.advanceTimersByTime(PREFERENCES_REVEAL_TIMEOUT_MS - 1);
    expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(false);
    expect(html.lang).toBe("en");
  });

  it("leaves the saved language alone when the store revealed the page in time", () => {
    vi.useFakeTimers();
    save({ language: "UZ" });
    runBootScript();
    html.removeAttribute(PREFERENCES_PENDING_ATTRIBUTE);
    vi.advanceTimersByTime(PREFERENCES_REVEAL_TIMEOUT_MS);
    expect(html.lang).toBe("uz");
  });

  it("hides the page body through the pending marker", () => {
    expect(PREFERENCES_PENDING_STYLE).toBe(
      `html[${PREFERENCES_PENDING_ATTRIBUTE}] body{visibility:hidden}`,
    );
  });
});

describe("store reveal after hydration", () => {
  beforeEach(resetDocument);
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    resetDocument();
  });

  function Shop() {
    const { language, currency, hydrated } = useStore();
    const price = usePriceFormatter();
    return (
      <p data-testid="shop">{`${hydrated}|${copy[language].nav.shop}|${price(10, currency)}`}</p>
    );
  }

  /**
   * Records what is on screen at the exact moment the pending marker is
   * removed, synchronously inside the removal. A MutationObserver would report
   * it in a later microtask, after React has already rendered the saved
   * preferences, and so could not tell an early reveal from a correct one.
   */
  function recordReveals() {
    const reveals: { text: string | null; lang: string }[] = [];
    vi.spyOn(html, "removeAttribute").mockImplementation((name: string) => {
      if (name === PREFERENCES_PENDING_ATTRIBUTE && html.hasAttribute(name)) {
        reveals.push({ text: screen.queryByTestId("shop")?.textContent ?? null, lang: html.lang });
      }
      Element.prototype.removeAttribute.call(html, name);
    });
    return reveals;
  }

  it("reveals the page only once the saved language and currency are rendered", async () => {
    save({ schemaVersion: 2, selectionOwner: null, language: "RU", currency: "UZS", cart: {} });
    runBootScript();
    const reveals = recordReveals();

    render(
      <StoreProvider>
        <Shop />
      </StoreProvider>,
    );

    await waitFor(() => expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(false));
    // The page became visible exactly once, and what it showed at that moment
    // was already Russian with prices in so'm, never the server's English/USD.
    expect(reveals).toEqual([
      {
        text: expect.stringMatching(new RegExp(`^true\\|${copy.RU.nav.shop}\\|[\\d ]+ so'm$`)),
        lang: "ru",
      },
    ]);
    expect(html.lang).toBe("ru");
  });

  it("leaves a page that was never hidden alone", async () => {
    render(
      <StoreProvider>
        <Shop />
      </StoreProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("shop").textContent).toMatch(/^true\|/));
    expect(html.hasAttribute(PREFERENCES_PENDING_ATTRIBUTE)).toBe(false);
    expect(html.lang).toBe("en");
  });
});
