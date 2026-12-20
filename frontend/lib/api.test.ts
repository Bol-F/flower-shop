// @vitest-environment jsdom

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  OAUTH_DIFFERENT_BROWSER_MESSAGE,
  OfflineError,
  apiErrorMessage,
  beginOAuthSignIn,
  changePassword,
  completeOAuth,
  createOrder,
  deleteMyReview,
  fetchAdminMessagesPage,
  fetchAdminUnreadCount,
  fetchCart,
  fetchMyMessagesPage,
  fetchProductReviewsPage,
  fetchProductSocial,
  hasPendingOAuthSignIn,
  loadAuth,
  logout,
  logoutEverywhere,
  fetchProfile,
  fetchStaffOrders,
  refreshCurrentUser,
  setRequestLanguage,
  startOAuthLink,
  submitReview,
  unlinkOAuthProvider,
  updateProfile,
} from "./api";

const authKey = "bloompetal:auth";
const verifiersKey = "bloompetal:oauth-verifiers:v1";
const user = {
  id: 1,
  username: "petal",
  email: "petal@example.com",
  loyalty_points: 0,
  is_staff: false,
  has_password: true,
  social_identities: [
    { provider: "google", email: "petal@example.com", email_verified: true },
    { provider: "github", email: "petal@example.com", email_verified: true },
  ],
};
const storedAuth = { access: "old-access", refresh: "old-refresh", user };

type FetchCall = [RequestInfo | URL, RequestInit | undefined];

function jsonResponse(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function stubFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: { mock: { calls: unknown[][] } }, suffix: string) {
  return (fetchMock.mock.calls as FetchCall[]).filter(([url]) => String(url).endsWith(suffix));
}

function bodyOf(call: FetchCall) {
  return JSON.parse(String(call[1]?.body));
}

function headersOf(call: FetchCall) {
  return (call[1]?.headers ?? {}) as Record<string, string>;
}

function stored() {
  return JSON.parse(localStorage.getItem(authKey) ?? "null");
}

function storedVerifiers() {
  return JSON.parse(sessionStorage.getItem(verifiersKey) ?? "{}") as Record<
    string,
    { verifier: string; createdAt: number }
  >;
}

function seedVerifier(challenge: string, verifier: string, createdAt = Date.now()) {
  sessionStorage.setItem(
    verifiersKey,
    JSON.stringify({ ...storedVerifiers(), [challenge]: { verifier, createdAt } }),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(authKey, JSON.stringify(storedAuth));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("API error messages", () => {
  it("surfaces DRF's bare-list errors from checkout instead of a status placeholder", async () => {
    stubFetch(() => jsonResponse(400, ['Only 1 item(s) available for "Garden roses".']));

    const error = await createOrder({
      shipping_address: "1 Petal Lane",
      phone: "+998901234567",
      payment_method: "cash",
    }).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe('Only 1 item(s) available for "Garden roses".');
    expect((error as ApiError).details).toEqual({
      detail: 'Only 1 item(s) available for "Garden roses".',
    });
    expect(apiErrorMessage(error, "Could not create order.")).toBe(
      'Only 1 item(s) available for "Garden roses".',
    );
  });

  it.each([
    [{ detail: "Not allowed." }, "Not allowed."],
    [{ code: "invalid_verifier", detail: "Start sign-in again." }, "Start sign-in again."],
    [{ non_field_errors: ["Passwords do not match."] }, "Passwords do not match."],
    [{ phone: ["Enter a valid phone number."] }, "Enter a valid phone number."],
    [{ status: "A status is required." }, "A status is required."],
    [{ items: [{}, { quantity: ["Only 2 left."] }] }, "Only 2 left."],
    [{ delivery: { address: { street: ["Street is required."] } } }, "Street is required."],
    [{ code: ["This field is required."] }, "This field is required."],
    [{ checkout_quote: "Your cart changed." }, "Your cart changed."],
  ])("extracts a message from %j", (body, message) => {
    const error = new ApiError(400, body);
    expect(apiErrorMessage(error, "fallback")).toBe(message);
    expect(error.message).toBe(message);
  });

  it("uses the fallback when there is no message, offline, or a non-error value", () => {
    expect(apiErrorMessage(new ApiError(400, {}), "Could not save.")).toBe("Could not save.");
    expect(apiErrorMessage(new ApiError(400, { code: "only_code" }), "Could not save.")).toBe(
      "Could not save.",
    );
    expect(apiErrorMessage(new OfflineError(), "Could not save.")).toBe("Could not save.");
    expect(apiErrorMessage("boom", "Could not save.")).toBe("Could not save.");
    expect(apiErrorMessage(new Error("Exact reason."), "Could not save.")).toBe("Exact reason.");
  });

  it("exposes the backend's machine-readable code", () => {
    expect(new ApiError(403, { code: "reauthentication_required", detail: "x" }).code).toBe(
      "reauthentication_required",
    );
    expect(new ApiError(400, { code: ["This field is required."] }).code).toBeUndefined();
  });
});

describe("logout", () => {
  it("clears local auth at once and revokes the latest refresh token", async () => {
    // A refresh in another tab rotated the token after this page loaded.
    localStorage.setItem(
      authKey,
      JSON.stringify({ ...storedAuth, access: "rotated-access", refresh: "rotated-refresh" }),
    );
    const fetchMock = stubFetch(() => jsonResponse(200, {}));

    const pending = logout();
    expect(localStorage.getItem(authKey)).toBeNull();
    expect(loadAuth()).toBeNull();
    await expect(pending).resolves.toBeUndefined();

    const [call] = callsTo(fetchMock, "/api/auth/logout/");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(call[1]?.method).toBe("POST");
    expect(bodyOf(call)).toEqual({ refresh: "rotated-refresh" });
    expect(headersOf(call).Authorization).toBeUndefined();
  });

  it.each([
    ["a network failure", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["an already revoked token", () => jsonResponse(401, { detail: "Token is blacklisted" })],
    ["a server error", () => jsonResponse(503, { detail: "down" })],
  ])("never rejects and still signs out after %s", async (_name, response) => {
    stubFetch(response);

    await expect(logout()).resolves.toBeUndefined();
    expect(localStorage.getItem(authKey)).toBeNull();
  });

  it("gives up on a hanging revoke request after the timeout", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    let settled = false;
    const pending = logout().then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(4900);
    expect(settled).toBe(false);
    expect(localStorage.getItem(authKey)).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(settled).toBe(true);
    expect(signal?.aborted).toBe(true);
  });

  it("makes no request when nobody is signed in", async () => {
    localStorage.clear();
    const fetchMock = stubFetch(() => jsonResponse(200, {}));

    await logout();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("revokes a token rotated by a refresh that finished after sign-out", async () => {
    const refreshFlight = deferred<Response>();
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/api/auth/token/refresh/")) return refreshFlight.promise;
      if (url.endsWith("/api/auth/logout/")) return jsonResponse(200, {});
      return jsonResponse(401, { detail: "expired" });
    });
    const profile = fetchProfile();
    const rejected = expect(profile).rejects.toMatchObject({ status: 409 });
    await vi.waitFor(() => expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1));

    await logout();
    refreshFlight.resolve(jsonResponse(200, { access: "late-access", refresh: "orphan-refresh" }));
    await rejected;

    await vi.waitFor(() =>
      expect(callsTo(fetchMock, "/api/auth/logout/").map(bodyOf)).toEqual([
        { refresh: "old-refresh" },
        { refresh: "orphan-refresh" },
      ]),
    );
    expect(localStorage.getItem(authKey)).toBeNull();
  });
});

describe("logoutEverywhere", () => {
  it("revokes every session server-side, then signs out locally", async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 204 }));

    await expect(logoutEverywhere()).resolves.toBeUndefined();

    const [call] = callsTo(fetchMock, "/api/auth/logout-all/");
    expect(call[1]?.method).toBe("POST");
    expect(headersOf(call).Authorization).toBe("Bearer old-access");
    expect(localStorage.getItem(authKey)).toBeNull();
  });

  it.each([
    ["server error", () => jsonResponse(500, { detail: "Try again later." }), ApiError],
    ["network failure", () => Promise.reject(new TypeError("offline")), OfflineError],
  ])("keeps the session when the request fails (%s)", async (_name, response, errorType) => {
    stubFetch(response);

    await expect(logoutEverywhere()).rejects.toBeInstanceOf(errorType);
    expect(stored()).toEqual(storedAuth);
  });
});

describe("changePassword", () => {
  const payload = {
    old_password: "old-secret",
    new_password: "new-secret-123",
    new_password_confirm: "new-secret-123",
  };

  it("stores the re-issued pair without aborting this tab's in-flight requests", async () => {
    const cartFlight = deferred<Response>();
    const cart = { id: 4, items: [], total_price: "0.00", total_items: 0, updated_at: "" };
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/api/cart/")) return cartFlight.promise;
      if (url.endsWith("/api/auth/profile/password/")) {
        return jsonResponse(200, { access: "new-access", refresh: "new-refresh" });
      }
      return jsonResponse(200, user);
    });
    const pendingCart = fetchCart();

    await expect(changePassword(payload)).resolves.toBeUndefined();
    expect(stored()).toEqual({ access: "new-access", refresh: "new-refresh", user });
    expect(bodyOf(callsTo(fetchMock, "/api/auth/profile/password/")[0])).toEqual(payload);

    cartFlight.resolve(jsonResponse(200, cart));
    await expect(pendingCart).resolves.toEqual(cart);

    await fetchProfile();
    const [profileCall] = callsTo(fetchMock, "/api/auth/profile/");
    expect(headersOf(profileCall).Authorization).toBe("Bearer new-access");
  });

  it("signs out instead of keeping revoked tokens when no new pair is returned", async () => {
    stubFetch(() => new Response(null, { status: 204 }));

    await expect(changePassword(payload)).resolves.toBeUndefined();
    expect(localStorage.getItem(authKey)).toBeNull();
  });

  it("keeps the session and reports the field error when the old password is wrong", async () => {
    stubFetch(() => jsonResponse(400, { old_password: ["Current password is incorrect."] }));

    const error = await changePassword(payload).catch((reason: unknown) => reason);
    expect(apiErrorMessage(error, "Could not change password.")).toBe(
      "Current password is incorrect.",
    );
    expect(stored()).toEqual(storedAuth);
  });
});

describe("refreshCurrentUser", () => {
  it("stores the server's current balance and staff flag without a new session", async () => {
    const fresh = { ...user, loyalty_points: 40, is_staff: true };
    const cartFlight = deferred<Response>();
    stubFetch((url) =>
      url.endsWith("/api/cart/") ? cartFlight.promise : jsonResponse(200, fresh),
    );
    const pendingCart = fetchCart();
    const authChanged = vi.fn();
    window.addEventListener("bloompetal:auth-changed", authChanged);

    try {
      await expect(refreshCurrentUser()).resolves.toEqual(fresh);
      expect(stored()).toEqual({ ...storedAuth, user: fresh });
      expect(authChanged).toHaveBeenCalledOnce();
      cartFlight.resolve(jsonResponse(200, { id: 1, items: [] }));
      await expect(pendingCart).resolves.toEqual({ id: 1, items: [] });
    } finally {
      window.removeEventListener("bloompetal:auth-changed", authChanged);
    }
  });

  it("does not rewrite storage when nothing changed", async () => {
    stubFetch(() => jsonResponse(200, user));
    const authChanged = vi.fn();
    window.addEventListener("bloompetal:auth-changed", authChanged);

    try {
      await expect(refreshCurrentUser()).resolves.toEqual(user);
      expect(authChanged).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("bloompetal:auth-changed", authChanged);
    }
  });

  it("shares one request between concurrent callers", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { ...user, loyalty_points: 5 }));

    const [first, second] = await Promise.all([refreshCurrentUser(), refreshCurrentUser()]);
    expect(first).toEqual(second);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("resolves null without a request when signed out", async () => {
    localStorage.clear();
    const fetchMock = stubFetch(() => jsonResponse(200, user));

    await expect(refreshCurrentUser()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a server error", () => jsonResponse(500, { detail: "down" })],
    ["a network failure", () => Promise.reject(new TypeError("offline"))],
    ["another account's profile", () => jsonResponse(200, { ...user, id: 2 })],
  ])("resolves null and keeps the session after %s", async (_name, response) => {
    stubFetch(response);

    await expect(refreshCurrentUser()).resolves.toBeNull();
    expect(stored()).toEqual(storedAuth);
  });

  /** GET /profile/ answers only when released; other calls go to `handler`. */
  function slowProfileRead(handler: (url: string, init?: RequestInit) => Response) {
    const reads: Array<(response: Response) => void> = [];
    const fetchMock = stubFetch((url, init) => {
      if (url.endsWith("/api/auth/profile/") && (init?.method ?? "GET") === "GET") {
        return new Promise<Response>((resolve) => reads.push(resolve));
      }
      return handler(url, init);
    });
    return { fetchMock, reads };
  }

  it("keeps a provider unlinked when an older profile read lands afterwards", async () => {
    const { reads } = slowProfileRead((url, init) => {
      if (url.endsWith("/api/auth/oauth/google/") && init?.method === "DELETE") {
        return jsonResponse(200, { access: "new-access", refresh: "new-refresh" });
      }
      throw new Error(`unexpected ${url}`);
    });

    const background = refreshCurrentUser();
    await unlinkOAuthProvider("google", "pw");
    reads[0](jsonResponse(200, user)); // answered before the unlink, delivered after it

    const result = await background;
    const providers = (identities: Array<{ provider: string }>) =>
      identities.map((identity) => identity.provider);
    expect(providers(stored().user.social_identities)).toEqual(["github"]);
    expect(providers(result!.social_identities!)).toEqual(["github"]);
    expect(stored().refresh).toBe("new-refresh");
  });

  it("keeps a saved profile edit when an older profile read lands afterwards", async () => {
    const saved = { ...user, username: "petal-renamed" };
    const { reads } = slowProfileRead((url, init) => {
      if (url.endsWith("/api/auth/profile/") && init?.method === "PATCH") {
        return jsonResponse(200, saved);
      }
      throw new Error(`unexpected ${url}`);
    });

    const background = refreshCurrentUser();
    await updateProfile({ username: "petal-renamed" });
    reads[0](jsonResponse(200, user));
    await background;

    expect(stored().user).toEqual(saved);
  });

  it("reads again after a write instead of sharing a read that started before it", async () => {
    const saved = { ...user, username: "petal-renamed" };
    const { reads } = slowProfileRead(() => jsonResponse(200, saved));

    const before = refreshCurrentUser();
    await updateProfile({ username: "petal-renamed" });
    const after = refreshCurrentUser();

    expect(after).not.toBe(before);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[0](jsonResponse(200, user));
    reads[1](jsonResponse(200, { ...saved, loyalty_points: 12 }));
    await before;
    await expect(after).resolves.toEqual({ ...saved, loyalty_points: 12 });
    expect(stored().user).toEqual({ ...saved, loyalty_points: 12 });
  });

  it("keeps a newer user another tab stored while the read was in flight", async () => {
    const { reads } = slowProfileRead(() => {
      throw new Error("unexpected request");
    });

    const background = refreshCurrentUser();
    const newer = { ...user, loyalty_points: 99 };
    localStorage.setItem(authKey, JSON.stringify({ ...storedAuth, user: newer }));
    reads[0](jsonResponse(200, user));
    await background;

    expect(stored().user).toEqual(newer);
  });
});

describe("browser-bound OAuth sign-in", () => {
  it("stores a verifier for this tab and sends only its SHA-256 challenge", async () => {
    const url = new URL(await beginOAuthSignIn("google", "/checkout"));

    expect(url.pathname).toBe("/api/auth/oauth/google/start/");
    expect(url.searchParams.get("next")).toBe("/checkout");
    const challenge = url.searchParams.get("client_challenge") ?? "";
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const entry = storedVerifiers()[challenge];
    expect(entry.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.search).not.toContain(entry.verifier);
    expect(createHash("sha256").update(entry.verifier).digest("base64url")).toBe(challenge);
    expect(hasPendingOAuthSignIn(challenge)).toBe(true);
  });

  it("keeps parallel attempts apart and prunes attempts older than 15 minutes", async () => {
    seedVerifier("s".repeat(43), "o".repeat(43), Date.now() - 16 * 60 * 1000);
    const first = new URL(await beginOAuthSignIn("google")).searchParams.get("client_challenge");
    const second = new URL(await beginOAuthSignIn("github")).searchParams.get("client_challenge");

    expect(first).not.toBe(second);
    expect(Object.keys(storedVerifiers()).sort()).toEqual([first, second].sort());
    expect(hasPendingOAuthSignIn("s".repeat(43))).toBe(false);
  });

  it("refuses to start when the browser blocks session storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    await expect(beginOAuthSignIn("google")).rejects.toThrow(/storage/i);
  });

  it("exchanges the code with the stored verifier, then forgets it", async () => {
    const challenge = "a".repeat(43);
    seedVerifier(challenge, "b".repeat(43));
    seedVerifier("c".repeat(43), "d".repeat(43));
    const signedIn = { access: "oauth-access", refresh: "oauth-refresh", user };
    const fetchMock = stubFetch(() => jsonResponse(200, signedIn));

    await expect(completeOAuth("login-code", challenge)).resolves.toEqual(user);

    const [call] = callsTo(fetchMock, "/api/auth/oauth/exchange/");
    expect(bodyOf(call)).toEqual({ code: "login-code", client_verifier: "b".repeat(43) });
    expect(stored()).toEqual(signedIn);
    expect(Object.keys(storedVerifiers())).toEqual(["c".repeat(43)]);
  });

  it("never exchanges a code this tab did not request", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, storedAuth));

    await expect(completeOAuth("attacker-code", "a".repeat(43))).rejects.toMatchObject({
      status: 400,
      code: "oauth_verifier_missing",
      message: OAUTH_DIFFERENT_BROWSER_MESSAGE,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(stored()).toEqual(storedAuth);
  });

  it("forgets the verifier after a terminal rejection", async () => {
    const challenge = "a".repeat(43);
    seedVerifier(challenge, "b".repeat(43));
    stubFetch(() => jsonResponse(400, { code: "invalid_verifier", detail: "Start again." }));

    await expect(completeOAuth("login-code", challenge)).rejects.toMatchObject({
      code: "invalid_verifier",
    });
    expect(hasPendingOAuthSignIn(challenge)).toBe(false);
  });

  it.each([
    ["rate limiting", () => jsonResponse(429, { detail: "Slow down." })],
    ["a server error", () => jsonResponse(503, { detail: "Unavailable." })],
    ["a network failure", () => Promise.reject(new TypeError("offline"))],
  ])("keeps the verifier for a retry after %s", async (_name, response) => {
    const challenge = "a".repeat(43);
    seedVerifier(challenge, "b".repeat(43));
    stubFetch(response);

    await expect(completeOAuth("login-code", challenge)).rejects.toBeInstanceOf(Error);
    expect(hasPendingOAuthSignIn(challenge)).toBe(true);
  });

  it("ignores malformed challenges and stored entries", () => {
    sessionStorage.setItem(
      verifiersKey,
      JSON.stringify({ ["x".repeat(43)]: { verifier: "short" } }),
    );
    expect(hasPendingOAuthSignIn("x".repeat(43))).toBe(false);
    expect(hasPendingOAuthSignIn("")).toBe(false);
    expect(hasPendingOAuthSignIn("../../etc")).toBe(false);
    sessionStorage.setItem(verifiersKey, "not json");
    expect(hasPendingOAuthSignIn("x".repeat(43))).toBe(false);
  });
});

describe("OAuth account linking step-up", () => {
  it("sends the current password when linking", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { authorization_url: "https://accounts.example/authorize" }),
    );

    await expect(startOAuthLink("github", "current-secret")).resolves.toBe(
      "https://accounts.example/authorize",
    );
    await startOAuthLink("google");

    const calls = fetchMock.mock.calls as FetchCall[];
    expect(String(calls[0][0])).toContain("/api/auth/oauth/github/link/");
    expect(bodyOf(calls[0])).toEqual({ password: "current-secret" });
    expect(bodyOf(calls[1])).toEqual({});
  });

  it("exposes the reauthentication code when the step-up fails", async () => {
    stubFetch(() =>
      jsonResponse(403, { code: "reauthentication_required", detail: "Confirm your password." }),
    );

    await expect(startOAuthLink("github", "wrong")).rejects.toMatchObject({
      status: 403,
      code: "reauthentication_required",
      message: "Confirm your password.",
    });
  });

  it("unlinks a provider and adopts the fresh session tokens", async () => {
    const cartFlight = deferred<Response>();
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/api/cart/")) return cartFlight.promise;
      return jsonResponse(200, { access: "unlinked-access", refresh: "unlinked-refresh" });
    });
    const pendingCart = fetchCart();

    await expect(unlinkOAuthProvider("google", "current-secret")).resolves.toBeUndefined();

    const [call] = callsTo(fetchMock, "/api/auth/oauth/google/");
    expect(call[1]?.method).toBe("DELETE");
    expect(bodyOf(call)).toEqual({ password: "current-secret" });
    expect(headersOf(call).Authorization).toBe("Bearer old-access");
    expect(stored()).toEqual({
      access: "unlinked-access",
      refresh: "unlinked-refresh",
      user: { ...user, social_identities: [user.social_identities[1]] },
    });
    cartFlight.resolve(jsonResponse(200, { id: 2, items: [] }));
    await expect(pendingCart).resolves.toEqual({ id: 2, items: [] });
  });

  it("keeps the session when the provider is the last way to sign in", async () => {
    stubFetch(() =>
      jsonResponse(409, { code: "last_login_method", detail: "Set a password first." }),
    );

    await expect(unlinkOAuthProvider("google")).rejects.toMatchObject({
      status: 409,
      code: "last_login_method",
    });
    expect(stored()).toEqual(storedAuth);
  });
});

describe("support message pages", () => {
  const message = {
    id: 3,
    subject: "Hi",
    body: "Hi",
    is_from_admin: false,
    admin_reply: null,
    replied_at: null,
    created_at: "2026-12-01T10:00:00Z",
  };

  it("loads one page of the customer's thread", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, {
        count: 30,
        next: "http://api.test/api/contact/my-messages/?page=3",
        previous: null,
        results: [message],
      }),
    );

    await expect(fetchMyMessagesPage(2)).resolves.toEqual({
      results: [message],
      next: "http://api.test/api/contact/my-messages/?page=3",
      count: 30,
    });
    const [url, init] = (fetchMock.mock.calls as FetchCall[])[0];
    expect(String(url)).toMatch(/\/api\/contact\/my-messages\/\?page=2$/);
    expect(headersOf([url, init]).Authorization).toBe("Bearer old-access");
  });

  it("passes the staff queue filters through", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, { count: 0, next: null, previous: null, results: [] }),
    );

    await expect(
      fetchAdminMessagesPage({ page: 3, isRead: false, userEmail: "a+b@example.com" }),
    ).resolves.toEqual({ results: [], next: null, count: 0 });
    await fetchAdminMessagesPage();

    const [filtered, plain] = (fetchMock.mock.calls as FetchCall[]).map(
      ([url]) => new URL(String(url)),
    );
    expect(filtered.pathname).toBe("/api/contact/admin/messages/");
    expect(Object.fromEntries(filtered.searchParams)).toEqual({
      page: "3",
      is_read: "false",
      user__email: "a+b@example.com",
    });
    expect(plain.search).toBe("");
  });

  it("rejects an invalid page number before calling the API", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, []));

    await expect(fetchMyMessagesPage(0)).rejects.toBeInstanceOf(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the staff unread count", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { unread_count: 7 }));

    await expect(fetchAdminUnreadCount()).resolves.toBe(7);
    expect(String((fetchMock.mock.calls as FetchCall[])[0][0])).toMatch(
      /\/api\/contact\/admin\/messages\/unread-count\/$/,
    );
  });

  it.each([{}, { unread_count: "7" }, { unread_count: -1 }, { unread_count: 1.5 }])(
    "rejects a malformed unread count %j",
    async (body) => {
      stubFetch(() => jsonResponse(200, body));
      await expect(fetchAdminUnreadCount()).rejects.toMatchObject({ status: 502 });
    },
  );
});

describe("product reviews", () => {
  const review = {
    id: 11,
    author: "Ana",
    rating: 5,
    body: "Lovely",
    created_at: "2026-11-30T09:00:00Z",
    is_mine: false,
  };
  const summary = {
    product: "Garden roses",
    rating_average: 4.5,
    rating_count: 14,
    my_review: null,
    reviews: [review],
  };

  it.each([
    [2, 2],
    [null, null],
    [undefined, null],
    ["2", null],
  ])("maps reviews_next_page %j to reviewsNextPage %j", async (nextPage, expected) => {
    stubFetch(() => jsonResponse(200, { ...summary, reviews_next_page: nextPage }));

    await expect(fetchProductSocial("5")).resolves.toEqual({
      ...summary,
      canReview: true,
      reviewsNextPage: expected,
    });
  });

  it.each([
    [true, true],
    [false, false],
    // An API deployed before the buyers-only rule does not send the field.
    [undefined, true],
  ])("maps can_review %j to canReview %j", async (canReview, expected) => {
    stubFetch(() => jsonResponse(200, { ...summary, can_review: canReview }));

    await expect(fetchProductSocial("5")).resolves.toMatchObject({ canReview: expected });
  });

  it("maps the summaries returned after posting and deleting a review", async () => {
    stubFetch(() => jsonResponse(200, { ...summary, reviews_next_page: 2 }));

    await expect(submitReview("5", { rating: 5, body: "Lovely" })).resolves.toMatchObject({
      reviewsNextPage: 2,
    });
    await expect(deleteMyReview("5")).resolves.toMatchObject({ reviewsNextPage: 2 });
  });

  it("loads older reviews one page at a time", async () => {
    const fetchMock = stubFetch(() =>
      jsonResponse(200, {
        count: 14,
        next: null,
        previous: "http://api.test/api/reviews/products/5/reviews/",
        results: [review],
      }),
    );

    await expect(fetchProductReviewsPage("5", 2)).resolves.toEqual({
      results: [review],
      next: null,
      count: 14,
    });
    expect(String((fetchMock.mock.calls as FetchCall[])[0][0])).toMatch(
      /\/api\/reviews\/products\/5\/reviews\/\?page=2$/,
    );
  });
});

describe("staff order queue", () => {
  it("asks the server for one filtered page", async () => {
    const order = { id: 41, status: "pending" };
    const fetchMock = stubFetch(() =>
      jsonResponse(200, {
        count: 31,
        next: "http://api.test/api/orders/?page=3",
        results: [order],
      }),
    );

    const page = await fetchStaffOrders({
      page: 2,
      page_size: 15,
      status: "pending",
      payment_status: "unpaid",
      delivery_zone: "none",
      assigned_courier: 7,
      city: "tashkent",
      delivery_date: "2026-12-06",
      needs_decision: true,
    });

    expect(page).toEqual({
      results: [order],
      next: "http://api.test/api/orders/?page=3",
      count: 31,
    });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/api/orders/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      page: "2",
      page_size: "15",
      status: "pending",
      payment_status: "unpaid",
      delivery_zone: "none",
      assigned_courier: "7",
      city: "tashkent",
      delivery_date: "2026-12-06",
      needs_decision: "true",
    });
    expect(headersOf(fetchMock.mock.calls[0] as FetchCall).Authorization).toBe("Bearer old-access");
  });

  it("leaves out filters that are not set", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { count: 0, next: null, results: [] }));

    await fetchStaffOrders({ status: undefined, city: "" });

    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/orders\/$/);
  });

  it.each([{ page: 0 }, { page: 1.5 }, { page_size: 0 }, { page_size: 101 }])(
    "rejects %o before calling the API",
    async (params) => {
      const fetchMock = stubFetch(() => jsonResponse(200, []));
      await expect(fetchStaffOrders(params)).rejects.toBeInstanceOf(RangeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("request language", () => {
  afterEach(() => setRequestLanguage(null));

  it("sends the storefront language so server messages match the UI", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { id: 1, items: [] }));

    setRequestLanguage("RU");
    await fetchCart();
    setRequestLanguage("UZ");
    await fetchCart();
    setRequestLanguage(null);
    await fetchCart();

    const languages = (fetchMock.mock.calls as FetchCall[]).map(
      (call) => headersOf(call)["Accept-Language"],
    );
    expect(languages).toEqual(["ru", "uz", undefined]);
  });

  it.each([
    [
      "RU",
      "Браузер заблокировал хранилище, необходимое для безопасного входа. Разрешите сохранение данных сайта и попробуйте снова.",
      "Этот вход начат в другом браузере или вкладке. Начните вход заново.",
    ],
    [
      "UZ",
      "Brauzeringiz sayt ma’lumotlarini saqlashni bloklagan, ularsiz xavfsiz kirish ishlamaydi. Ruxsat bering va qayta urinib ko‘ring.",
      "Bu kirish boshqa brauzer yoki oynada boshlangan. Kirishni qaytadan boshlang.",
    ],
  ] as const)(
    "words its own sign-in errors in %s, keeping their codes",
    async (language, storageBlocked, differentBrowser) => {
      const fetchMock = stubFetch(() => jsonResponse(200, storedAuth));
      setRequestLanguage(language);

      await expect(completeOAuth("attacker-code", "a".repeat(43))).rejects.toMatchObject({
        status: 400,
        code: "oauth_verifier_missing",
        message: differentBrowser,
      });
      expect(fetchMock).not.toHaveBeenCalled();

      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
      await expect(beginOAuthSignIn("google")).rejects.toThrow(storageBlocked);
    },
  );

  it("goes back to English when the language is cleared", async () => {
    stubFetch(() => jsonResponse(200, storedAuth));
    setRequestLanguage("UZ");
    setRequestLanguage(null);
    await expect(completeOAuth("attacker-code", "a".repeat(43))).rejects.toMatchObject({
      message: OAUTH_DIFFERENT_BROWSER_MESSAGE,
    });
  });
});
