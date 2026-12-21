// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copy } from "@/lib/i18n";
import { ACCOUNT_POLL_INTERVAL_MS } from "@/lib/polling";
import type { Language } from "@/lib/types";
import Header from "./Header";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchAdminUnreadCount: vi.fn(),
  fetchAdminSupportMessages: vi.fn(),
  fetchCities: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchAdminUnreadCount: mocks.fetchAdminUnreadCount,
  fetchAdminSupportMessages: mocks.fetchAdminSupportMessages,
  fetchCities: mocks.fetchCities,
  // The shared account poller only runs for a signed-in browser.
  loadAuth: () => {
    const user = mocks.store.user as { id: number } | null;
    return user ? { user, access: "access", refresh: "refresh" } : null;
  },
}));

let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});

beforeEach(() => {
  mocks.store = {
    user: { id: 9, username: "Support lead", email: "lead@example.test", is_staff: true },
    name: "Support lead",
    cartCount: 0,
    hydrated: true,
    language: "EN",
    city: "Tashkent",
    setCity: vi.fn(),
    setLanguage: vi.fn(),
    signOut: vi.fn(),
  };
  mocks.fetchCities.mockResolvedValue([]);
  // A single page of the list would only ever show what fits on it.
  mocks.fetchAdminSupportMessages.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  visibility = "visible";
});

it("shows the server's unread count for staff, not a count of one list page", async () => {
  mocks.fetchAdminUnreadCount.mockResolvedValue(137);
  render(<Header />);

  fireEvent.click(screen.getByRole("button", { name: "Open account menu for Support lead" }));
  const messages = await screen.findByRole("link", { name: /Messages/ });
  expect(await screen.findByText("137")).toBeTruthy();
  expect(messages.textContent).toContain("137");
  expect(mocks.fetchAdminUnreadCount).toHaveBeenCalled();
  expect(mocks.fetchAdminSupportMessages).not.toHaveBeenCalled();
});

it("lets shoppers open Help from the header and returns focus there on Escape", async () => {
  mocks.store = { ...mocks.store, user: null };
  render(<Header />);
  const header = within(screen.getByRole("banner"));
  const trigger = header.getByRole("button", { name: "Help: open support chat" });
  trigger.focus();
  fireEvent.click(trigger);
  const panel = await header.findByRole("region", { name: /Support service/ });
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(header.queryByRole("region", { name: /Support service/ })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

describe("mobile menu", () => {
  const openMenu = () => screen.getByRole("button", { name: "Open menu" });
  const menu = () => document.getElementById("mobile-navigation");
  const chat = () => screen.queryByRole("region", { name: /Support service/ });

  beforeEach(() => {
    mocks.store = { ...mocks.store, user: null, name: "" };
    render(<Header />);
  });

  it("closes when Help opens, and closes Help when it opens", () => {
    fireEvent.click(openMenu());
    expect(menu()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Help: open support chat" }));
    expect(chat()).not.toBeNull();
    expect(menu()).toBeNull();

    fireEvent.click(openMenu());
    expect(menu()).not.toBeNull();
    expect(chat()).toBeNull();
  });

  it("offers native language names and labels the open menu's close action", () => {
    fireEvent.click(openMenu());
    const picker = within(menu()!).getByRole("combobox", { name: "Interface language" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((item) => item.textContent),
    ).toEqual(["English", "Русский", "O‘zbekcha"]);
    fireEvent.change(picker, { target: { value: "UZ" } });
    expect(mocks.store.setLanguage).toHaveBeenCalledWith("UZ");
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(menu()).toBeNull();
  });

  it("stays open when a press inside it leaves nothing focused", () => {
    fireEvent.click(openMenu());
    const select = within(menu()!).getByRole("combobox", { name: "Interface language" });
    select.focus();
    fireEvent.blur(select, { relatedTarget: null });
    expect(menu()).not.toBeNull();
  });

  it("closes when focus moves on to the page or the page is pressed", () => {
    const outside = document.body.appendChild(document.createElement("button"));
    fireEvent.click(openMenu());
    fireEvent.blur(screen.getByRole("button", { name: "Close menu" }), { relatedTarget: outside });
    expect(menu()).toBeNull();

    fireEvent.click(openMenu());
    fireEvent.pointerDown(outside);
    expect(menu()).toBeNull();
    outside.remove();
  });
});

it("keeps account links keyboard-accessible and restores focus when Escape dismisses them", async () => {
  mocks.fetchAdminUnreadCount.mockResolvedValue(0);
  render(<Header />);
  const trigger = screen.getByRole("button", { name: /Open account menu/ });
  fireEvent.click(trigger);
  const group = screen.getByRole("group", { name: "Account" });
  expect(trigger.getAttribute("aria-controls")).toBe(group.id);
  const profile = within(group).getByRole("link", { name: "Profile & orders" });
  profile.focus();
  fireEvent.keyDown(profile, { key: "Escape" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  await act(async () => {});
});

it("does not poll the unread count for customers", async () => {
  mocks.store = {
    ...mocks.store,
    user: { id: 3, username: "Buyer", email: "buyer@example.test", is_staff: false },
  };
  render(<Header />);
  await screen.findByRole("button", { name: "Open account menu for Buyer" });
  expect(mocks.fetchAdminUnreadCount).not.toHaveBeenCalled();
});

describe("unread count polling", () => {
  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchAdminUnreadCount.mockResolvedValue(2);
  });

  it("refreshes on the shared account timer and pauses while the tab is hidden", async () => {
    render(<Header />);
    await advance(0);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(1);

    await advance(ACCOUNT_POLL_INTERVAL_MS);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(2);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(ACCOUNT_POLL_INTERVAL_MS * 5);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(2);

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(0);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(3);
  });

  it("stops when the staff member signs out", async () => {
    const { rerender } = render(<Header />);
    await advance(0);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(1);

    mocks.store = { ...mocks.store, user: null, name: "" };
    rerender(<Header />);
    await advance(ACCOUNT_POLL_INTERVAL_MS * 3);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(1);
  });
});

describe("sign-in label", () => {
  it.each(["EN", "RU", "UZ"] as const)(
    "matches the sign-in form's wording in %s",
    async (language: Language) => {
      mocks.store = { ...mocks.store, user: null, name: "", language };
      render(<Header />);
      const link = await screen.findByRole("link", { name: copy[language].auth.loginButton });
      expect(link.getAttribute("href")).toBe("/profile?mode=login");
      if (language === "EN") expect(link.textContent).toBe("Sign in");
    },
  );
});

describe("labels in the chosen language", () => {
  const names = {
    EN: {
      language: "Interface language",
      city: "Delivery city",
      account: "Open account menu for Buyer",
      menu: "Account",
      profile: "Profile & orders",
      saved: "Saved flowers",
      messages: "Messages",
      signOut: "Sign out",
      cart: "Cart (2 items)",
      openMenu: "Open menu",
    },
    RU: {
      language: "Язык интерфейса",
      city: "Город доставки",
      account: "Открыть меню аккаунта: Buyer",
      menu: "Аккаунт",
      profile: "Профиль и заказы",
      saved: "Сохранённые цветы",
      messages: "Сообщения",
      signOut: "Выйти",
      cart: "Корзина, товаров: 2",
      openMenu: "Открыть меню",
    },
    UZ: {
      language: "Interfeys tili",
      city: "Yetkazib berish shahri",
      account: "Buyer akkaunti menyusini ochish",
      menu: "Akkaunt",
      profile: "Profil va buyurtmalar",
      saved: "Saqlangan gullar",
      messages: "Xabarlar",
      signOut: "Chiqish",
      cart: "Savat (2 ta mahsulot)",
      openMenu: "Menyuni ochish",
    },
  } as const;

  const menuItems = (menu: HTMLElement) =>
    [...within(menu).getAllByRole("link"), within(menu).getByRole("button")].map(
      (item) => item.textContent,
    );

  it.each(["EN", "RU", "UZ"] as const)(
    "names a customer's header controls in %s",
    async (language) => {
      const t = names[language];
      mocks.store = {
        ...mocks.store,
        user: { id: 3, username: "Buyer", email: "buyer@example.test", is_staff: false },
        name: "Buyer",
        cartCount: 2,
        language,
      };
      render(<Header />);
      await act(async () => {});

      expect(screen.getByRole("combobox", { name: t.language })).toBeTruthy();
      expect(screen.getByRole("combobox", { name: t.city })).toBeTruthy();
      expect(screen.getByRole("button", { name: t.cart })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: t.account }));
      expect(menuItems(screen.getByRole("group", { name: t.menu }))).toEqual([
        t.profile,
        t.saved,
        t.signOut,
      ]);

      fireEvent.click(screen.getByRole("button", { name: t.account }));
      fireEvent.click(screen.getByRole("button", { name: t.openMenu }));
      // The small-screen menu has its own sign-out button.
      expect(screen.getByRole("button", { name: t.signOut })).toBeTruthy();
    },
  );

  it.each(["EN", "RU", "UZ"] as const)("names the staff messages link in %s", async (language) => {
    const t = names[language];
    mocks.fetchAdminUnreadCount.mockResolvedValue(0);
    mocks.store = {
      ...mocks.store,
      user: { id: 9, username: "Buyer", email: "lead@example.test", is_staff: true },
      name: "Buyer",
      language,
    };
    render(<Header />);
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: t.account }));
    expect(menuItems(screen.getByRole("group", { name: t.menu }))).toEqual([
      t.profile,
      t.messages,
      t.signOut,
    ]);

    fireEvent.click(screen.getByRole("button", { name: t.account }));
    fireEvent.click(screen.getByRole("button", { name: t.openMenu }));
    expect(screen.getByRole("link", { name: t.messages })).toBeTruthy();
  });
});
