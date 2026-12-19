// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineError, type AdminSupportMessage, type Paged } from "@/lib/api";
import AdminSupportInbox from "./AdminSupportInbox";
import { staffEnglishLeftovers } from "./staff/staffCopyLeftovers";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchAdminMessagesPage: vi.fn(),
  sendAdminSupportMessage: vi.fn(),
  markSupportMessageRead: vi.fn(),
  login: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchAdminMessagesPage: mocks.fetchAdminMessagesPage,
  sendAdminSupportMessage: mocks.sendAdminSupportMessage,
  markSupportMessageRead: mocks.markSupportMessageRead,
  login: mocks.login,
}));

function message(
  id: number,
  username: string,
  body: string,
  createdAt: string,
  extra: Partial<AdminSupportMessage> = {},
): AdminSupportMessage {
  return {
    id,
    subject: "",
    body,
    is_from_admin: false,
    admin_reply: null,
    replied_at: null,
    created_at: createdAt,
    user_email: `${username}@example.test`,
    user_username: username,
    is_read: false,
    ...extra,
  };
}

/** Alice waits for an answer; Bob's question was read earlier. */
const rows = [
  message(2, "alice", "Где мой заказ?", "2026-12-05T10:02:00Z"),
  message(1, "bob", "Спасибо!", "2026-12-04T09:00:00Z", { is_read: true }),
];

/** The staff list endpoint for `rows`, with `count` as the server's total. */
function serve(count = rows.length) {
  return async (params: { isRead?: boolean; userEmail?: string } = {}) => {
    let results = rows;
    if (params.isRead !== undefined)
      results = results.filter((row) => row.is_read === params.isRead);
    if (params.userEmail) results = results.filter((row) => row.user_email === params.userEmail);
    const all = params.isRead === undefined && !params.userEmail;
    return {
      results: results.map((row) => ({ ...row })),
      next: all && count > rows.length ? "http://api.test/?page=2" : null,
      count: all ? count : results.length,
    } satisfies Paged<AdminSupportMessage>;
  };
}

function staffStore(language: "RU" | "UZ") {
  return {
    user: { id: 1, username: "staff1", email: "staff1@example.test", is_staff: true },
    hydrated: true,
    language,
    setUser: vi.fn(),
    setName: vi.fn(),
  };
}

function chatButton(name: string) {
  return screen
    .getAllByRole("button")
    .find((button) => button.textContent?.includes(name) && button.closest("aside"))!;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fetchAdminMessagesPage.mockImplementation(serve());
  mocks.markSupportMessageRead.mockImplementation(async (id: number) => ({
    ...rows.find((row) => row.id === id)!,
    is_read: true,
  }));
});

afterEach(() => {
  cleanup();
});

describe("support inbox in Russian", () => {
  beforeEach(() => {
    mocks.store = staffStore("RU");
  });

  it("lists chats, counts and the reply form in Russian", async () => {
    render(<AdminSupportInbox />);

    expect(await screen.findByRole("heading", { level: 2, name: "alice" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Чаты поддержки" })).toBeInTheDocument();
    expect(screen.getByText("Админ")).toBeInTheDocument();
    expect(screen.getByText("2 чата · 2 сообщения")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Обновить" })).toBeInTheDocument();
    expect(chatButton("alice")).toHaveTextContent("1 непрочитанное");
    expect(chatButton("bob")).not.toHaveTextContent("непрочитан");
    // The time of the last message, with a Russian month name.
    expect(chatButton("alice")).toHaveTextContent(/5 дек/);
    expect(chatButton("bob")).toHaveTextContent(/4 дек/);

    expect(document.getElementById("support-reply-recipient")).toHaveTextContent(
      "Кому: alice · alice@example.test",
    );
    const reply = screen.getByRole("textbox", { name: "Ответ покупателю alice" });
    expect(reply).toHaveAttribute("placeholder", "Сообщение покупателю alice");
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
    expect(staffEnglishLeftovers("RU")).toEqual([]);
  });

  it("explains a failed reply in Russian", async () => {
    mocks.sendAdminSupportMessage.mockRejectedValue(new ApiError(500, {}));
    render(<AdminSupportInbox />);

    const reply = await screen.findByRole("textbox", { name: "Ответ покупателю alice" });
    fireEvent.change(reply, { target: { value: "Уже в пути." } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(await screen.findByText("Не удалось отправить ответ.")).toBeInTheDocument();
    expect(mocks.sendAdminSupportMessage).toHaveBeenCalledWith(2, "Уже в пути.");
  });

  it("offers older chats and counts every message on the server", async () => {
    mocks.fetchAdminMessagesPage.mockImplementation(serve(21));
    render(<AdminSupportInbox />);

    expect(
      await screen.findByRole("button", { name: "Загрузить более ранние чаты" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 чата · 21 сообщение")).toBeInTheDocument();
  });

  it("says there are no messages and that the server is down, then follows a switch to Uzbek", async () => {
    mocks.fetchAdminMessagesPage.mockRejectedValue(new OfflineError());
    const { rerender } = render(<AdminSupportInbox />);

    expect(await screen.findByText("Сервер недоступен.")).toBeInTheDocument();
    expect(screen.getByText("Обращений пока нет")).toBeInTheDocument();
    expect(screen.getByText("0 чатов · 0 сообщений")).toBeInTheDocument();
    expect(screen.getByText("Выберите чат, чтобы ответить.")).toBeInTheDocument();

    mocks.store = staffStore("UZ");
    rerender(<AdminSupportInbox />);
    expect(screen.getByText("Server bilan aloqa yo‘q.")).toBeInTheDocument();
    expect(screen.getByText("Hozircha murojaatlar yo‘q")).toBeInTheDocument();
  });
});

describe("support inbox in Uzbek", () => {
  beforeEach(() => {
    mocks.store = staffStore("UZ");
  });

  it("lists chats, counts and the reply form in Uzbek", async () => {
    render(<AdminSupportInbox />);

    expect(await screen.findByRole("heading", { level: 2, name: "alice" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Yordam chatlari" })).toBeInTheDocument();
    expect(screen.getByText("2 ta chat · 2 ta xabar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yangilash" })).toBeInTheDocument();
    expect(chatButton("alice")).toHaveTextContent("1 ta o‘qilmagan");
    expect(chatButton("alice")).toHaveTextContent(/5-dek/);
    expect(document.getElementById("support-reply-recipient")).toHaveTextContent(
      "Kimga: alice · alice@example.test",
    );
    const reply = screen.getByRole("textbox", { name: "alice uchun javob" });
    expect(reply).toHaveAttribute("placeholder", "alice uchun xabar");
    expect(screen.getByRole("button", { name: "Yuborish" })).toBeDisabled();
    expect(staffEnglishLeftovers("UZ")).toEqual([]);
  });

  it("asks a signed-out visitor to sign in, in Uzbek", async () => {
    mocks.store = { ...staffStore("UZ"), user: null };
    mocks.login.mockRejectedValueOnce(new ApiError(401, {}));
    render(<AdminSupportInbox />);

    expect(screen.getByRole("heading", { level: 1, name: "Yordam chatlari" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Xaridorlarning yordam chatlariga javob berish uchun xodim akkaunti bilan kiring.",
      ),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "staff@example.test" } });
    fireEvent.change(screen.getByLabelText("Parol"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Yordam chatlarini ochish" }));
    expect(await screen.findByText("Tizimga kirib bo‘lmadi.")).toBeInTheDocument();

    // A customer account signs in but may not read support chats.
    mocks.login.mockResolvedValueOnce({ id: 5, username: "buyer", is_staff: false });
    fireEvent.click(screen.getByRole("button", { name: "Yordam chatlarini ochish" }));
    expect(await screen.findByText("Bu akkauntda xodim huquqlari yo‘q.")).toBeInTheDocument();
    await waitFor(() => expect(mocks.store.setName).toHaveBeenCalledWith("buyer"));
    expect(staffEnglishLeftovers("UZ")).toEqual([]);
  });

  it("tells a customer account the chats are for staff only, in Uzbek", () => {
    mocks.store = {
      ...staffStore("UZ"),
      user: { id: 5, username: "buyer", email: "buyer@example.test", is_staff: false },
    };
    render(<AdminSupportInbox />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Faqat xodimlar uchun" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Siz akkauntga kirdingiz, lekin unda xaridorlarning yordam chatlarini ko‘rishga ruxsat yo‘q.",
      ),
    ).toBeInTheDocument();
  });
});
