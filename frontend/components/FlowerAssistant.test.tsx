// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FlowerAssistant from "./FlowerAssistant";
import { askFlowerAdvice, fetchAssistantCapabilities } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  askFlowerAdvice: vi.fn(),
  fetchAssistantCapabilities: vi.fn(),
}));
const store = vi.hoisted(() => ({
  user: { id: 1 } as { id: number } | null,
  hydrated: true,
  language: "EN" as "EN" | "RU" | "UZ",
}));
vi.mock("@/lib/store", () => ({ useStore: () => store }));

beforeEach(() => {
  vi.resetAllMocks();
  store.user = { id: 1 };
  store.language = "EN";
});
afterEach(cleanup);

it("does not offer AI requests when credentials are not configured", async () => {
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: false,
    web_search_enabled: false,
  });
  render(<FlowerAssistant />);
  expect(await screen.findByText(/flower helper is not available yet/i)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(askFlowerAdvice).not.toHaveBeenCalled();
});

it("keeps web search opt-in and displays advice as text, not HTML", async () => {
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: true,
    web_search_enabled: true,
  });
  vi.mocked(askFlowerAdvice).mockResolvedValue({
    answer: '<img src="x" onerror="alert(1)">',
    sources: [{ title: "Unsafe", url: "javascript:alert(1)" }],
  });
  render(<FlowerAssistant />);
  const input = await screen.findByRole("textbox", { name: "Your question" });
  fireEvent.change(input, { target: { value: "  Birthday roses?  " } });
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Ask the flower helper" }));
  await waitFor(() =>
    expect(askFlowerAdvice).toHaveBeenCalledWith({
      message: "Birthday roses?",
      language: "EN",
      use_web_search: false,
    }),
  );
  expect(await screen.findByText('<img src="x" onerror="alert(1)">')).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.queryByRole("link", { name: "Unsafe" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Ask the flower helper" }));
  await waitFor(() =>
    expect(askFlowerAdvice).toHaveBeenLastCalledWith({
      message: "Birthday roses?",
      language: "EN",
      use_web_search: true,
    }),
  );
});

it("recovers from a failed advice request without losing the question", async () => {
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: true,
    web_search_enabled: false,
  });
  vi.mocked(askFlowerAdvice)
    .mockRejectedValueOnce(new Error("private-provider-details"))
    .mockResolvedValueOnce({ answer: "Try roses.", sources: [] });
  render(<FlowerAssistant />);
  const input = await screen.findByRole("textbox", { name: "Your question" });
  fireEvent.change(input, { target: { value: "Roses?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask the flower helper" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "We couldn't get flower advice. Please try again, or contact support.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask the flower helper" }));
  expect(await screen.findByText("Try roses.")).toBeTruthy();
  expect((input as HTMLTextAreaElement).value).toBe("Roses?");
});

it.each([
  [
    "RU",
    {
      title: "Поможем выбрать цветы",
      question: "Ваш вопрос",
      ask: "Спросить помощника",
      search: "Искать советы по уходу в интернете",
      privacy: "Не указывайте личные и платёжные данные.",
      failed: "Не удалось получить совет. Попробуйте снова или обратитесь в поддержку.",
    },
  ],
  [
    "UZ",
    {
      title: "Gul tanlashda yordam",
      question: "Savolingiz",
      ask: "Yordamchidan so‘rash",
      search: "Gul parvarishi bo‘yicha internetdan izlash",
      privacy: "Savolingiz va ochiq katalog Google’ga yuboriladi.",
      failed: "Maslahat olinmadi. Qayta urinib ko‘ring yoki yordam xizmatiga murojaat qiling.",
    },
  ],
] as const)("asks for advice in %s and sends that language", async (language, words) => {
  store.language = language;
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: true,
    web_search_enabled: true,
  });
  vi.mocked(askFlowerAdvice).mockRejectedValue(new Error("private-provider-details"));
  render(<FlowerAssistant />);

  expect(await screen.findByRole("heading", { level: 1 })).toHaveProperty(
    "textContent",
    words.title,
  );
  const input = await screen.findByRole("textbox", { name: words.question });
  expect(screen.getByRole("checkbox", { name: words.search })).toBeTruthy();
  expect(screen.getByText(new RegExp(words.privacy))).toBeTruthy();
  fireEvent.change(input, { target: { value: "Roses?" } });
  fireEvent.click(screen.getByRole("button", { name: words.ask }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", words.failed);
  expect(askFlowerAdvice).toHaveBeenCalledWith({
    message: "Roses?",
    language,
    use_web_search: false,
  });
});

it.each([
  ["RU", "Помощник пока недоступен. Наша поддержка поможет выбрать букет.", "Проверить снова"],
  [
    "UZ",
    "Yordamchi hali ishlamayapti. Yordam xizmatimiz guldasta tanlashda yordam beradi.",
    "Qayta tekshirish",
  ],
] as const)("points to support in %s while the helper is off", async (language, text, retry) => {
  store.language = language;
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: false,
    web_search_enabled: false,
  });
  render(<FlowerAssistant />);
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.getByRole("button", { name: retry })).toBeTruthy();
});

it("writes Uzbek suffixes after brand names with the tutuq belgisi, not an ASCII apostrophe", async () => {
  store.language = "UZ";
  vi.mocked(fetchAssistantCapabilities).mockResolvedValue({
    enabled: true,
    web_search_enabled: true,
  });
  const { container } = render(<FlowerAssistant />);
  await screen.findByRole("textbox");
  expect(container.textContent).toContain("Tavily’ga");
  expect(container.textContent).not.toMatch(/[A-Za-z]'[a-z]/);
});
