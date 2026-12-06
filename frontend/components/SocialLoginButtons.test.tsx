// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Language } from "@/lib/types";
import SocialLoginButtons from "./SocialLoginButtons";

const fetchOAuthProviders = vi.fn();
const beginOAuthSignIn = vi.fn();
const store = vi.hoisted(() => ({ language: "EN" as Language }));

vi.mock("@/lib/store", () => ({ useStore: () => store }));

vi.mock("@/lib/api", () => ({
  fetchOAuthProviders: () => fetchOAuthProviders(),
  beginOAuthSignIn: (provider: string, next: string) => beginOAuthSignIn(provider, next),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("SocialLoginButtons", () => {
  afterEach(cleanup);

  beforeEach(() => {
    fetchOAuthProviders.mockReset();
    beginOAuthSignIn.mockReset();
    store.language = "EN";
    fetchOAuthProviders.mockResolvedValue([
      { id: "google", enabled: true },
      { id: "github", enabled: true },
      { id: "microsoft", enabled: false },
    ]);
  });

  it("shows only the providers the shop has configured", async () => {
    render(<SocialLoginButtons onNavigate={() => undefined} />);

    expect(await screen.findByRole("button", { name: /continue with google/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /continue with github/i })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /microsoft/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/not configured/i)).not.toBeInTheDocument();
    expect(screen.getByText(/or use email/i)).toBeInTheDocument();
  });

  it("renders nothing, not even the divider, when no provider is configured", async () => {
    fetchOAuthProviders.mockResolvedValue([
      { id: "google", enabled: false },
      { id: "github", enabled: false },
      { id: "microsoft", enabled: false },
    ]);
    const { container } = render(<SocialLoginButtons onNavigate={() => undefined} />);

    await waitFor(() => expect(fetchOAuthProviders).toHaveBeenCalled());
    await act(async () => undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while provider discovery is pending", async () => {
    const discovery = deferred<Array<{ id: string; enabled: boolean }>>();
    fetchOAuthProviders.mockReturnValue(discovery.promise);
    const { container } = render(<SocialLoginButtons onNavigate={() => undefined} />);

    expect(container).toBeEmptyDOMElement();
    discovery.resolve([{ id: "github", enabled: true }]);
    expect(await screen.findByRole("button", { name: /continue with github/i })).toBeEnabled();
  });

  it("starts the selected provider flow once", async () => {
    const onNavigate = vi.fn();
    render(<SocialLoginButtons onNavigate={onNavigate} />);
    fireEvent.click(await screen.findByRole("button", { name: /continue with github/i }));
    expect(onNavigate).toHaveBeenCalledWith("github");
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: /opening provider/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeDisabled();
  });

  it("starts sign-in through the browser-bound OAuth flow by default", async () => {
    beginOAuthSignIn.mockReturnValue(new Promise(() => undefined));
    render(<SocialLoginButtons />);

    fireEvent.click(await screen.findByRole("button", { name: /continue with google/i }));

    expect(beginOAuthSignIn).toHaveBeenCalledWith("google", "/profile");
    expect(screen.getByRole("button", { name: /opening provider/i })).toBeDisabled();
  });

  it("explains a sign-in that could not start and lets the shopper try again", async () => {
    beginOAuthSignIn.mockRejectedValueOnce(
      new Error("Your browser blocked the storage secure sign-in needs."),
    );
    render(<SocialLoginButtons />);

    fireEvent.click(await screen.findByRole("button", { name: /continue with google/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your browser blocked the storage secure sign-in needs.",
    );
    expect(screen.getByRole("button", { name: /continue with google/i })).toBeEnabled();
  });

  it("re-enables the buttons when the page is restored from the back/forward cache", async () => {
    render(<SocialLoginButtons onNavigate={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: /continue with github/i }));
    expect(screen.getByRole("button", { name: /opening provider/i })).toBeDisabled();

    act(() => {
      const restored = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(restored, "persisted", { value: true });
      window.dispatchEvent(restored);
    });

    expect(screen.getByRole("button", { name: /continue with github/i })).toBeEnabled();
  });

  it("reports a discovery outage without listing providers and can retry", async () => {
    fetchOAuthProviders.mockRejectedValueOnce(new Error("offline"));
    render(<SocialLoginButtons onNavigate={() => undefined} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't check social sign-in right now.",
    );
    expect(screen.queryByRole("button", { name: /continue with/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(fetchOAuthProviders).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /continue with google/i })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["RU", "Войти через Google", "или по электронной почте", "Открываем страницу входа…"],
    ["UZ", "Google orqali kirish", "yoki elektron pochta orqali", "Kirish sahifasi ochilmoqda…"],
  ] as const)("offers the providers in %s", async (language, google, divider, opening) => {
    store.language = language;
    render(<SocialLoginButtons onNavigate={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: google }));
    expect(screen.getByText(divider)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: opening })).toBeDisabled();
    expect(screen.queryByText(/continue with|or use email/i)).not.toBeInTheDocument();
  });

  it.each([
    ["RU", "Не удалось начать вход. Попробуйте ещё раз."],
    ["UZ", "Kirishni boshlab bo‘lmadi. Qayta urinib ko‘ring."],
  ] as const)("words a sign-in that could not start in %s", async (language, message) => {
    store.language = language;
    render(
      <SocialLoginButtons
        onNavigate={() => {
          throw "not an Error";
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Google/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it.each([
    ["RU", "Сейчас не удаётся проверить вход через другие сервисы.", "Повторить"],
    ["UZ", "Hozir boshqa xizmatlar orqali kirishni tekshirib bo‘lmadi.", "Qayta urinish"],
  ] as const)("reports a discovery outage in %s", async (language, message, retry) => {
    store.language = language;
    fetchOAuthProviders.mockRejectedValueOnce(new Error("offline"));
    render(<SocialLoginButtons onNavigate={() => undefined} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: retry })).toBeVisible();
  });
});
