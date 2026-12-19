import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PREFERENCES_BOOT_SCRIPT, PREFERENCES_PENDING_STYLE } from "@/lib/preferences";
import RootLayout from "./layout";

// Next replaces localFont calls during compilation. Vitest renders the raw layout.
vi.mock("next/font/local", () => ({
  default: ({ variable }: { variable: string }) => ({ variable }),
}));

vi.mock("@/lib/store", () => ({
  StoreProvider: ({ children }: { children: ReactNode }) => children,
  // The server renders the default language; the store follows the saved one after hydration.
  useStore: () => ({ language: "EN" }),
}));
vi.mock("@/components/Header", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));

describe("root layout", () => {
  const markup = renderToStaticMarkup(
    <RootLayout>
      <main>Bouquets</main>
    </RootLayout>,
  );
  const head = markup.slice(markup.indexOf("<head>"), markup.indexOf("</head>"));

  it("serves English and fixes the saved language in <head>, before any content", () => {
    expect(markup).toMatch(/^<html lang="en"/);
    expect(head).toContain(`<script>${PREFERENCES_BOOT_SCRIPT}</script>`);
    expect(head).toContain(`<style>${PREFERENCES_PENDING_STYLE}</style>`);
    // The style must exist before the script can mark the page pending.
    expect(head.indexOf("<style>")).toBeLessThan(head.indexOf("<script>"));
    expect(markup.indexOf("</head>")).toBeLessThan(markup.indexOf("<body"));
  });

  it("starts the body with the skip link, in the server's English", () => {
    expect(markup).toContain('<a href="#main-content"');
    expect(markup).toContain(">Skip to content</a>");
  });

  it("keeps the script inline under the CSP's 'unsafe-inline', without a nonce", () => {
    expect(head).not.toMatch(/nonce=|integrity=|src=/);
    // The script is plain ES5 so it runs before, and without, any bundle.
    expect(PREFERENCES_BOOT_SCRIPT).not.toMatch(/=>|\blet\b|\bconst\b|`|\?\?|\?\./);
  });
});
