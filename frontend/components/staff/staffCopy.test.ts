import { describe, expect, it } from "vitest";
import { ApiError, OfflineError } from "@/lib/api";
import type { Language } from "@/lib/types";
import {
  formatStaffDate,
  formatStaffDateTime,
  plural,
  staffCopy,
  staffErrorMessage,
  staffMessageText,
} from "./staffCopy";

const LANGUAGES: Language[] = ["EN", "RU", "UZ"];

/** Every text in a language's copy, by its dotted key. */
function entries(value: unknown, path = ""): Array<[string, string]> {
  if (typeof value === "string") return [[path, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    entries(child, path ? `${path}.${key}` : key),
  );
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("staff copy", () => {
  const english = new Map(entries(staffCopy.EN));

  it.each(["RU", "UZ"] as const)(
    "%s has every English key, filled in, with the same placeholders",
    (language) => {
      const translated = new Map(entries(staffCopy[language]));
      expect([...translated.keys()].sort()).toEqual([...english.keys()].sort());
      for (const [key, text] of translated) {
        expect(text.trim(), key).not.toBe("");
        expect(placeholders(text), key).toEqual(placeholders(english.get(key)!));
      }
    },
  );

  it("writes Uzbek oʻ and gʻ with U+2018 and the tutuq belgisi with U+2019, never an ASCII apostrophe", () => {
    for (const [key, text] of entries(staffCopy.UZ)) {
      expect(text, key).not.toMatch(/['`ʻʼ]/);
      // U+2018 only ever follows o or g; U+2019 never does.
      expect(text, key).not.toMatch(/(^|[^oOgG])\u2018/);
      expect(text, key).not.toMatch(/[oOgG]\u2019/);
    }
    expect(staffCopy.UZ.row.deliveredFinal).toContain("o\u2018zgartirib");
    expect(staffCopy.UZ.dashboard.unknownDate).toBe("Sana noma\u2019lum");
  });
});

describe("plural", () => {
  const unread = (language: Language, count: number) =>
    plural(language, count, staffCopy[language].support.unread);

  it("uses the Russian one, few and many forms", () => {
    expect(unread("RU", 1)).toBe("1 непрочитанное сообщение");
    expect(unread("RU", 21)).toBe("21 непрочитанное сообщение");
    expect(unread("RU", 2)).toBe("2 непрочитанных сообщения");
    expect(unread("RU", 24)).toBe("24 непрочитанных сообщения");
    expect(unread("RU", 5)).toBe("5 непрочитанных сообщений");
    expect(unread("RU", 11)).toBe("11 непрочитанных сообщений");
    expect(unread("RU", 137)).toBe("137 непрочитанных сообщений");
  });

  it("uses one and other in English and Uzbek", () => {
    expect(unread("EN", 1)).toBe("1 unread message");
    expect(unread("EN", 2)).toBe("2 unread messages");
    expect(unread("UZ", 1)).toBe("1 ta o\u2018qilmagan xabar");
    expect(unread("UZ", 7)).toBe("7 ta o\u2018qilmagan xabar");
  });

  it("fills other values next to the count", () => {
    const range = (language: Language, count: number) =>
      plural(language, count, staffCopy[language].orders.summaryRange, { first: 1, last: 25 });
    expect(range("EN", 60)).toBe("Showing 1–25 of 60 orders.");
    expect(range("RU", 60)).toBe("Показаны 1–25 из 60 заказов.");
    expect(range("RU", 21)).toBe("Показаны 1–25 из 21 заказа.");
    expect(range("UZ", 60)).toBe("60 ta buyurtmadan 1–25 ko\u2018rsatilmoqda.");
  });
});

describe("dates", () => {
  it("writes delivery dates in the interface language, as the local day sent", () => {
    expect(formatStaffDate("2026-12-06", "EN")).toMatch(/^6 Dec 2026$/);
    expect(formatStaffDate("2026-12-06", "RU")).toMatch(/^6 дек\.? 2026/);
    expect(formatStaffDate("2026-12-06", "UZ")).toMatch(/^6-dek,? 2026$/);
    for (const language of LANGUAGES) {
      expect(formatStaffDate(null, language)).toBe(staffCopy[language].common.dateNotChosen);
    }
  });

  it("writes times with month names in the interface language", () => {
    expect(formatStaffDateTime("2026-12-05T10:00:00Z", "EN")).toMatch(/^5 Dec, \d\d:\d\d$/);
    expect(formatStaffDateTime("2026-12-05T10:00:00Z", "RU")).toMatch(/^5 дек\.?, \d\d:\d\d$/);
    expect(formatStaffDateTime("2026-12-05T10:00:00Z", "UZ")).toMatch(/^5-dek, \d\d:\d\d$/);
  });
});

describe("staff messages", () => {
  it("shows a message kept by key in the language asked for", () => {
    const message = { key: "updateFailed", values: { id: 7 } } as const;
    expect(staffMessageText(message, "EN")).toBe("We couldn't update order #7. Try again.");
    expect(staffMessageText(message, "RU")).toBe(
      "Не удалось обновить заказ №7. Попробуйте ещё раз.",
    );
    expect(staffMessageText(message, "UZ")).toBe(
      "№7 buyurtmani yangilab bo\u2018lmadi. Qayta urinib ko\u2018ring.",
    );
    expect(staffMessageText(null, "RU")).toBe("");
  });

  it("keeps the server's own explanation, already in the interface language", () => {
    const refused = new ApiError(400, { status: ["Сначала подтвердите заказ."] });
    const message = staffErrorMessage(refused, { key: "updateFailed", values: { id: 7 } });
    expect(staffMessageText(message, "RU")).toBe("Сначала подтвердите заказ.");
  });

  it("falls back to the workspace's message when the server explains nothing", () => {
    for (const error of [new ApiError(503, {}), new OfflineError()]) {
      const message = staffErrorMessage(error, { key: "ordersRetry" });
      expect(staffMessageText(message, "UZ")).toBe(staffCopy.UZ.messages.ordersRetry);
    }
  });
});
