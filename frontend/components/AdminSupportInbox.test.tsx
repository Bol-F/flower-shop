// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, type AdminSupportMessage, type Paged } from "@/lib/api";
import AdminSupportInbox from "./AdminSupportInbox";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  rows: [] as AdminSupportMessage[],
  fetchAdminMessagesPage: vi.fn(),
  fetchAdminSupportMessages: vi.fn(),
  sendAdminSupportMessage: vi.fn(),
  markSupportMessageRead: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchAdminMessagesPage: mocks.fetchAdminMessagesPage,
  fetchAdminSupportMessages: mocks.fetchAdminSupportMessages,
  sendAdminSupportMessage: mocks.sendAdminSupportMessage,
  markSupportMessageRead: mocks.markSupportMessageRead,
}));

const PAGE_SIZE = 12;
let nextId = 1000;

function at(minute: number) {
  return new Date(Date.UTC(2026, 11, 1, 9, 0) + minute * 60_000).toISOString();
}

function message(
  id: number,
  email: string,
  body: string,
  minute: number,
  extra: Partial<AdminSupportMessage> = {},
): AdminSupportMessage {
  return {
    id,
    subject: "Help",
    body,
    is_from_admin: false,
    admin_reply: null,
    replied_at: null,
    created_at: at(minute),
    user_email: email,
    user_username: email.split("@")[0],
    is_read: false,
    ...extra,
  };
}

function newestFirst(rows: AdminSupportMessage[]) {
  return [...rows].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || b.id - a.id,
  );
}

/** The staff list endpoint: newest first, DRF page-number pagination, filters. */
function serveAdminPage(
  params: { page?: number; isRead?: boolean; userEmail?: string } = {},
): Paged<AdminSupportMessage> {
  let rows = newestFirst(mocks.rows);
  if (params.isRead !== undefined) rows = rows.filter((row) => row.is_read === params.isRead);
  if (params.userEmail) rows = rows.filter((row) => row.user_email === params.userEmail);
  const page = params.page ?? 1;
  const start = (page - 1) * PAGE_SIZE;
  if (page > 1 && start >= rows.length) throw new ApiError(404, { detail: "Invalid page." });
  return {
    results: rows.slice(start, start + PAGE_SIZE).map((row) => ({ ...row })),
    next: start + PAGE_SIZE < rows.length ? `http://api.test/?page=${page + 1}` : null,
    count: rows.length,
  };
}

function staff(id: number) {
  return { id, username: `staff${id}`, email: `staff${id}@example.test`, is_staff: true };
}

/** Run due timers, then let the chained API promises and React updates finish. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
}

function pane() {
  return screen.getByRole("heading", { level: 2 }).textContent;
}

function replyBox() {
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

function chatButton(name: string) {
  return screen
    .getAllByRole("button")
    .find((button) => button.textContent?.includes(name) && button.closest("aside"))!;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  nextId = 1000;
  mocks.rows = [];
  mocks.store = {
    user: staff(1),
    hydrated: true,
    language: "EN",
    setUser: vi.fn(),
    setName: vi.fn(),
  };
  mocks.fetchAdminMessagesPage.mockImplementation(async (params) => serveAdminPage(params));
  // The pre-fix inbox read one page of 100; served too so these tests describe behaviour.
  mocks.fetchAdminSupportMessages.mockImplementation(async () =>
    newestFirst(mocks.rows)
      .slice(0, 100)
      .map((row) => ({ ...row })),
  );
  mocks.markSupportMessageRead.mockImplementation(async (id: number) => {
    const row = mocks.rows.find((item) => item.id === id)!;
    row.is_read = true;
    return { ...row };
  });
  mocks.sendAdminSupportMessage.mockImplementation(async (id: number, body: string) => {
    const target = mocks.rows.find((item) => item.id === id)!;
    const reply = message(nextId++, target.user_email, body, 500, {
      is_from_admin: true,
      is_read: true,
      user_username: target.user_username,
    });
    mocks.rows.push(reply);
    return { ...reply };
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("keeps the draft when leaving a conversation and ignores Enter during composition", async () => {
  mocks.rows = [message(11, "alice@example.test", "Hello", 0)];
  render(<AdminSupportInbox />);
  await settle();
  fireEvent.click(chatButton("alice"));
  fireEvent.change(replyBox(), { target: { value: "Still composing" } });
  fireEvent.keyDown(replyBox(), { key: "Enter", isComposing: true });
  expect(mocks.sendAdminSupportMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Support chats" }));
  fireEvent.click(chatButton("alice"));
  await settle();
  expect(replyBox().value).toBe("Still composing");
});

it("keeps a draft on the auto-selected customer when a poll brings a newer chat", async () => {
  mocks.rows = [message(11, "alice@example.test", "Where is order 55?", 0)];
  render(<AdminSupportInbox />);
  await settle();
  expect(pane()).toBe("alice");

  const draft = "Alice, your order 55 to Chilonzor 7 ships at 5pm";
  fireEvent.change(replyBox(), { target: { value: draft } });

  mocks.rows.push(message(22, "bob@example.test", "Hello?", 5));
  await settle(7000);

  expect(chatButton("bob")).toBeTruthy();
  expect(pane()).toBe("alice");
  expect(screen.getByText(/Replying to/).textContent).toContain("alice@example.test");
  expect(replyBox().value).toBe(draft);

  fireEvent.keyDown(replyBox(), { key: "Enter" });
  await settle();

  expect(mocks.sendAdminSupportMessage).toHaveBeenCalledTimes(1);
  expect(mocks.sendAdminSupportMessage).toHaveBeenCalledWith(11, draft);
  expect(replyBox().value).toBe("");
});

it("keeps the selected chat and its recipient after it drops out of the newest messages", async () => {
  mocks.rows = [
    message(11, "alice@example.test", "First question", 0),
    message(12, "carol@example.test", "Carol needs help", 1),
  ];
  render(<AdminSupportInbox />);
  await settle();

  fireEvent.click(chatButton("alice"));
  await settle();
  fireEvent.click(chatButton("carol"));
  await settle();
  expect(pane()).toBe("carol");
  fireEvent.change(replyBox(), { target: { value: "to carol" } });

  // A busy customer pushes Carol's (now read) chat far beyond the newest pages.
  for (let i = 0; i < 101; i++) {
    mocks.rows.push(message(100 + i, "dave@example.test", `dave ${i}`, 10 + i, { is_read: true }));
  }
  await settle(7000);

  expect(pane()).toBe("carol");
  // Still listed and still shown in the open thread.
  expect(screen.getAllByText("Carol needs help")).toHaveLength(2);
  fireEvent.keyDown(replyBox(), { key: "Enter" });
  await settle();
  expect(mocks.sendAdminSupportMessage).toHaveBeenCalledWith(12, "to carol");
});

it("keeps each draft with its own customer when staff switch chats", async () => {
  mocks.rows = [
    message(11, "alice@example.test", "Alice question", 0),
    message(12, "carol@example.test", "Carol question", 1),
  ];
  render(<AdminSupportInbox />);
  await settle();
  expect(pane()).toBe("carol");

  fireEvent.change(replyBox(), { target: { value: "Carol only: gate code 4471" } });
  fireEvent.click(chatButton("alice"));
  await settle();

  expect(pane()).toBe("alice");
  expect(replyBox().value).toBe("");
  expect(chatButton("carol").textContent).toContain("Draft: Carol only: gate code 4471");

  fireEvent.click(chatButton("carol"));
  await settle();
  expect(replyBox().value).toBe("Carol only: gate code 4471");
  fireEvent.keyDown(replyBox(), { key: "Enter" });
  await settle();
  expect(mocks.sendAdminSupportMessage).toHaveBeenCalledWith(12, "Carol only: gate code 4471");
});

it("lists an unread customer even when newer traffic fills the newest pages", async () => {
  mocks.rows = [message(1, "waiting@example.test", "Where is my order?", 0)];
  for (let i = 0; i < 101; i++) {
    mocks.rows.push(message(10 + i, "busy@example.test", `busy ${i}`, 1 + i, { is_read: true }));
  }
  render(<AdminSupportInbox />);
  await settle();

  const waiting = chatButton("waiting");
  expect(waiting).toBeTruthy();
  expect(waiting.textContent).toContain("Where is my order?");
  expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledWith({ isRead: false, page: 1 });
});

it("loads older chats on request and keeps them through later polls", async () => {
  for (let i = 0; i < 15; i++) {
    mocks.rows.push(
      message(10 + i, `customer${i}@example.test`, `question ${i}`, i, { is_read: true }),
    );
  }
  render(<AdminSupportInbox />);
  await settle();
  expect(screen.queryByText("question 0")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Load older chats" }));
  await settle();
  expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledWith({ page: 2 });
  expect(screen.getByText("question 0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load older chats" })).toBeNull();

  await settle(7000);
  expect(screen.getByText("question 0")).toBeTruthy();
});

it("shows earlier messages of the open customer from their own thread", async () => {
  for (let i = 0; i < 15; i++) {
    mocks.rows.push(message(10 + i, "alice@example.test", `alice ${i}`, i, { is_read: true }));
  }
  render(<AdminSupportInbox />);
  await settle();
  expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledWith({ userEmail: "alice@example.test" });
  expect(screen.queryByText("alice 0")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
  await settle();
  expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledWith({
    page: 2,
    userEmail: "alice@example.test",
  });
  expect(screen.getByText("alice 0")).toBeTruthy();
});

it("does not mark the auto-selected chat read, only a chat staff open", async () => {
  mocks.rows = [
    message(11, "alice@example.test", "Alice question", 0),
    message(12, "carol@example.test", "Carol question", 1),
  ];
  render(<AdminSupportInbox />);
  await settle();
  expect(pane()).toBe("carol");
  expect(mocks.markSupportMessageRead).not.toHaveBeenCalled();

  fireEvent.click(chatButton("alice"));
  await settle();
  expect(mocks.markSupportMessageRead).toHaveBeenCalledWith(11);
  expect(mocks.markSupportMessageRead).toHaveBeenCalledTimes(1);
});

it("keeps an opened chat read while the server is still saving it", async () => {
  mocks.rows = [message(11, "alice@example.test", "Alice question", 0)];
  let finishSave!: () => void;
  mocks.markSupportMessageRead.mockImplementation(
    (id: number) =>
      new Promise((resolve) => {
        finishSave = () => {
          const row = mocks.rows.find((item) => item.id === id)!;
          row.is_read = true;
          resolve({ ...row });
        };
      }),
  );
  render(<AdminSupportInbox />);
  await settle();
  expect(chatButton("alice").textContent).toContain("1 unread");

  fireEvent.click(chatButton("alice"));
  await settle();
  expect(chatButton("alice").textContent).not.toContain("unread");

  // The server still lists it as unread until the PATCH lands.
  await settle(7000);
  expect(chatButton("alice").textContent).not.toContain("unread");

  await act(async () => finishSave());
  await settle(7000);
  expect(chatButton("alice").textContent).not.toContain("unread");
});

it("clears unread badges that were read elsewhere, even outside the newest page", async () => {
  mocks.rows = [message(1, "waiting@example.test", "Where is my order?", 0)];
  for (let i = 0; i < 20; i++) {
    mocks.rows.push(message(10 + i, "busy@example.test", `busy ${i}`, 1 + i, { is_read: true }));
  }
  render(<AdminSupportInbox />);
  await settle();
  expect(chatButton("waiting").textContent).toContain("1 unread");

  // Another staff member answers it from a different tab.
  mocks.rows[0].is_read = true;
  await settle(7000);
  expect(chatButton("waiting").textContent).not.toContain("unread");
});

it("drops drafts when another staff account signs in on the same tab", async () => {
  mocks.rows = [message(11, "alice@example.test", "Alice question", 0)];
  const { rerender } = render(<AdminSupportInbox />);
  await settle();
  fireEvent.change(replyBox(), { target: { value: "draft by staff 1" } });

  mocks.store = { ...mocks.store, user: staff(2) };
  rerender(<AdminSupportInbox />);
  await settle();

  expect(pane()).toBe("alice");
  expect(replyBox().value).toBe("");
});
