import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PREFERENCES_BOOT_SCRIPT, PREFERENCES_PENDING_STYLE } from "@/lib/preferences";
import RootLayout from "./layout";

vi.mock("@/lib/store", () => ({
  StoreProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/Header", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/SupportChat", () => ({ default: () => null }));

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

  it("keeps the script inline under the CSP's 'unsafe-inline', without a nonce", () => {
    expect(head).not.toMatch(/nonce=|integrity=|src=/);
    // The script is plain ES5 so it runs before, and without, any bundle.
    expect(PREFERENCES_BOOT_SCRIPT).not.toMatch(/=>|\blet\b|\bconst\b|`|\?\?|\?\./);
  });
});
