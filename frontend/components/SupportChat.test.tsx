// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ApiError, OfflineError, type Paged, type SupportMessage } from "@/lib/api";
import { ACCOUNT_POLL_INTERVAL_MS } from "@/lib/polling";
import { openSupportChat } from "@/lib/support";
import Footer from "./Footer";
import SupportChat from "./SupportChat";

type Responder = (page: number) => Promise<Paged<SupportMessage>>;

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  pathname: "/",
  threads: {} as Record<number, (page: number) => Promise<unknown>>,
  fetchMyMessagesPage: vi.fn(),
  fetchMyMessages: vi.fn(),
  fetchAssistantCapabilities: vi.fn(),
  sendSupportMessage: vi.fn(),
}));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchMyMessagesPage: mocks.fetchMyMessagesPage,
  fetchMyMessages: mocks.fetchMyMessages,
  fetchAssistantCapabilities: mocks.fetchAssistantCapabilities,
  sendSupportMessage: mocks.sendSupportMessage,
  // The shared account poller only runs for a signed-in browser.
  loadAuth: () => {
    const user = mocks.store.user as { id: number } | null;
    return user ? { user, access: "access", refresh: "refresh" } : null;
  },
}));
vi.mock("@/lib/catalog", () => ({ loadCatalogCategories: async () => [] }));

let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

const PAGE_SIZE = 12;

function account(id: number, username: string) {
  return { id, username, email: `${username}@example.test`, is_staff: false };
}

function signIn(user: ReturnType<typeof account> | null, language = "EN") {
  mocks.store = { user, hydrated: true, language, setCategory: vi.fn() };
}

function message(id: number, body: string, minute: number, fromAdmin = false): SupportMessage {
  return {
    id,
    subject: "Help",
    body,
    is_from_admin: fromAdmin,
    admin_reply: null,
    replied_at: null,
    created_at: new Date(Date.UTC(2026, 11, 1, 9, 0) + minute * 60_000).toISOString(),
  };
}

/** One customer's thread as the API serves it: newest first, 12 per page. */
function thread(rows: SupportMessage[]): Responder {
  return async (page) => {
    const ordered = [...rows].sort((a, b) => b.id - a.id);
    const start = (page - 1) * PAGE_SIZE;
    if (page > 1 && start >= ordered.length) throw new ApiError(404, { detail: "Invalid page." });
    return {
      results: ordered.slice(start, start + PAGE_SIZE),
      next: start + PAGE_SIZE < ordered.length ? `http://api.test/?page=${page + 1}` : null,
      count: ordered.length,
    };
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function currentUserId() {
  return (mocks.store.user as { id: number } | null)?.id ?? 0;
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
}

async function openChat() {
  fireEvent.click(screen.getByRole("button", { name: "Help: open support chat" }));
  await settle();
}

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: () => {} });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  mocks.pathname = "/";
  mocks.threads = {};
  mocks.fetchAssistantCapabilities.mockResolvedValue({ enabled: false, web_search_enabled: false });
  // Requests are answered for whichever account is signed in when they are made.
  mocks.fetchMyMessagesPage.mockImplementation((page?: number) =>
    mocks.threads[currentUserId()](page ?? 1),
  );
  mocks.fetchMyMessages.mockImplementation(async () => {
    const data = (await mocks.threads[currentUserId()](1)) as Paged<SupportMessage>;
    return data.results;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  visibility = "visible";
});

it("keeps the next draft when the previous send finishes and respects input composition", async () => {
  signIn(account(1, "alice"));
  mocks.threads[1] = thread([]);
  const sent = deferred<SupportMessage>();
  mocks.sendSupportMessage.mockReturnValue(sent.promise);
  render(<SupportChat />);
  await openChat();
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "First" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(mocks.sendSupportMessage).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(mocks.sendSupportMessage).toHaveBeenCalledWith("First");
  fireEvent.change(input, { target: { value: "Second" } });
  await act(async () => sent.resolve(message(1, "First", 1)));
  expect(input.value).toBe("Second");
  expect(screen.getByRole("textbox", { name: "Write your message..." })).toBe(input);
});

it("never shows one account's support messages or draft to the next account", async () => {
  signIn(account(1, "alice"));
  mocks.threads[1] = thread([message(1, "Alice: my door code is 4471, deliver to 12 Rose St", 0)]);
  const { rerender } = render(<SupportChat />);
  await openChat();
  expect(screen.getByText(/door code is 4471/)).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Alice's unsent draft" } });

  signIn(null);
  rerender(<SupportChat />);
  const bobHistory = deferred<Paged<SupportMessage>>();
  mocks.threads[2] = () => bobHistory.promise;
  signIn(account(2, "bob"));
  rerender(<SupportChat />);
  if (screen.queryByRole("button", { name: "Help: open support chat" })) await openChat();
  await settle();

  expect(screen.queryByText(/door code is 4471/)).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");

  await act(async () => bobHistory.reject(new ApiError(503, { detail: "Service unavailable" })));
  await settle();
  expect(screen.getByText("Service unavailable")).toBeTruthy();
  expect(screen.queryByText(/door code is 4471/)).toBeNull();
});

it("ignores a history response that arrives after the account changed", async () => {
  const aliceHistory = deferred<Paged<SupportMessage>>();
  signIn(account(1, "alice"));
  mocks.threads[1] = () => aliceHistory.promise;
  const { rerender } = render(<SupportChat />);
  await openChat();

  mocks.threads[2] = thread([message(7, "Bob's own question", 3)]);
  signIn(account(2, "bob"));
  rerender(<SupportChat />);
  if (screen.queryByRole("button", { name: "Help: open support chat" })) await openChat();
  await settle();
  expect(screen.getByText("Bob's own question")).toBeTruthy();

  await act(async () =>
    aliceHistory.resolve({
      results: [message(1, "Alice's private history", 0)],
      next: null,
      count: 1,
    }),
  );
  await settle();
  expect(screen.queryByText("Alice's private history")).toBeNull();
  expect(screen.getByText("Bob's own question")).toBeTruthy();
});

it("shows the newest page, loads earlier messages, and keeps them through polls", async () => {
  const rows = Array.from({ length: 15 }, (_, i) =>
    message(i + 1, `message ${i + 1}`, i, i % 2 === 1),
  );
  signIn(account(1, "alice"));
  mocks.threads[1] = thread(rows);
  render(<SupportChat />);
  await openChat();

  expect(screen.getByText("message 15")).toBeTruthy();
  expect(screen.queryByText("message 3")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
  await settle();
  expect(mocks.fetchMyMessagesPage).toHaveBeenCalledWith(2);
  for (const n of [1, 2, 3]) expect(screen.getByText(`message ${n}`)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show earlier messages" })).toBeNull();

  rows.push(message(16, "a new reply", 20, true));
  await settle(ACCOUNT_POLL_INTERVAL_MS);
  expect(screen.getByText("a new reply")).toBeTruthy();
  expect(screen.getByText("message 1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show earlier messages" })).toBeNull();
});

it("catches up when more replies arrived than one page while the tab slept", async () => {
  const rows = [message(1, "my question", 0)];
  signIn(account(1, "alice"));
  mocks.threads[1] = thread(rows);
  render(<SupportChat />);
  await openChat();

  for (let i = 2; i <= 15; i++) rows.push(message(i, `reply ${i}`, i, true));
  await settle(ACCOUNT_POLL_INTERVAL_MS);

  expect(mocks.fetchMyMessagesPage).toHaveBeenCalledWith(2);
  for (let i = 2; i <= 15; i++) expect(screen.getByText(`reply ${i}`)).toBeTruthy();
  expect(screen.getByText("my question")).toBeTruthy();
});

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

it("gives the signed-out Telegram link readable contrast on the paper panel", async () => {
  signIn(null);
  render(<SupportChat />);
  await openChat();

  const link = screen.getByRole("link", { name: /Telegram/ });
  expect(link.getAttribute("href")).toBe("https://t.me/Bol_F");
  const color = link.className.match(/text-\[(#[0-9a-fA-F]{6})\]/)?.[1];
  expect(color).toBeDefined();
  const [light, dark] = [luminance("#faf8f3"), luminance(color!)].sort((a, b) => b - a);
  // WCAG 1.4.3 AA for 16px bold text.
  expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
});

it("opens from a link elsewhere on the page, such as the footer", async () => {
  signIn(null);
  render(<SupportChat />);
  expect(screen.queryByRole("link", { name: /Telegram/ })).toBeNull();

  let handled = false;
  act(() => {
    handled = openSupportChat();
  });
  await settle();

  expect(handled).toBe(true);
  expect(screen.getByRole("link", { name: /Telegram/ })).toBeTruthy();
  expect(screen.getByRole("button", { expanded: true, name: "Close support chat" })).toBeTruthy();
});

it("leaves the caller's fallback in charge where the widget is hidden", async () => {
  signIn(null);
  mocks.pathname = "/profile";
  render(<SupportChat />);

  let handled = true;
  act(() => {
    handled = openSupportChat();
  });

  expect(handled).toBe(false);
  expect(screen.queryByRole("button", { name: /support chat/ })).toBeNull();
});

it("polls on the shared account timer, pauses while the tab is hidden and stops on sign-out", async () => {
  const rows = [message(1, "my question", 0)];
  signIn(account(1, "alice"));
  mocks.threads[1] = thread(rows);
  const { rerender } = render(<SupportChat />);
  await openChat();
  const afterOpen = mocks.fetchMyMessagesPage.mock.calls.length;
  expect(afterOpen).toBeGreaterThan(0);

  await settle(ACCOUNT_POLL_INTERVAL_MS);
  expect(mocks.fetchMyMessagesPage.mock.calls.length).toBe(afterOpen + 1);

  setVisibility("hidden");
  rows.push(message(2, "reply while away", 5, true));
  await settle(ACCOUNT_POLL_INTERVAL_MS * 6);
  expect(mocks.fetchMyMessagesPage.mock.calls.length).toBe(afterOpen + 1);
  expect(screen.queryByText("reply while away")).toBeNull();

  setVisibility("visible");
  await settle(ACCOUNT_POLL_INTERVAL_MS);
  expect(screen.getByText("reply while away")).toBeTruthy();

  const beforeSignOut = mocks.fetchMyMessagesPage.mock.calls.length;
  signIn(null);
  rerender(<SupportChat />);
  await settle(ACCOUNT_POLL_INTERVAL_MS * 3);
  expect(mocks.fetchMyMessagesPage.mock.calls.length).toBe(beforeSignOut);
});

it.each([
  ["EN", "Help", "Help: open support chat", "Close", "Close support chat"],
  ["RU", "Помощь", "Помощь: открыть чат поддержки", "Закрыть", "Закрыть чат поддержки"],
  ["UZ", "Yordam", "Yordam chatini ochish", "Yopish", "Yordam chatini yopish"],
] as const)(
  "labels the %s help button in sentence case, in that language",
  async (language, help, openName, close, closeName) => {
    signIn(null, language);
    render(<SupportChat />);
    const toggle = screen.getByRole("button", { expanded: false, name: openName });
    expect(toggle.textContent).toBe(help);
    expect(toggle.className.split(/\s+/)).not.toContain("uppercase");
    // Label in name (WCAG 2.5.3): what the button says is part of what it is called.
    expect(openName.toLowerCase()).toContain(help.toLowerCase());

    fireEvent.click(toggle);
    await settle();
    expect(screen.getByRole("button", { expanded: true, name: closeName }).textContent).toBe(close);
    expect(closeName.toLowerCase()).toContain(close.toLowerCase());
    // The panel's own close button is named in the same language.
    expect(screen.getAllByRole("button", { name: closeName })).toHaveLength(2);
    const badge = screen.getByRole("heading", { level: 2 }).querySelector("span");
    expect(badge?.textContent).toBe(help);
    expect(badge?.className.split(/\s+/)).not.toContain("uppercase");
  },
);

it("opens from the footer with the keyboard, focuses the chat and gives focus back on Escape", async () => {
  signIn(account(1, "alice"));
  mocks.threads[1] = thread([message(1, "my question", 0)]);
  render(
    <>
      <Footer />
      <SupportChat />
    </>,
  );
  const footerChat = screen.getByRole("button", { name: "Chat with support" });
  footerChat.focus();
  fireEvent.click(footerChat);
  await settle();

  expect(screen.getByRole("button", { expanded: true, name: "Close support chat" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("textbox"));

  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await settle();
  expect(
    screen.getByRole("button", { expanded: false, name: "Help: open support chat" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(footerChat);
});

it("focuses the panel for a guest, who has no message box", async () => {
  signIn(null);
  render(
    <>
      <Footer />
      <SupportChat />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Chat with support" }));
  await settle();

  const panel = screen.getByRole("region", { name: /Support service/ });
  expect(document.activeElement).toBe(panel);
  expect(within(panel).getByRole("link", { name: /Telegram/ })).toBeTruthy();
});

it.each([
  ["EN", "Help: open support chat", /^1 Dec, \d{2}:\d{2}$/],
  ["RU", "Помощь: открыть чат поддержки", /^1 дек\., \d{2}:\d{2}$/],
  ["UZ", "Yordam chatini ochish", /^1-dek, \d{2}:\d{2}$/],
])("dates messages and replies in the %s interface language", async (language, open, date) => {
  signIn(account(1, "alice"), language);
  mocks.threads[1] = thread([
    {
      ...message(1, "Where is my order?", 0),
      admin_reply: "On its way.",
      replied_at: "2026-12-01T09:30:00Z",
    },
  ]);
  render(<SupportChat />);
  fireEvent.click(screen.getByRole("button", { name: open }));
  await settle();

  const question = screen.getByText("Where is my order?").parentElement!;
  const reply = screen.getByText("On its way.").parentElement!;
  expect(question.lastElementChild?.textContent).toMatch(date);
  expect(reply.lastElementChild?.textContent).toMatch(date);
});

it.each([
  [
    "EN",
    "Help: open support chat",
    "Support chat isn't available right now. Check your connection and try again.",
  ],
  [
    "RU",
    "Помощь: открыть чат поддержки",
    "Чат поддержки сейчас недоступен. Проверьте интернет и попробуйте ещё раз.",
  ],
  [
    "UZ",
    "Yordam chatini ochish",
    "Yordam chati hozir ishlamayapti. Internet aloqasini tekshirib, qayta urinib ko‘ring.",
  ],
])(
  "tells a %s customer the chat is unreachable in words they can act on",
  async (language, open, notice) => {
    signIn(account(1, "alice"), language);
    mocks.threads[1] = async () => {
      throw new OfflineError();
    };
    render(<SupportChat />);
    fireEvent.click(screen.getByRole("button", { name: open }));
    await settle();

    expect(screen.getByText(notice)).toBeTruthy();
    // Shoppers never see the developer wording of the network error.
    expect(screen.queryByText(/backend|бэкенд/i)).toBeNull();
  },
);
