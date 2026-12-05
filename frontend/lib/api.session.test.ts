// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  completeOAuth,
  fetchCart,
  fetchProfile,
  login,
  logout,
  refreshCurrentUser,
  requestEmailVerification,
  setAccountPassword,
  subscribeSessionEnd,
  verifyEmail,
  type SessionEndReason,
} from "./api";

const authKey = "bloompetal:auth";
const oauthVerifiersKey = "bloompetal:oauth-verifiers:v1";
const user = { id: 1, username: "petal", email: "petal@example.com", has_password: false };
const storedAuth = { access: "old-access", refresh: "old-refresh", user };

type FetchCall = [RequestInfo | URL, RequestInit | undefined];
type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;

function jsonResponse(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function stubFetch(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: { mock: { calls: unknown[][] } }, suffix: string) {
  return (fetchMock.mock.calls as FetchCall[]).filter(([url]) => String(url).endsWith(suffix));
}

function bearer(init?: RequestInit) {
  return ((init?.headers ?? {}) as Record<string, string>).Authorization;
}

function bodyOf(call: FetchCall) {
  return JSON.parse(String(call[1]?.body));
}

function stored() {
  return JSON.parse(localStorage.getItem(authKey) ?? "null");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An unsigned JWT-shaped token; the client only ever reads its claims. */
function jwt(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(claims)}.signature`;
}

/** Profile reads: 401 for the expired access token, the user for any other. */
function profile(url: string, init?: RequestInit) {
  if (!url.endsWith("/api/auth/profile/")) return null;
  return bearer(init) === `Bearer ${storedAuth.access}`
    ? jsonResponse(401, { detail: "Token expired.", code: "token_not_valid" })
    : jsonResponse(200, user);
}

/** Another browser tab: a fresh copy of the module sharing this window's storage. */
async function openTab() {
  vi.resetModules();
  return import("./api");
}

/** Web Locks stand-in: one holder at a time, in request order. */
function exclusiveLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, _options: unknown, callback: () => Promise<unknown>) => {
    const run = tail.then(() => callback());
    tail = run.catch(() => undefined);
    return run;
  });
  return { request };
}

let ended: ReturnType<typeof vi.fn<(reason: SessionEndReason) => void>>;
let stopListening: () => void;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(authKey, JSON.stringify(storedAuth));
  ended = vi.fn<(reason: SessionEndReason) => void>();
  stopListening = subscribeSessionEnd(ended);
});

afterEach(() => {
  stopListening();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("sessions the server ended", () => {
  // A revoked session waits this long for a newer pair (password change, unlink).
  const REVOKED_GRACE_MS = 2000;

  it.each([
    ["token_reused", "reused"],
    ["session_revoked", "revoked"],
    ["session_expired", "expired"],
    ["token_not_valid", "expired"],
  ])("signs out locally and says why when the refresh answers %s", async (code, reason) => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(
      (url, init) => profile(url, init) ?? jsonResponse(401, { detail: "Sign in again.", code }),
    );
    const rejected = expect(fetchProfile()).rejects.toMatchObject({ status: 401, code });

    await vi.advanceTimersByTimeAsync(REVOKED_GRACE_MS);
    await rejected;

    expect(localStorage.getItem(authKey)).toBeNull();
    expect(ended).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith(reason);
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
    // No retry with dead credentials, and nothing left to revoke.
    expect(callsTo(fetchMock, "/api/auth/profile/")).toHaveLength(1);
    expect(callsTo(fetchMock, "/api/auth/logout/")).toHaveLength(0);
  });

  it("signs out without a refresh when an access token's session was revoked", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(() =>
      jsonResponse(401, { detail: "This session was ended.", code: "session_revoked" }),
    );
    let settled = false;
    const pending = fetchCart().finally(() => {
      settled = true;
    });
    const rejected = expect(pending).rejects.toMatchObject({
      status: 401,
      code: "session_revoked",
    });

    // A short grace for a new pair a password change may be storing, then sign out.
    await vi.advanceTimersByTimeAsync(REVOKED_GRACE_MS - 100);
    expect(settled).toBe(false);
    expect(stored()).toEqual(storedAuth);
    await vi.advanceTimersByTimeAsync(100);
    await rejected;

    expect(localStorage.getItem(authKey)).toBeNull();
    expect(ended).toHaveBeenCalledWith("revoked");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("signs out when the request retried after a refresh finds its session revoked", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch((url, init) => {
      if (url.endsWith("/api/auth/token/refresh/")) {
        return jsonResponse(200, { access: "new-access", refresh: "new-refresh" });
      }
      return bearer(init) === "Bearer old-access"
        ? jsonResponse(401, { code: "token_not_valid" })
        : jsonResponse(401, { code: "session_revoked", detail: "Ended." });
    });
    const rejected = expect(fetchProfile()).rejects.toMatchObject({
      status: 401,
      code: "session_revoked",
    });

    await vi.advanceTimersByTimeAsync(REVOKED_GRACE_MS);
    await rejected;

    expect(localStorage.getItem(authKey)).toBeNull();
    expect(ended).toHaveBeenCalledWith("revoked");
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
  });

  it("keeps the session when a password change stores its new pair just after the 401", async () => {
    // The server revoked the old session before the password change response arrived.
    const renewed = { access: "renewed-access", refresh: "renewed-refresh", user };
    const cart = { id: 3, items: [] };
    const fetchMock = stubFetch((_url, init) => {
      if (bearer(init) !== "Bearer old-access") return jsonResponse(200, cart);
      setTimeout(() => {
        localStorage.setItem(authKey, JSON.stringify(renewed));
        window.dispatchEvent(new StorageEvent("storage", { key: authKey }));
      }, 50);
      return jsonResponse(401, { code: "session_revoked" });
    });

    await expect(fetchCart()).resolves.toEqual(cart);

    expect(stored()).toEqual(renewed);
    expect(ended).not.toHaveBeenCalled();
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(0);
  });

  it("adopts a pair stored while a refresh was told the session is revoked", async () => {
    const renewed = { access: "renewed-access", refresh: "renewed-refresh", user };
    const fetchMock = stubFetch((url, init) => {
      const read = profile(url, init);
      if (read) return read;
      setTimeout(() => {
        localStorage.setItem(authKey, JSON.stringify(renewed));
        window.dispatchEvent(new StorageEvent("storage", { key: authKey }));
      }, 50);
      return jsonResponse(401, { code: "session_revoked" });
    });

    await expect(fetchProfile()).resolves.toEqual(user);

    expect(stored()).toEqual(renewed);
    expect(ended).not.toHaveBeenCalled();
    expect(callsTo(fetchMock, "/api/auth/profile/").map(([, init]) => bearer(init))).toEqual([
      "Bearer old-access",
      "Bearer renewed-access",
    ]);
  });

  it("retries with credentials stored while the request was out, instead of signing out", async () => {
    // A password change in another tab revoked the old session and stored a new one.
    const renewed = { access: "renewed-access", refresh: "renewed-refresh", user };
    const cart = { id: 3, items: [] };
    const fetchMock = stubFetch((_url, init) => {
      if (bearer(init) === "Bearer old-access") {
        localStorage.setItem(authKey, JSON.stringify(renewed));
        return jsonResponse(401, { code: "session_revoked" });
      }
      return jsonResponse(200, cart);
    });

    await expect(fetchCart()).resolves.toEqual(cart);

    expect(stored()).toEqual(renewed);
    expect(ended).not.toHaveBeenCalled();
    expect(bearer((fetchMock.mock.calls as FetchCall[])[1][1])).toBe("Bearer renewed-access");
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(0);
  });

  it("leaves another account alone when a revoked request finishes after a switch", async () => {
    const other = { access: "other-access", refresh: "other-refresh", user: { ...user, id: 9 } };
    const flight = deferred<Response>();
    stubFetch(() => flight.promise);
    const pending = fetchCart();
    const rejected = expect(pending).rejects.toMatchObject({ status: 409, code: "auth_changed" });

    localStorage.setItem(authKey, JSON.stringify(other));
    flight.resolve(jsonResponse(401, { code: "session_revoked" }));

    await rejected;
    expect(stored()).toEqual(other);
    expect(ended).not.toHaveBeenCalled();
  });

  it("does not announce a session end when the visitor signs out here", async () => {
    stubFetch(() => jsonResponse(200, {}));

    await logout();

    expect(localStorage.getItem(authKey)).toBeNull();
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("refresh tokens rotated by another tab", () => {
  it("continues with the pair another tab stores after a token_rotated answer", async () => {
    const otherTab = { access: "tab-access", refresh: "tab-refresh", user };
    const fetchMock = stubFetch((url, init) => {
      const read = profile(url, init);
      if (read) return read;
      // The other tab rotated this token first and stores its pair a moment later.
      setTimeout(() => {
        localStorage.setItem(authKey, JSON.stringify(otherTab));
        window.dispatchEvent(new StorageEvent("storage", { key: authKey }));
      }, 30);
      return jsonResponse(401, { detail: "Already rotated.", code: "token_rotated" });
    });

    await expect(fetchProfile()).resolves.toEqual(user);

    expect(stored()).toEqual(otherTab);
    expect(ended).not.toHaveBeenCalled();
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
    const reads = callsTo(fetchMock, "/api/auth/profile/");
    expect(reads.map(([, init]) => bearer(init))).toEqual([
      "Bearer old-access",
      "Bearer tab-access",
    ]);
  });

  it("keeps the session when no newer pair appears after token_rotated", async () => {
    vi.useFakeTimers();
    stubFetch((url, init) => profile(url, init) ?? jsonResponse(401, { code: "token_rotated" }));
    let settled = false;
    const pending = fetchProfile().finally(() => {
      settled = true;
    });
    const rejected = expect(pending).rejects.toMatchObject({ status: 401, code: "token_rotated" });

    await vi.advanceTimersByTimeAsync(1900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);

    await rejected;
    expect(stored()).toEqual(storedAuth);
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("one tab rotates at a time", () => {
  it("lets only one of two tabs rotate the shared refresh token", async () => {
    const locks = exclusiveLocks();
    vi.stubGlobal("navigator", { locks });
    let rotations = 0;
    const fetchMock = stubFetch(async (url, init) => {
      const read = profile(url, init);
      if (read) return read;
      rotations += 1;
      await delay(10);
      // A strict server: presenting the rotated token again ends the session.
      return rotations === 1
        ? jsonResponse(200, { access: "new-access", refresh: "new-refresh" })
        : jsonResponse(401, { code: "token_reused" });
    });
    const tabA = await openTab();
    const tabB = await openTab();

    await expect(Promise.all([tabA.fetchProfile(), tabB.fetchProfile()])).resolves.toEqual([
      user,
      user,
    ]);

    expect(locks.request).toHaveBeenCalledTimes(2);
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
    expect(stored()).toMatchObject({ access: "new-access", refresh: "new-refresh" });
  });

  it("falls back to rotating without a lock where the Web Locks API is missing", async () => {
    vi.stubGlobal("navigator", {});
    let rotations = 0;
    const fetchMock = stubFetch(async (url, init) => {
      const read = profile(url, init);
      if (read) return read;
      rotations += 1;
      if (rotations === 1) {
        await delay(20);
        return jsonResponse(200, { access: "new-access", refresh: "new-refresh" });
      }
      // The second tab presented the same token inside the server's grace window.
      return jsonResponse(401, { code: "token_rotated" });
    });
    const tabA = await openTab();
    const tabB = await openTab();

    await expect(Promise.all([tabA.fetchProfile(), tabB.fetchProfile()])).resolves.toEqual([
      user,
      user,
    ]);

    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(2);
    expect(stored()).toMatchObject({ access: "new-access", refresh: "new-refresh" });
    const retried = callsTo(fetchMock, "/api/auth/profile/").slice(2);
    expect(retried.map(([, init]) => bearer(init))).toEqual([
      "Bearer new-access",
      "Bearer new-access",
    ]);
  });

  it("rotates without the lock when the lock manager refuses the request", async () => {
    const request = vi.fn(async () => {
      throw new DOMException("Locks are not allowed here.", "SecurityError");
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const fetchMock = stubFetch(
      (url, init) =>
        profile(url, init) ?? jsonResponse(200, { access: "new-access", refresh: "new-refresh" }),
    );

    await expect(fetchProfile()).resolves.toEqual(user);

    expect(request).toHaveBeenCalledOnce();
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
    expect(stored().refresh).toBe("new-refresh");
  });

  it("stops waiting for a lock that another tab holds too long", async () => {
    vi.useFakeTimers();
    const request = vi.fn(
      (_name: string, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () =>
            reject(new DOMException("Gave up waiting.", "AbortError")),
          );
        }),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    const fetchMock = stubFetch(
      (url, init) =>
        profile(url, init) ?? jsonResponse(200, { access: "new-access", refresh: "new-refresh" }),
    );
    const pending = fetchProfile();

    await vi.advanceTimersByTimeAsync(14_000);
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toEqual(user);
    expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1);
  });
});

describe("refresh results that are not kept", () => {
  const first = {
    access: jwt({ sid: "s1", jti: "a0" }),
    refresh: jwt({ sid: "s1", jti: "r0" }),
    user,
  };
  const rotated = { access: jwt({ sid: "s1", jti: "a1" }), refresh: jwt({ sid: "s1", jti: "r1" }) };

  /** A refresh that finishes after `replacement` was stored in this browser. */
  async function refreshOvertakenBy(replacement: typeof first) {
    localStorage.setItem(authKey, JSON.stringify(first));
    const refreshFlight = deferred<Response>();
    const fetchMock = stubFetch((url, init) => {
      if (url.endsWith("/api/auth/token/refresh/")) return refreshFlight.promise;
      if (url.endsWith("/api/auth/logout/")) return jsonResponse(200, {});
      return bearer(init) === `Bearer ${first.access}`
        ? jsonResponse(401, { code: "token_not_valid" })
        : jsonResponse(200, user);
    });
    const pending = fetchProfile();
    await vi.waitFor(() => expect(callsTo(fetchMock, "/api/auth/token/refresh/")).toHaveLength(1));
    localStorage.setItem(authKey, JSON.stringify(replacement));
    refreshFlight.resolve(jsonResponse(200, rotated));
    await expect(pending).resolves.toEqual(user);
    expect(stored()).toEqual(replacement);
    return fetchMock;
  }

  it("never ends the stored session by revoking a token from that same session", async () => {
    const sameSession = {
      access: jwt({ sid: "s1", jti: "a2" }),
      refresh: jwt({ sid: "s1", jti: "r2" }),
      user,
    };

    const fetchMock = await refreshOvertakenBy(sameSession);

    await delay(0);
    expect(callsTo(fetchMock, "/api/auth/logout/")).toHaveLength(0);
  });

  it("still revokes a discarded token that belongs to another session", async () => {
    const newSession = {
      access: jwt({ sid: "s2", jti: "a0" }),
      refresh: jwt({ sid: "s2", jti: "r0" }),
      user,
    };

    const fetchMock = await refreshOvertakenBy(newSession);

    await vi.waitFor(() =>
      expect(callsTo(fetchMock, "/api/auth/logout/").map(bodyOf)).toEqual([
        { refresh: rotated.refresh },
      ]),
    );
  });
});

describe("signing in over a stored session", () => {
  const clientChallenge = "c".repeat(43);
  const current = {
    access: jwt({ sid: "s1", jti: "a0" }),
    refresh: jwt({ sid: "s1", jti: "r0" }),
    user,
  };
  const pair = (sid: string, account: { id: number; username: string; email: string } = user) => ({
    access: jwt({ sid, jti: "a9" }),
    refresh: jwt({ sid, jti: "r9" }),
    user: account,
  });

  beforeEach(() => {
    localStorage.setItem(authKey, JSON.stringify(current));
    sessionStorage.setItem(
      oauthVerifiersKey,
      JSON.stringify({ [clientChallenge]: { verifier: "v".repeat(43), createdAt: Date.now() } }),
    );
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  /** Sign in with a response of `signedIn`; logout calls record what was stored at the time. */
  function signInAnswering(signedIn: ReturnType<typeof pair>) {
    const storedWhenRevoked: unknown[] = [];
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/api/auth/logout/")) {
        storedWhenRevoked.push(stored());
        return jsonResponse(200, {});
      }
      return jsonResponse(200, signedIn);
    });
    return { fetchMock, storedWhenRevoked };
  }

  it.each([
    ["signing in again with a provider", () => completeOAuth("one-time-code", clientChallenge)],
    ["a password sign-in", () => login("petal@example.com", "a-password-1")],
  ])("ends the replaced session on the server after %s", async (_name, signIn) => {
    const signedIn = pair("s2");
    const { fetchMock, storedWhenRevoked } = signInAnswering(signedIn);

    await expect(signIn()).resolves.toEqual(user);

    expect(stored()).toEqual(signedIn);
    await vi.waitFor(() =>
      expect(callsTo(fetchMock, "/api/auth/logout/").map(bodyOf)).toEqual([
        { refresh: current.refresh },
      ]),
    );
    // Other tabs already hold the new pair when the old session stops working.
    expect(storedWhenRevoked).toEqual([signedIn]);
  });

  it("ends the replaced session when another account signs in", async () => {
    const other = { id: 2, username: "fern", email: "fern@example.com" };
    const { fetchMock } = signInAnswering(pair("s2", other));

    await completeOAuth("one-time-code", clientChallenge);

    await vi.waitFor(() =>
      expect(callsTo(fetchMock, "/api/auth/logout/").map(bodyOf)).toEqual([
        { refresh: current.refresh },
      ]),
    );
  });

  it("never revokes the session it just stored", async () => {
    const { fetchMock } = signInAnswering(pair("s1"));

    await completeOAuth("one-time-code", clientChallenge);

    await delay(0);
    expect(callsTo(fetchMock, "/api/auth/logout/")).toHaveLength(0);
  });

  it("has nothing to revoke when signing in from the signed-out state", async () => {
    localStorage.removeItem(authKey);
    const { fetchMock } = signInAnswering(pair("s2"));

    await completeOAuth("one-time-code", clientChallenge);

    await delay(0);
    expect(callsTo(fetchMock, "/api/auth/logout/")).toHaveLength(0);
  });
});

describe("rate-limited requests", () => {
  it("exposes how long a rate-limited sign-in must wait", async () => {
    stubFetch(() =>
      jsonResponse(
        429,
        { detail: "Too many failed sign-in attempts.", code: "login_rate_limited" },
        { "Retry-After": "120" },
      ),
    );

    const error = await login("petal@example.com", "wrong").catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: "login_rate_limited", retryAfter: 120 });
    expect(stored()).toEqual(storedAuth);
  });

  it("reads a Retry-After date", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 5, 12, 0, 0) });
    const later = new Date(Date.UTC(2026, 11, 5, 12, 1, 30)).toUTCString();
    stubFetch(() => jsonResponse(429, { code: "login_rate_limited" }, { "Retry-After": later }));

    await expect(login("petal@example.com", "wrong")).rejects.toMatchObject({ retryAfter: 90 });
  });

  it.each([undefined, "soon", "-5"])(
    "leaves the wait unknown for Retry-After %j",
    async (value) => {
      stubFetch(() =>
        jsonResponse(429, { code: "login_rate_limited" }, value ? { "Retry-After": value } : {}),
      );

      const error = await login("petal@example.com", "wrong").catch((reason: unknown) => reason);
      expect((error as ApiError).retryAfter).toBeUndefined();
    },
  );
});

describe("email verification", () => {
  it("confirms an address with the link's token and no credentials", async () => {
    const fetchMock = stubFetch(() => jsonResponse(200, { email_verified: true }));

    await expect(verifyEmail("signed-token")).resolves.toBeUndefined();

    const [call] = callsTo(fetchMock, "/api/auth/email/verify/");
    expect(call[1]?.method).toBe("POST");
    expect(bodyOf(call)).toEqual({ token: "signed-token" });
    expect(bearer(call[1])).toBeUndefined();
  });

  it.each(["invalid_token", "expired_token"])("rejects a %s link", async (code) => {
    stubFetch(() => jsonResponse(400, { code, detail: "No." }));

    await expect(verifyEmail("bad")).rejects.toMatchObject({ status: 400, code });
  });

  it("asks for a new link as the signed-in account", async () => {
    const fetchMock = stubFetch(() => jsonResponse(202, {}));

    await expect(requestEmailVerification()).resolves.toBeUndefined();

    const [call] = callsTo(fetchMock, "/api/auth/email/verification/");
    expect(call[1]?.method).toBe("POST");
    expect(bearer(call[1])).toBe("Bearer old-access");
  });

  it("marks the stored user verified when the server says the address already is", async () => {
    stubFetch(() => jsonResponse(409, { code: "already_verified", detail: "Already confirmed." }));

    await expect(requestEmailVerification()).rejects.toMatchObject({ code: "already_verified" });

    expect(stored()).toEqual({ ...storedAuth, user: { ...user, email_verified: true } });
  });

  it.each(["first", "last"])(
    "reads the account again after confirming, even when an earlier profile read answers %s",
    async (order) => {
      const unconfirmed = { ...storedAuth, user: { ...user, email_verified: false } };
      localStorage.setItem(authKey, JSON.stringify(unconfirmed));
      const earlierRead = deferred<Response>();
      let profileReads = 0;
      const fetchMock = stubFetch((url) => {
        if (url.endsWith("/api/auth/email/verify/")) {
          return jsonResponse(200, { email_verified: true });
        }
        profileReads += 1;
        // The store's on-load read reached the row before the confirmation committed.
        return profileReads === 1
          ? earlierRead.promise
          : jsonResponse(200, { ...user, email_verified: true });
      });
      const answerEarlierRead = () =>
        earlierRead.resolve(jsonResponse(200, { ...user, email_verified: false }));

      const onLoad = refreshCurrentUser();
      await verifyEmail("signed-token");
      const afterConfirming = refreshCurrentUser();

      await vi.waitFor(() => expect(callsTo(fetchMock, "/api/auth/profile/")).toHaveLength(2));
      if (order === "first") answerEarlierRead();
      await expect(afterConfirming).resolves.toMatchObject({ email_verified: true });
      if (order === "last") answerEarlierRead();
      await onLoad;
      expect(stored().user.email_verified).toBe(true);
    },
  );

  it.each([
    [503, { code: "email_unavailable", detail: "Email is not available." }],
    [429, { detail: "Request was throttled." }],
  ])("keeps the stored user after a %s", async (status, body) => {
    stubFetch(() => jsonResponse(status, body, { "Retry-After": "30" }));

    await expect(requestEmailVerification()).rejects.toMatchObject({ status });
    expect(stored()).toEqual(storedAuth);
  });
});

describe("setting a first password", () => {
  it("stores the new pair without aborting this tab's in-flight requests", async () => {
    const cartFlight = deferred<Response>();
    const cart = { id: 4, items: [] };
    const fetchMock = stubFetch((url) => {
      if (url.endsWith("/api/cart/")) return cartFlight.promise;
      return jsonResponse(200, { access: "set-access", refresh: "set-refresh" });
    });
    const pendingCart = fetchCart();

    await expect(setAccountPassword("a-new-password-1")).resolves.toBeUndefined();

    expect(bodyOf(callsTo(fetchMock, "/api/auth/profile/password/set/")[0])).toEqual({
      new_password: "a-new-password-1",
    });
    expect(stored()).toEqual({
      access: "set-access",
      refresh: "set-refresh",
      user: { ...user, has_password: true },
    });
    cartFlight.resolve(jsonResponse(200, cart));
    await expect(pendingCart).resolves.toEqual(cart);
  });

  it.each([
    [403, { code: "reauthentication_required", detail: "Sign in again." }],
    [400, { new_password: ["This password is too common."] }],
  ])("keeps the session after a %s", async (status, body) => {
    stubFetch(() => jsonResponse(status, body));

    await expect(setAccountPassword("password")).rejects.toMatchObject({ status });
    expect(stored()).toEqual(storedAuth);
  });

  it("marks the stored user when the account already has a password", async () => {
    stubFetch(() => jsonResponse(409, { code: "password_already_set", detail: "Already set." }));

    await expect(setAccountPassword("a-new-password-1")).rejects.toMatchObject({
      code: "password_already_set",
    });
    expect(stored()).toEqual({ ...storedAuth, user: { ...user, has_password: true } });
  });
});
