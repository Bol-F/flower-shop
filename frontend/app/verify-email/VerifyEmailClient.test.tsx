// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineError, type AuthUser } from "@/lib/api";
import { privateRobots } from "@/lib/seo";
import VerifyEmailClient from "./VerifyEmailClient";
import VerifyEmailPage, { metadata } from "./page";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  verifyEmail: vi.fn(),
  requestEmailVerification: vi.fn(),
  refreshCurrentUser: vi.fn(),
}));

vi.mock("@/lib/store", () => ({ useStore: () => mocks.store }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  verifyEmail: mocks.verifyEmail,
  requestEmailVerification: mocks.requestEmailVerification,
  refreshCurrentUser: mocks.refreshCurrentUser,
}));

const unverified = {
  id: 4,
  username: "Petal",
  email: "petal@example.test",
  email_verified: false,
} as AuthUser;

function visit(url: string) {
  window.history.replaceState(null, "", url);
}

function store(user: AuthUser | null = null) {
  mocks.store = { language: "EN", user, showToast: vi.fn() };
}

beforeEach(() => {
  vi.clearAllMocks();
  store();
  mocks.verifyEmail.mockResolvedValue(undefined);
  mocks.refreshCurrentUser.mockResolvedValue(null);
  visit("/verify-email");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("verify email page", () => {
  it("keeps the page out of search results", () => {
    expect(metadata.robots).toEqual(privateRobots);
    render(<VerifyEmailPage />);
    expect(screen.getByRole("main")).toBeInTheDocument();
  });

  it("removes the token from the address bar before confirming it", async () => {
    visit("/verify-email#token=signed.token-value");
    const replaceState = vi.spyOn(window.history, "replaceState");

    render(<VerifyEmailClient />);

    await waitFor(() => expect(mocks.verifyEmail).toHaveBeenCalledWith("signed.token-value"));
    expect(replaceState).toHaveBeenCalledWith(null, "", "/verify-email");
    expect(replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.verifyEmail.mock.invocationCallOrder[0],
    );
    expect(window.location.hash).toBe("");
    expect(await screen.findByRole("heading", { name: "Email confirmed" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/profile?mode=login",
    );
    expect(screen.getByRole("link", { name: "Continue shopping" })).toHaveAttribute("href", "/");
  });

  it("updates a signed-in account once its address is confirmed", async () => {
    store(unverified);
    visit("/verify-email#token=abc");

    render(<VerifyEmailClient />);

    expect(await screen.findByRole("heading", { name: "Email confirmed" })).toBeInTheDocument();
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Go to your account" })).toHaveAttribute(
      "href",
      "/profile",
    );
  });

  it("confirms once under StrictMode", async () => {
    visit("/verify-email#token=abc");

    render(
      <StrictMode>
        <VerifyEmailClient />
      </StrictMode>,
    );

    expect(await screen.findByRole("heading", { name: "Email confirmed" })).toBeInTheDocument();
    expect(mocks.verifyEmail).toHaveBeenCalledTimes(1);
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(1);
  });

  it("explains an expired link and how to get a new one when signed out", async () => {
    mocks.verifyEmail.mockRejectedValue(new ApiError(400, { code: "expired_token" }));
    visit("/verify-email#token=old");

    render(<VerifyEmailClient />);

    expect(
      await screen.findByRole("heading", { name: "This link has expired" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in to get a new link" })).toHaveAttribute(
      "href",
      "/profile?mode=login",
    );
    expect(screen.queryByRole("button", { name: "Send a new link" })).not.toBeInTheDocument();
  });

  it("lets a signed-in, unconfirmed account send a new link from an invalid one", async () => {
    mocks.verifyEmail.mockRejectedValue(new ApiError(400, { code: "invalid_token" }));
    mocks.requestEmailVerification.mockResolvedValue(undefined);
    store(unverified);
    visit("/verify-email#token=tampered");

    render(<VerifyEmailClient />);

    expect(
      await screen.findByRole("heading", { name: "This link doesn't work" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send a new link" }));

    expect(
      await screen.findByText(
        "We sent a new link to petal@example.test. It can take a few minutes to arrive.",
      ),
    ).toBeInTheDocument();
    expect(mocks.requestEmailVerification).toHaveBeenCalledTimes(1);
  });

  it("treats a missing token as an invalid link without asking the server", async () => {
    render(<VerifyEmailClient />);

    expect(
      await screen.findByRole("heading", { name: "This link doesn't work" }),
    ).toBeInTheDocument();
    expect(mocks.verifyEmail).not.toHaveBeenCalled();
  });

  it("confirms a newer link pasted into the same tab, which changes only the fragment", async () => {
    mocks.verifyEmail.mockRejectedValueOnce(new ApiError(400, { code: "expired_token" }));
    visit("/verify-email#token=old-token");
    render(<VerifyEmailClient />);
    expect(
      await screen.findByRole("heading", { name: "This link has expired" }),
    ).toBeInTheDocument();

    // A same-document navigation: no new page load, only a hashchange.
    window.history.pushState(null, "", "/verify-email#token=newer-token");
    fireEvent(window, new HashChangeEvent("hashchange"));

    await waitFor(() => expect(mocks.verifyEmail).toHaveBeenLastCalledWith("newer-token"));
    expect(window.location.hash).toBe("");
    expect(await screen.findByRole("heading", { name: "Email confirmed" })).toBeInTheDocument();
    expect(mocks.verifyEmail).toHaveBeenCalledTimes(2);
  });

  it("never sends a token that arrived in the query string", async () => {
    visit("/verify-email?token=leaked-to-server-logs");

    render(<VerifyEmailClient />);

    expect(
      await screen.findByRole("heading", { name: "This link doesn't work" }),
    ).toBeInTheDocument();
    expect(mocks.verifyEmail).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it.each([
    ["a connection failure", new OfflineError()],
    ["a server error", new ApiError(503, { detail: "Unavailable." })],
  ])("retries the same link after %s", async (_name, error) => {
    mocks.verifyEmail.mockRejectedValueOnce(error).mockResolvedValueOnce(undefined);
    visit("/verify-email#token=retry-me");

    render(<VerifyEmailClient />);

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Email confirmed" })).toBeInTheDocument();
    expect(mocks.verifyEmail).toHaveBeenCalledTimes(2);
    expect(mocks.verifyEmail).toHaveBeenLastCalledWith("retry-me");
    expect(window.location.hash).toBe("");
  });

  it("follows the interface language", async () => {
    mocks.store = { ...mocks.store, language: "RU" };
    visit("/verify-email#token=abc");

    render(<VerifyEmailClient />);

    expect(await screen.findByRole("heading", { name: "Адрес подтверждён" })).toBeInTheDocument();
  });
});
