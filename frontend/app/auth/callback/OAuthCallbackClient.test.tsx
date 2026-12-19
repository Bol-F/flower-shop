// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineError, setRequestLanguage } from "@/lib/api";
import { copy } from "@/lib/i18n";
import type { Language } from "@/lib/types";
import OAuthCallbackClient from "./OAuthCallbackClient";
import OAuthCallbackPage from "./page";

const mocks = vi.hoisted(() => {
  const replace = vi.fn();
  return {
    hydrated: true,
    language: "EN" as Language,
    completeOAuth: vi.fn(),
    completeOAuthLink: vi.fn(),
    replace,
    router: { replace },
    setName: vi.fn(),
    setUser: vi.fn(),
    showToast: vi.fn(),
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    hydrated: mocks.hydrated,
    language: mocks.language,
    setUser: mocks.setUser,
    setName: mocks.setName,
    showToast: mocks.showToast,
  }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  completeOAuth: mocks.completeOAuth,
  completeOAuthLink: mocks.completeOAuthLink,
}));

const user = {
  id: 7,
  username: "Petal Friend",
  email: "friend@example.com",
};

const defaultProps: ComponentProps<typeof OAuthCallbackClient> = {
  error: "",
  flow: "",
};
const verifiersKey = "bloompetal:oauth-verifiers:v1";
const challenge = "c".repeat(43);

/** Record that this tab started the sign-in identified by `challenge`. */
function startedSignIn(clientChallenge = challenge) {
  sessionStorage.setItem(
    verifiersKey,
    JSON.stringify({ [clientChallenge]: { verifier: "v".repeat(43), createdAt: Date.now() } }),
  );
}

function renderCallback(overrides: Partial<ComponentProps<typeof OAuthCallbackClient>> = {}) {
  return render(<OAuthCallbackClient {...defaultProps} {...overrides} />);
}

describe("OAuthCallbackClient", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/auth/callback");
    sessionStorage.clear();
    startedSignIn();
    vi.clearAllMocks();
    mocks.hydrated = true;
    mocks.language = "EN";
    mocks.completeOAuth.mockResolvedValue(user);
    mocks.completeOAuthLink.mockResolvedValue(user);
  });

  afterEach(() => {
    cleanup();
    setRequestLanguage(null);
    vi.restoreAllMocks();
  });

  it("shows a safe cancellation error and a retry link", () => {
    renderCallback({ error: "cancelled" });
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(screen.getByRole("link", { name: /return to sign in/i })).toHaveAttribute(
      "href",
      "/profile?mode=login",
    );
  });

  it("never renders error text supplied in the callback URL", async () => {
    const injected = "Your account is locked. Verify your card by calling +998 00 000 00 00.";
    render(
      await OAuthCallbackPage({
        searchParams: Promise.resolve({ error: "x", message: injected }),
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent("The connection was not completed.");
    expect(screen.queryByText(/locked|calling/i)).not.toBeInTheDocument();
  });

  it.each([
    [
      "account_exists",
      "Sign in with your existing account, then connect this provider in Profile.",
    ],
    ["invalid_request", "The sign-in request was incomplete. Start sign-in again."],
    ["rate_limited", "Too many sign-in attempts. Wait a minute, then start sign-in again."],
    ["__proto__", "The connection was not completed."],
    ["toString", "The connection was not completed."],
  ])("maps the %s error code to frontend copy", (code, copy) => {
    renderCallback({ error: code });
    expect(screen.getByRole("alert")).toHaveTextContent(copy);
  });

  it.each([
    ["no client challenge", "/auth/callback#code=attacker-code"],
    [
      "an unknown challenge",
      `/auth/callback#code=attacker-code&client_challenge=${"x".repeat(43)}`,
    ],
    [
      "a verifier smuggled in the URL",
      `/auth/callback#code=attacker-code&client_challenge=${"x".repeat(43)}&client_verifier=${"v".repeat(43)}`,
    ],
  ])("refuses a sign-in code this tab did not start (%s)", async (_name, url) => {
    window.history.replaceState(null, "", url);

    renderCallback();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This sign-in was started in a different browser or tab. Start sign-in again.",
    );
    expect(window.location.hash).toBe("");
    expect(mocks.completeOAuth).not.toHaveBeenCalled();
    expect(mocks.setUser).not.toHaveBeenCalled();
  });

  it("refuses a sign-in code when the pending attempt expired", async () => {
    sessionStorage.setItem(
      verifiersKey,
      JSON.stringify({
        [challenge]: { verifier: "v".repeat(43), createdAt: Date.now() - 16 * 60 * 1000 },
      }),
    );
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=late-code&client_challenge=${challenge}`,
    );

    renderCallback();

    expect(await screen.findByRole("alert")).toHaveTextContent("different browser or tab");
    expect(mocks.completeOAuth).not.toHaveBeenCalled();
  });

  it("strips a fragment code before exchanging it and completes sign-in", async () => {
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=one-time-login&client_challenge=${challenge}&next=%2Forders%3Fview%3Dcurrent`,
    );
    const replaceState = vi.spyOn(window.history, "replaceState");

    renderCallback();

    await waitFor(() =>
      expect(mocks.completeOAuth).toHaveBeenCalledWith("one-time-login", challenge),
    );
    expect(replaceState).toHaveBeenCalledWith(null, "", "/auth/callback");
    expect(replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.completeOAuth.mock.invocationCallOrder[0],
    );
    expect(window.location.hash).toBe("");
    expect(mocks.setUser).toHaveBeenCalledWith(user);
    expect(mocks.setName).toHaveBeenCalledWith("Petal Friend");
    expect(mocks.showToast).toHaveBeenCalledWith("Welcome, Petal Friend", { tone: "success" });
    expect(mocks.replace).toHaveBeenCalledWith("/orders?view=current");
  });

  it("never accepts a one-time exchange code from the query string", async () => {
    window.history.replaceState(null, "", "/auth/callback?code=leaked-query-code");
    renderCallback();

    expect(await screen.findByRole("alert")).toHaveTextContent("did not include one usable code");
    expect(mocks.completeOAuth).not.toHaveBeenCalled();
  });

  it("exchanges an account-link fragment without replacing existing login tokens", async () => {
    window.history.replaceState(
      null,
      "",
      "/auth/callback#link_code=one-time-link&provider=google&next=%2Fprofile",
    );

    renderCallback();

    await waitFor(() => expect(mocks.completeOAuthLink).toHaveBeenCalledWith("one-time-link"));
    expect(mocks.completeOAuth).not.toHaveBeenCalled();
    expect(mocks.setUser).toHaveBeenCalledWith(user);
    expect(mocks.showToast).toHaveBeenCalledWith("Google is now connected.", { tone: "success" });
    expect(mocks.replace).toHaveBeenCalledWith("/profile");
  });

  it("shows a recoverable error when the one-time exchange fails", async () => {
    mocks.completeOAuth.mockRejectedValueOnce(new Error("This sign-in link has expired."));
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=expired-code&client_challenge=${challenge}`,
    );

    renderCallback();

    expect(await screen.findByRole("alert")).toHaveTextContent("This sign-in link has expired.");
    expect(screen.getByRole("link", { name: /return to sign in/i })).toBeVisible();
  });

  it("retries a transient exchange from in-memory credentials only", async () => {
    mocks.completeOAuth.mockRejectedValueOnce(new OfflineError()).mockResolvedValueOnce(user);
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=retry-code&client_challenge=${challenge}&next=%2Fprofile%3Ftab%3Dsecurity`,
    );

    renderCallback();

    const retry = await screen.findByRole("button", { name: /try again/i });
    expect(window.location.hash).toBe("");
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.completeOAuth).toHaveBeenCalledTimes(2));
    expect(mocks.completeOAuth).toHaveBeenLastCalledWith("retry-code", challenge);
    expect(mocks.replace).toHaveBeenCalledWith("/profile?tab=security");
  });

  it("keeps encoded slashes inside same-origin query values", async () => {
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=safe-code&client_challenge=${challenge}&next=%2Fsearch%3Fq%3Da%252Fb`,
    );

    renderCallback();

    await waitFor(() => expect(mocks.completeOAuth).toHaveBeenCalledWith("safe-code", challenge));
    expect(mocks.replace).toHaveBeenCalledWith("/search?q=a%2Fb");
  });

  it("shows a recoverable error when the callback has no code", async () => {
    renderCallback();

    expect(await screen.findByRole("alert")).toHaveTextContent("did not include one usable code");
    expect(mocks.completeOAuth).not.toHaveBeenCalled();
    expect(mocks.completeOAuthLink).not.toHaveBeenCalled();
  });

  it.each(["code", "link_code"])("exchanges %s once under StrictMode", async (kind) => {
    window.history.replaceState(
      null,
      "",
      `/auth/callback#${kind}=single-use-code&client_challenge=${challenge}`,
    );
    render(
      <StrictMode>
        <OAuthCallbackClient {...defaultProps} />
      </StrictMode>,
    );

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/profile"));
    const complete = kind === "code" ? mocks.completeOAuth : mocks.completeOAuthLink;
    expect(complete).toHaveBeenCalledTimes(1);
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
  });

  it("shows missing-code errors after StrictMode replays the effect", async () => {
    render(
      <StrictMode>
        <OAuthCallbackClient {...defaultProps} />
      </StrictMode>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("did not include one usable code");
  });

  it.each([
    "//evil.example/steal",
    "/\\evil.example/steal",
    "javascript:alert(1)",
    "/%5cevil.example/steal",
    "/orders%0d%0aSet-Cookie:bad",
  ])("rejects an unsafe next destination: %s", async (unsafeNext) => {
    window.history.replaceState(
      null,
      "",
      `/auth/callback#code=safe-code&client_challenge=${challenge}&next=${encodeURIComponent(unsafeNext)}`,
    );

    renderCallback();

    await waitFor(() => expect(mocks.completeOAuth).toHaveBeenCalledWith("safe-code", challenge));
    expect(mocks.replace).toHaveBeenCalledWith("/profile");
  });

  describe("in the interface language", () => {
    it.each([
      ["code", "RU", "/api/auth/oauth/exchange/"],
      ["link_code", "UZ", "/api/auth/oauth/link/exchange/"],
    ] as const)(
      "sends %s only after the saved language reaches the API",
      async (kind, language, path) => {
        mocks.hydrated = false;
        const api = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
        if (kind === "code") mocks.completeOAuth.mockImplementationOnce(api.completeOAuth);
        else mocks.completeOAuthLink.mockImplementationOnce(api.completeOAuthLink);
        const fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue(Response.json({ detail: "Expired" }, { status: 400 }));
        window.history.replaceState(
          null,
          "",
          `/auth/callback#${kind}=one-time-code&client_challenge=${challenge}`,
        );

        const { rerender } = renderCallback();
        expect(window.location.hash).toBe("");
        expect(fetch).not.toHaveBeenCalled();

        mocks.hydrated = true;
        mocks.language = language;
        setRequestLanguage(language);
        rerender(<OAuthCallbackClient {...defaultProps} />);

        expect(await screen.findByRole("alert")).toHaveTextContent("Expired");
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, options] = fetch.mock.calls[0];
        expect(url).toEqual(expect.stringContaining(path));
        expect(new Headers(options?.headers).get("Accept-Language")).toBe(language.toLowerCase());
      },
    );

    it.each([
      ["RU", "Вход отменён.", "Вход прерван", "Вернуться ко входу"],
      ["UZ", "Kirish bekor qilindi.", "Kirish to‘xtatildi", "Kirish sahifasiga qaytish"],
    ] as const)("words a callback error in %s", (language, message, title, back) => {
      mocks.language = language;
      renderCallback({ error: "cancelled" });

      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: back })).toHaveAttribute(
        "href",
        "/profile?mode=login",
      );
    });

    it.each(["RU", "UZ"] as const)("keeps unknown codes on the %s fallback", (language) => {
      mocks.language = language;
      renderCallback({ error: "__proto__" });
      expect(screen.getByRole("alert")).toHaveTextContent(copy[language].oauthCallback.fallback);
    });

    it("rewords a shown error when the language changes", () => {
      const { rerender } = renderCallback({ error: "rate_limited", flow: "link" });
      expect(screen.getByRole("alert")).toHaveTextContent("Too many sign-in attempts.");

      mocks.language = "RU";
      rerender(<OAuthCallbackClient {...defaultProps} error="rate_limited" flow="link" />);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Слишком много попыток входа. Подождите минуту и начните вход заново.",
      );
      expect(screen.getByRole("heading", { name: "Подключение прервано" })).toBeVisible();
      expect(screen.getByRole("link", { name: "Вернуться в профиль" })).toBeVisible();
    });

    it.each([
      ["RU", "В ответе сервиса входа нет подходящего кода."],
      ["UZ", "Kirish xizmati javobida yaroqli kod topilmadi."],
    ] as const)("explains a callback without a code in %s", async (language, message) => {
      mocks.language = language;
      renderCallback();
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    });

    it.each([
      ["RU", "Этот вход начат в другом браузере или вкладке. Начните вход заново."],
      ["UZ", "Bu kirish boshqa brauzer yoki oynada boshlangan. Kirishni qaytadan boshlang."],
    ] as const)("refuses another tab's sign-in in %s", async (language, message) => {
      mocks.language = language;
      window.history.replaceState(null, "", "/auth/callback#code=attacker-code");
      renderCallback();
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    });

    it.each([
      [
        "RU",
        "Не удалось подключиться. Проверьте интернет и попробуйте ещё раз.",
        "Попробовать снова",
      ],
      [
        "UZ",
        "Ulanib bo‘lmadi. Internet aloqasini tekshirib, qayta urinib ko‘ring.",
        "Qayta urinish",
      ],
    ] as const)(
      "offers a retry after a network failure in %s",
      async (language, message, retry) => {
        mocks.language = language;
        mocks.completeOAuth.mockRejectedValueOnce(new OfflineError());
        window.history.replaceState(
          null,
          "",
          `/auth/callback#code=retry-code&client_challenge=${challenge}`,
        );
        renderCallback();

        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(screen.getByRole("button", { name: retry })).toBeVisible();
      },
    );

    it("shows the server's own (already translated) reason for a refused exchange", async () => {
      mocks.language = "RU";
      mocks.completeOAuth.mockRejectedValueOnce(
        new ApiError(400, { detail: "Ссылка для входа устарела." }),
      );
      window.history.replaceState(
        null,
        "",
        `/auth/callback#code=old-code&client_challenge=${challenge}`,
      );
      renderCallback();
      expect(await screen.findByRole("alert")).toHaveTextContent("Ссылка для входа устарела.");
    });

    it.each([
      ["RU", "Google подключён.", "Добро пожаловать, Petal Friend"],
      ["UZ", "Google ulandi.", "Xush kelibsiz, Petal Friend"],
    ] as const)("welcomes the shopper in %s", async (language, linked, welcome) => {
      mocks.language = language;
      window.history.replaceState(
        null,
        "",
        "/auth/callback#link_code=one-time-link&provider=google",
      );
      const { unmount } = renderCallback();
      await waitFor(() =>
        expect(mocks.showToast).toHaveBeenCalledWith(linked, { tone: "success" }),
      );
      unmount();

      window.history.replaceState(
        null,
        "",
        `/auth/callback#code=one-time-login&client_challenge=${challenge}`,
      );
      renderCallback();
      await waitFor(() =>
        expect(mocks.showToast).toHaveBeenCalledWith(welcome, { tone: "success" }),
      );
    });

    it.each([
      ["RU", "Проверяем данные входа"],
      ["UZ", "Xavfsiz ulanish yakunlanmoqda"],
    ] as const)("shows the %s progress heading while exchanging", (language, heading) => {
      mocks.language = language;
      mocks.completeOAuth.mockReturnValue(new Promise(() => {}));
      window.history.replaceState(
        null,
        "",
        `/auth/callback#code=slow-code&client_challenge=${challenge}`,
      );
      renderCallback();
      expect(screen.getByRole("heading", { name: heading })).toBeVisible();
    });
  });
});
