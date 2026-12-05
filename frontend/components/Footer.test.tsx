// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCatalogCategories } from "@/lib/catalog";
import { copy } from "@/lib/i18n";
import { OPEN_SUPPORT_CHAT_EVENT } from "@/lib/support";
import type { Language } from "@/lib/types";
import Footer from "./Footer";

const mocks = vi.hoisted(() => ({
  language: "EN" as Language,
  pathname: "/product/real-roses",
  user: null as { id: number; is_staff: boolean } | null,
  setCategory: vi.fn(),
}));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    language: mocks.language,
    user: mocks.user,
    hydrated: true,
    setCategory: mocks.setCategory,
  }),
}));
vi.mock("@/lib/catalog", () => ({ loadCatalogCategories: vi.fn() }));

// Vitest runs from the frontend root.
const appDir = join(process.cwd(), "app");

/** True when the href is an internal route that exists under app/. */
function isAppRoute(href: string) {
  const { pathname } = new URL(href, "http://shop.test");
  const segments = pathname.replace(/^\/|\/$/g, "");
  return existsSync(join(appDir, segments, "page.tsx"));
}

describe("storefront footer", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(loadCatalogCategories).mockReset();
    mocks.language = "EN";
    mocks.pathname = "/product/real-roses";
    mocks.user = null;
    vi.restoreAllMocks();
  });

  it.each([
    ["EN", "Contact support on Telegram"],
    ["RU", "Написать в поддержку в Telegram"],
    ["UZ", "Telegram orqali yordam xizmatiga yozish"],
  ] as const)(
    "provides the existing support channel in %s without unverified phone, hours or promises",
    async (language, label) => {
      mocks.language = language;
      vi.mocked(loadCatalogCategories).mockResolvedValue([]);
      const { container } = render(<Footer />);

      const support = screen.getByRole("link", { name: new RegExp(`^${label}`) });
      expect(support).toHaveAttribute("href", "https://t.me/Bol_F");
      expect(support).toHaveAttribute("target", "_blank");
      expect(container.querySelector('a[href^="tel:"]')).not.toBeInTheDocument();
      expect(container).not.toHaveTextContent(/123-45-67|8:00|22:00/);
      expect(container).not.toHaveTextContent(
        /photo before|freshness|become a partner|фото перед|свежести|стать партн|oldin foto|kafolat|hamkor/i,
      );
      await screen.findAllByRole("link");
    },
  );

  it("links only to real destinations, from any page", async () => {
    vi.mocked(loadCatalogCategories).mockResolvedValue([
      { id: "roses", name: "Roses", tint: "#fff" },
      { id: "tulips", name: "Tulips", tint: "#fff" },
    ]);
    render(<Footer />);

    const shop = screen.getByRole("navigation", { name: "Shop" });
    const tulips = await within(shop).findByRole("link", { name: "Tulips" });

    for (const link of screen.getAllByRole("link")) {
      const href = link.getAttribute("href") ?? "";
      expect(href).not.toBe("#catalog");
      expect(href === "https://t.me/Bol_F" || isAppRoute(href)).toBe(true);
    }

    fireEvent.click(tulips);
    expect(mocks.setCategory).toHaveBeenCalledWith("tulips");
    fireEvent.click(within(shop).getByRole("link", { name: "All bouquets" }));
    expect(mocks.setCategory).toHaveBeenLastCalledWith(null);
  });

  it("keeps the catalog link when categories cannot load", async () => {
    vi.mocked(loadCatalogCategories).mockRejectedValue(new Error("offline"));
    render(<Footer />);

    const shop = screen.getByRole("navigation", { name: "Shop" });
    await vi.waitFor(() => expect(loadCatalogCategories).toHaveBeenCalled());
    expect(
      within(shop)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["All bouquets"]);
  });

  it("offers account links that match the session", async () => {
    vi.mocked(loadCatalogCategories).mockResolvedValue([]);
    mocks.user = { id: 1, is_staff: false };
    render(<Footer />);

    const account = screen.getByRole("navigation", { name: "Your account" });
    expect(within(account).getByRole("link", { name: "Your profile" })).toHaveAttribute(
      "href",
      "/profile",
    );
    expect(within(account).getByRole("link", { name: "Favorites" })).toHaveAttribute(
      "href",
      "/profile#favorites",
    );
    await vi.waitFor(() => expect(loadCatalogCategories).toHaveBeenCalled());
  });

  describe("support chat", () => {
    function chatWidget(opens: boolean) {
      const listener = vi.fn((event: Event) => {
        if (opens) event.preventDefault();
      });
      window.addEventListener(OPEN_SUPPORT_CHAT_EVENT, listener);
      return {
        listener,
        remove: () => window.removeEventListener(OPEN_SUPPORT_CHAT_EVENT, listener),
      };
    }

    it.each(["EN", "RU", "UZ"] as const)(
      "opens the on-page chat from the %s Help column",
      async (language) => {
        mocks.language = language;
        vi.mocked(loadCatalogCategories).mockResolvedValue([]);
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const widget = chatWidget(true);
        render(<Footer />);

        const help = screen.getByRole("navigation", { name: copy[language].footer.help });
        // A native button: focusable and activated with Enter or Space.
        const chat = within(help).getByRole("button", { name: copy[language].footer.chat });
        expect(chat.tagName).toBe("BUTTON");
        expect(chat).toHaveAttribute("type", "button");
        fireEvent.click(chat);

        expect(widget.listener).toHaveBeenCalledTimes(1);
        expect(open).not.toHaveBeenCalled();
        widget.remove();
        await vi.waitFor(() => expect(loadCatalogCategories).toHaveBeenCalled());
      },
    );

    it("falls back to Telegram if no chat takes the request", async () => {
      vi.mocked(loadCatalogCategories).mockResolvedValue([]);
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const widget = chatWidget(false);
      render(<Footer />);

      fireEvent.click(screen.getByRole("button", { name: "Chat with support" }));
      expect(open).toHaveBeenCalledWith("https://t.me/Bol_F", "_blank", "noopener,noreferrer");
      widget.remove();
      await vi.waitFor(() => expect(loadCatalogCategories).toHaveBeenCalled());
    });

    it.each([
      ["on the account pages, which have their own support view", "/profile", null],
      ["to staff, who answer from the admin chat", "/", { id: 2, is_staff: true }],
    ])("is not offered %s", async (_label, pathname, user) => {
      mocks.pathname = pathname;
      mocks.user = user;
      vi.mocked(loadCatalogCategories).mockResolvedValue([]);
      render(<Footer />);

      expect(screen.queryByRole("button", { name: "Chat with support" })).toBeNull();
      expect(
        screen.getByRole("link", { name: /^Contact support on Telegram/ }),
      ).toBeInTheDocument();
      await vi.waitFor(() => expect(loadCatalogCategories).toHaveBeenCalled());
    });
  });

  it("is not shown in the staff dashboard", () => {
    mocks.pathname = "/admin/orders";
    const { container } = render(<Footer />);
    expect(container).toBeEmptyDOMElement();
    expect(loadCatalogCategories).not.toHaveBeenCalled();
  });
});
