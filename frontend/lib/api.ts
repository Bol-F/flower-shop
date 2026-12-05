/**
 * Thin client for the Django REST backend (apps.users + apps.contact).
 * Tokens live in localStorage and are refreshed once on 401, mirroring
 * what SimpleJWT expects. All functions throw ApiError on failure so
 * UI code can show field-level messages from DRF serializers.
 */

function resolveApiBase() {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (
    configured &&
    configured !== "http://localhost:8000" &&
    configured !== "http://127.0.0.1:8000"
  ) {
    return configured.replace(/\/$/, "");
  }

  if (typeof window !== "undefined") {
    const { hostname, protocol } = window.location;
    if (hostname !== "localhost" && hostname !== "127.0.0.1") {
      // Never guess an insecure production API origin. Same-origin deployments
      // work without configuration; split deployments must set NEXT_PUBLIC_API_URL.
      return `${protocol}//${window.location.host}`;
    }
  }

  return (configured ?? "http://localhost:8000").replace(/\/$/, "");
}

export const API_BASE = resolveApiBase();

const AUTH_KEY = "bloompetal:auth";
const AUTH_CHANGED_EVENT = "bloompetal:auth-changed";

// The storefront language, sent as Accept-Language so server-side messages
// (validation errors, stock and limit notices) match the UI, not the browser.
let requestLanguage: string | null = null;

/** Called by the store whenever the visitor's interface language is known or changes. */
export function setRequestLanguage(language: "EN" | "RU" | "UZ" | null) {
  requestLanguage = language ? language.toLowerCase() : null;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  phone: string;
  address: string;
  bio: string;
  city: string;
  language: "EN" | "RU" | "UZ";
  currency: "USD" | "UZS";
  loyalty_points: number;
  is_staff: boolean;
  date_joined: string;
  /** False for accounts created through OAuth that never set a password. */
  has_password?: boolean;
  social_identities?: Array<{
    provider: OAuthProvider;
    email: string;
    email_verified: boolean;
  }>;
}

export type OAuthProvider = "google" | "github" | "microsoft";

export interface OAuthProviderAvailability {
  id: OAuthProvider;
  enabled: boolean;
}

export interface SupportMessage {
  id: number;
  subject: string;
  body: string;
  is_from_admin: boolean;
  admin_reply: string | null;
  replied_at: string | null;
  created_at: string;
}

export interface AdminSupportMessage extends SupportMessage {
  user_email: string;
  user_username: string;
  is_read: boolean;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

/** One page of a DRF list endpoint. `next` is the server's next-page URL. */
export interface Paged<T> {
  results: T[];
  next: string | null;
  count: number;
}

export interface ApiCategory {
  id: number;
  name: string;
  slug: string;
  description: string;
  image: string | null;
  product_count: number;
}

export interface ApiProductBase {
  id: number;
  name: string;
  slug: string;
  price: string;
  image: string | null;
  category_name: string | null;
  city_name: string | null;
  city_slug: string | null;
  vendor_name: string | null;
  vendor_slug: string | null;
  stock_quantity: number;
  is_available: boolean;
  is_in_stock: boolean;
  is_low_stock: boolean;
  stock_status: "in_stock" | "low_stock" | "out_of_stock" | "unavailable";
  rating_average: number | null;
  rating_count: number;
  created_at: string;
}

export interface ApiProductListItem extends ApiProductBase {
  category: number | null;
}

export interface ApiProductDetail extends ApiProductBase {
  description: string;
  category: ApiCategory | null;
  stock: number;
  low_stock_threshold: number;
  created_at: string;
  updated_at: string;
}

export interface ApiCartItem {
  id: number;
  product: ApiProductListItem;
  quantity: number;
  subtotal: string;
}

export interface ApiCart {
  id: number;
  items: ApiCartItem[];
  total_price: string;
  total_items: number;
  updated_at: string;
}

export interface GuestSelectionMergePayload {
  merge_id: string;
  items: Array<{ product_slug: string; quantity: number }>;
  wishlist: string[];
}

export interface GuestSelectionMergeResult {
  cart: ApiCart;
  wishlist: ApiProductListItem[];
  adjusted_products: string[];
  unavailable_products: string[];
}

export interface ApiOrderItem {
  id: number;
  product: number | null;
  product_name: string;
  product_price: string;
  quantity: number;
  subtotal: string;
}

export type ApiOrderStatus =
  | "pending"
  | "confirmed"
  | "preparing"
  | "courier_picked_up"
  | "processing"
  | "shipped"
  | "delivered"
  | "cancelled";

export interface ApiOrderStatusStep {
  id: ApiOrderStatus;
  label: string;
  active: boolean;
  completed: boolean;
}

export type ApiPaymentMethod = "cash" | "card" | "online";
export type ApiPaymentStatus =
  "unpaid" | "pending" | "paid" | "failed" | "refunded" | "not_required";

export type ApiPaymentAttemptStatus =
  "created" | "pending" | "processing" | "paid" | "failed" | "cancelled" | "refunded";

export interface ApiPaymentAttempt {
  id: string;
  order_id: number;
  provider: "test" | "payme" | "click" | "cash";
  amount: string;
  currency: "UZS";
  status: ApiPaymentAttemptStatus;
  checkout_url: string;
  provider_reference: string;
  failure_code: string;
  failure_message: string;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiPaymentOption {
  id: "cash" | "test" | "payme" | "click";
  payment_method: ApiPaymentMethod;
  provider: "cash" | "test" | "payme" | "click";
  label: string;
  detail: string;
  enabled: boolean;
  test_mode: boolean;
}

export interface ApiDeliveryZone {
  id: number;
  name: string;
  city: string;
  city_slug: string;
  fee: string;
  free_delivery_threshold?: string;
  is_active: boolean;
  requires_manual_confirmation: boolean;
  description: string;
}

export interface ApiNotificationLog {
  id: number;
  event_type: string;
  event: string;
  event_display: string;
  channel: string;
  channel_display: string;
  recipient: string;
  subject: string;
  status: string;
  status_display: string;
  message: string;
  error_message: string;
  error: string;
  related_order_id: number | null;
  created_at: string;
  sent_at: string | null;
}

export interface ApiOrder {
  id: number;
  status: ApiOrderStatus;
  status_display: string;
  status_timeline: ApiOrderStatusStep[];
  user_email: string;
  user_username: string;
  city_name: string | null;
  city_slug: string | null;
  vendor_name: string | null;
  vendor_slug: string | null;
  subtotal_price: string;
  total_price: string;
  shipping_address: string;
  phone: string;
  payment_method: ApiPaymentMethod;
  payment_method_display: string;
  payment_status: ApiPaymentStatus;
  payment_status_display: string;
  payment_provider: string;
  payment_reference: string;
  paid_at: string | null;
  promo_code: number | null;
  discount_amount: string;
  loyalty_points_earned: number;
  delivery_address: string;
  delivery_lat: string | null;
  delivery_lng: string | null;
  delivery_date: string | null;
  delivery_time_slot: string;
  delivery_time_slot_display: string;
  delivery_zone: ApiDeliveryZone | null;
  delivery_requires_confirmation: boolean;
  assigned_courier_id: number | null;
  assigned_courier_name: string | null;
  courier_assigned_at: string | null;
  courier_picked_up_at: string | null;
  delivered_at: string | null;
  recipient_name: string;
  recipient_phone: string;
  gift_note: string;
  call_recipient_before_delivery: boolean;
  delivery_fee: string;
  notes: string;
  items: ApiOrderItem[];
  notification_logs: ApiNotificationLog[];
  latest_payment: ApiPaymentAttempt | null;
  created_at: string;
  updated_at: string;
}

export interface ApiAdminProductSummary {
  id: number;
  name: string;
  slug: string;
  stock: number;
  low_stock_threshold: number;
  is_available: boolean;
  stock_status: ApiProductBase["stock_status"];
}

export interface ApiBestSellingProduct {
  product_name: string;
  quantity_sold: number;
  revenue: string;
}

export interface ApiCity {
  id: number;
  name: string;
  slug: string;
  country: string;
  currency: "UZS" | "USD";
  is_active: boolean;
  default_delivery_fee: string;
  free_delivery_threshold: string;
}

export interface ApiCourier {
  id: number;
  user: number;
  user_email: string;
  user_username: string;
  phone: string;
  city: ApiCity | null;
  is_active: boolean;
  current_status: "available" | "busy" | "offline";
  created_at: string;
}

export interface ApiDashboardCount {
  status?: string;
  payment_status?: string;
  city?: string;
  count: number;
}

export interface ApiRevenueByDay {
  date: string | null;
  revenue: string;
  orders: number;
}

export interface ApiTopCustomer {
  email: string;
  username: string;
  orders: number;
  revenue: string;
}

export interface ApiAdminDashboard {
  today_orders: number;
  pending_orders: number;
  confirmed_orders: number;
  preparing_orders: number;
  delivered_orders: number;
  total_revenue_today: string;
  total_revenue_month: string;
  low_stock_products: ApiAdminProductSummary[];
  out_of_stock_products: ApiAdminProductSummary[];
  unavailable_products: ApiAdminProductSummary[];
  best_selling_products: ApiBestSellingProduct[];
  revenue_by_day: ApiRevenueByDay[];
  orders_by_status: ApiDashboardCount[];
  payment_status_summary: ApiDashboardCount[];
  city_order_summary: ApiDashboardCount[];
  top_customers: ApiTopCustomer[];
  delivery_queue: ApiOrder[];
}

interface StoredAuth {
  access: string;
  refresh: string;
  user: AuthUser;
}

interface AuthSnapshot {
  userId: number | undefined;
  generation: number;
}

type RefreshResult =
  | { status: "ok"; access: string; refresh?: string }
  | { status: "invalid" }
  | { status: "retryable"; error: ApiError | OfflineError };

let volatileAuth: StoredAuth | null = null;
let useVolatileAuth = false;
// Explicit login/logout changes invalidate in-flight work; token refresh and
// profile updates remain part of the same session and must not invalidate it.
let authGeneration = 0;
let refreshFlight: {
  token: string;
  userId: number;
  generation: number;
  promise: Promise<StoredAuth | null>;
} | null = null;
let currentUserRefresh: {
  userId: number;
  generation: number;
  /** userWrites and the stored user when the read started. */
  writes: number;
  user: string;
  promise: Promise<AuthUser | null>;
} | null = null;
// Counts users stored from writes (profile save, link, unlink, password change,
// sign-in). Those keep the auth generation, so a background profile read that
// started before one must notice it rather than store its older copy.
let userWrites = 0;

function noteUserWrite() {
  userWrites += 1;
  // A later refreshCurrentUser() must read again, not reuse a read from before the write.
  currentUserRefresh = null;
}

const MAX_ERROR_DEPTH = 8;

/**
 * First human-readable message in a DRF error body: `detail`, then
 * `non_field_errors`, then the first field error, descending into nested
 * serializer errors such as {"items": [{}, {"quantity": ["..."]}]}.
 */
function errorBodyMessage(value: unknown, depth = 0): string | undefined {
  if (depth > MAX_ERROR_DEPTH) return undefined;
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const message = errorBodyMessage(item, depth + 1);
      if (message) return message;
    }
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const body = value as Record<string, unknown>;
  for (const key of ["detail", "non_field_errors"]) {
    const message = errorBodyMessage(body[key], depth + 1);
    if (message) return message;
  }
  for (const [key, field] of Object.entries(body)) {
    if (key === "detail" || key === "non_field_errors") continue;
    // A string `code` is DRF's machine-readable error code, not copy for people.
    if (key === "code" && typeof field === "string") continue;
    const message = errorBodyMessage(field, depth + 1);
    if (message) return message;
  }
  return undefined;
}

export class ApiError extends Error {
  /** DRF error payload, e.g. {email: ["..."], password: ["..."]} */
  details: Record<string, unknown>;
  status: number;
  /** Machine-readable backend code, e.g. "reauthentication_required". */
  code?: string;

  constructor(status: number, details: Record<string, unknown>) {
    super(errorBodyMessage(details) ?? `Request failed (${status})`);
    this.status = status;
    this.details = details;
    if (typeof details.code === "string") this.code = details.code;
  }
}

/** thrown when the backend can't be reached at all */
export class OfflineError extends Error {
  constructor() {
    super("Can't reach the server. Is the backend running?");
  }
}

/**
 * Human message for any error thrown by this module. Uses the server's own
 * text when the body has one; otherwise `fallback` (also used when offline).
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof OfflineError) return fallback;
  if (error instanceof ApiError) return errorBodyMessage(error.details) ?? fallback;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

function accountChangedError() {
  return new ApiError(409, {
    code: "auth_changed",
    detail: "Your account changed while this request was in progress. Please try again.",
  });
}

function authSnapshot(): AuthSnapshot {
  return { userId: loadAuth()?.user.id, generation: authGeneration };
}

function assertCurrentAccount(snapshot: AuthSnapshot) {
  if (loadAuth()?.user.id !== snapshot.userId || authGeneration !== snapshot.generation) {
    throw accountChangedError();
  }
}

function saveCurrentUser(user: AuthUser, snapshot: AuthSnapshot): AuthUser {
  assertCurrentAccount(snapshot);
  const current = loadAuth();
  if (!current) throw accountChangedError();
  if (!user || user.id !== snapshot.userId) {
    throw new ApiError(502, { detail: "The account response did not match the signed-in user." });
  }
  // A concurrent refresh may have rotated either token while the profile was loading.
  noteUserWrite();
  saveAuth({ ...current, user });
  return user;
}

function completeAuthentication(data: unknown, snapshot: AuthSnapshot): AuthUser {
  assertCurrentAccount(snapshot);
  if (!isStoredAuth(data)) {
    throw new ApiError(502, { detail: "The sign-in response was invalid. Please try again." });
  }
  noteUserWrite();
  saveAuth(data, true);
  return data.user;
}

export function loadAuth(): StoredAuth | null {
  if (typeof window === "undefined") return null;
  if (useVolatileAuth) return volatileAuth;
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const auth = isStoredAuth(parsed) ? parsed : null;
    volatileAuth = auth;
    return auth;
  } catch {
    useVolatileAuth = true;
    return volatileAuth;
  }
}

function isStoredAuth(value: unknown): value is StoredAuth {
  if (!value || typeof value !== "object") return false;
  const auth = value as Partial<StoredAuth>;
  return (
    typeof auth.access === "string" &&
    Boolean(auth.access.trim()) &&
    typeof auth.refresh === "string" &&
    Boolean(auth.refresh.trim()) &&
    Boolean(auth.user) &&
    typeof auth.user?.id === "number" &&
    typeof auth.user?.username === "string" &&
    typeof auth.user?.email === "string"
  );
}

async function responseDetails(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    // DRF renders `raise ValidationError("text")` as a bare list of messages.
    const messages = (Array.isArray(parsed) ? parsed : [parsed])
      .map((item) => errorBodyMessage(item))
      .filter((message): message is string => Boolean(message));
    return messages.length ? { detail: messages.join(" ") } : {};
  } catch {
    return {};
  }
}

function isTokenPair(value: unknown): value is { access: string; refresh: string } {
  if (!value || typeof value !== "object") return false;
  const pair = value as { access?: unknown; refresh?: unknown };
  return (
    typeof pair.access === "string" &&
    Boolean(pair.access.trim()) &&
    typeof pair.refresh === "string" &&
    Boolean(pair.refresh.trim())
  );
}

/**
 * Store credentials re-issued for the signed-in account (password change,
 * provider unlink). The server revoked the previous refresh tokens, so a
 * response without a usable pair ends the local session instead of keeping
 * dead tokens around.
 */
function replaceSessionTokens(
  data: unknown,
  snapshot: AuthSnapshot,
  updateUser: (user: AuthUser) => AuthUser = (user) => user,
) {
  assertCurrentAccount(snapshot);
  const current = loadAuth();
  if (!current) throw accountChangedError();
  noteUserWrite();
  if (!isTokenPair(data)) {
    saveAuth(null, true);
    return;
  }
  // Same account and session: do not bump the generation or abort this tab's requests.
  saveAuth({
    ...current,
    access: data.access,
    refresh: data.refresh,
    user: updateUser(current.user),
  });
}

const LOGOUT_TIMEOUT_MS = 5000;

/** Best-effort server-side revocation of a refresh token; never throws. */
async function revokeRefreshToken(refresh: string): Promise<void> {
  const controller = typeof AbortController === "function" ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      controller?.abort();
      resolve();
    }, LOGOUT_TIMEOUT_MS);
  });
  try {
    // Plain fetch: a 401 here (already revoked or expired) must never trigger refreshAuth.
    const revoked = fetch(`${API_BASE}/api/auth/logout/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
      signal: controller?.signal,
    }).then(
      () => undefined,
      () => undefined,
    );
    await Promise.race([revoked, timedOut]);
  } catch {
    // Sign-out must never depend on the network.
  } finally {
    clearTimeout(timer);
  }
}

function saveAuth(auth: StoredAuth | null, newSession = false) {
  if (newSession) authGeneration += 1;
  volatileAuth = auth;
  if (!useVolatileAuth) {
    try {
      if (auth) localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
      else localStorage.removeItem(AUTH_KEY);
    } catch {
      // Keep the current tab usable when storage is blocked or full.
      useVolatileAuth = true;
    }
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

export function subscribeAuth(listener: (auth: StoredAuth | null) => void) {
  const notify = () => listener(loadAuth());
  const syncFromStorage = (event: StorageEvent) => {
    if (event.key !== AUTH_KEY && event.key !== null) return;
    const previousUserId = volatileAuth?.user.id;
    useVolatileAuth = false;
    volatileAuth = null;
    if (loadAuth()?.user.id !== previousUserId) authGeneration += 1;
    notify();
  };
  window.addEventListener(AUTH_CHANGED_EVENT, notify);
  window.addEventListener("storage", syncFromStorage);
  return () => {
    window.removeEventListener(AUTH_CHANGED_EVENT, notify);
    window.removeEventListener("storage", syncFromStorage);
  };
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<T> {
  const { method = "GET", body, auth = false } = options;
  let stored = auth ? loadAuth() : null;
  const snapshot = { userId: stored?.user.id, generation: authGeneration };
  const assertRequestAccount = () => {
    if (auth) assertCurrentAccount(snapshot);
  };

  const doFetch = async (access?: string) => {
    try {
      return await fetch(`${API_BASE}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(access ? { Authorization: `Bearer ${access}` } : {}),
          ...(requestLanguage ? { "Accept-Language": requestLanguage } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      assertRequestAccount();
      throw new OfflineError();
    }
  };

  let res = await doFetch(stored?.access);
  assertRequestAccount();

  // expired access token → refresh once and retry
  if (res.status === 401 && stored?.refresh) {
    const refreshed = await refreshAuth(stored);
    assertRequestAccount();
    if (refreshed) {
      if (refreshed.user.id !== snapshot.userId) throw accountChangedError();
      stored = refreshed;
      res = await doFetch(stored.access);
      assertRequestAccount();
    }
  }

  if (!res.ok) {
    const details = await responseDetails(res);
    assertRequestAccount();
    throw new ApiError(res.status, details);
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json()) as T;
  assertRequestAccount();
  return data;
}

async function refreshAuth(stored: StoredAuth): Promise<StoredAuth | null> {
  if (
    refreshFlight?.token === stored.refresh &&
    refreshFlight.userId === stored.user.id &&
    refreshFlight.generation === authGeneration
  ) {
    return refreshFlight.promise;
  }

  const token = stored.refresh;
  const generation = authGeneration;
  const rotate = async () => {
    const latest = loadAuth();
    if (!latest || latest.user.id !== stored.user.id || authGeneration !== generation) return null;
    if (latest.refresh !== token || latest.access !== stored.access) return latest;
    const result = await doFetchRefresh(token);
    const current = loadAuth();
    // A rotated token that is never stored (sign-out or account switch while the
    // refresh was in flight) would otherwise stay valid on the server.
    const discard = <T>(value: T): T => {
      if (result.status === "ok" && result.refresh && result.refresh !== token) {
        void revokeRefreshToken(result.refresh);
      }
      return value;
    };
    if (authGeneration !== generation) return discard(null);

    // Another request or browser tab may already have rotated this token.
    if (current && current.user.id === stored.user.id && current.refresh !== token) {
      return discard(current);
    }
    // Never overwrite or clear a different account that signed in meanwhile.
    if (!current || current.user.id !== stored.user.id || current.refresh !== token) {
      return discard(null);
    }
    if (result.status === "retryable") throw result.error;
    if (result.status === "invalid") {
      saveAuth(null, true);
      throw new ApiError(401, { detail: "Your session expired. Please sign in again." });
    }
    const updated = {
      ...current,
      access: result.access,
      refresh: result.refresh || current.refresh,
    };
    saveAuth(updated);
    return updated;
  };
  // Serialize token rotation across tabs as well as within this module.
  // Re-read storage after acquiring the lock, so waiting tabs reuse the result.
  const promise: Promise<StoredAuth | null> = (async () => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return await navigator.locks.request("bloompetal:refresh", rotate);
    }
    return rotate();
  })();
  refreshFlight = { token, userId: stored.user.id, generation, promise };
  try {
    return await promise;
  } finally {
    if (refreshFlight?.promise === promise) refreshFlight = null;
  }
}

async function doFetchRefresh(refresh: string): Promise<RefreshResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth/token/refresh/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
    });
  } catch {
    return { status: "retryable", error: new OfflineError() };
  }

  const details = await responseDetails(res);
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) return { status: "invalid" };
    return { status: "retryable", error: new ApiError(res.status, details) };
  }
  if (typeof details.access !== "string" || !details.access.trim()) {
    return {
      status: "retryable",
      error: new ApiError(502, { detail: "The token refresh response was invalid." }),
    };
  }
  return {
    status: "ok",
    access: details.access,
    refresh: typeof details.refresh === "string" ? details.refresh : undefined,
  };
}

/* ── auth ─────────────────────────────────────────────────────── */

export async function login(email: string, password: string): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const data = await request<{ access: string; refresh: string; user: AuthUser }>(
    "/api/auth/login/",
    { method: "POST", body: { email, password } },
  );
  return completeAuthentication(data, snapshot);
}

/* OAuth sign-in is bound to the tab that started it: a random verifier stays in
 * sessionStorage and only its SHA-256 challenge travels through the provider.
 * The exchange needs the verifier, so a code minted in another browser is useless. */
const OAUTH_VERIFIERS_KEY = "bloompetal:oauth-verifiers:v1";
const OAUTH_VERIFIER_MAX_AGE_MS = 15 * 60 * 1000;
const OAUTH_BINDING_VALUE = /^[A-Za-z0-9_-]{43}$/;

export const OAUTH_DIFFERENT_BROWSER_MESSAGE =
  "This sign-in was started in a different browser or tab. Start sign-in again.";

interface PendingOAuthVerifier {
  verifier: string;
  createdAt: number;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function oauthChallengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Unexpired verifiers keyed by challenge. Throws when sessionStorage is blocked. */
function readOAuthVerifiers(): Record<string, PendingOAuthVerifier> {
  const raw = window.sessionStorage.getItem(OAUTH_VERIFIERS_KEY);
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const now = Date.now();
  const entries: Record<string, PendingOAuthVerifier> = {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return entries;
  for (const [challenge, entry] of Object.entries(parsed)) {
    if (!OAUTH_BINDING_VALUE.test(challenge) || !entry || typeof entry !== "object") continue;
    const { verifier, createdAt } = entry as Partial<PendingOAuthVerifier>;
    if (
      typeof verifier === "string" &&
      OAUTH_BINDING_VALUE.test(verifier) &&
      typeof createdAt === "number" &&
      Math.abs(now - createdAt) <= OAUTH_VERIFIER_MAX_AGE_MS
    ) {
      entries[challenge] = { verifier, createdAt };
    }
  }
  return entries;
}

function writeOAuthVerifiers(entries: Record<string, PendingOAuthVerifier>) {
  if (Object.keys(entries).length) {
    window.sessionStorage.setItem(OAUTH_VERIFIERS_KEY, JSON.stringify(entries));
  } else {
    window.sessionStorage.removeItem(OAUTH_VERIFIERS_KEY);
  }
}

function pendingOAuthVerifier(clientChallenge: string): string | null {
  if (typeof window === "undefined" || !OAUTH_BINDING_VALUE.test(clientChallenge)) return null;
  try {
    return readOAuthVerifiers()[clientChallenge]?.verifier ?? null;
  } catch {
    return null;
  }
}

function forgetOAuthVerifier(clientChallenge: string) {
  try {
    const entries = readOAuthVerifiers();
    delete entries[clientChallenge];
    writeOAuthVerifiers(entries);
  } catch {
    // Blocked storage holds nothing to forget.
  }
}

/** True when this tab started the sign-in that produced `clientChallenge`. */
export function hasPendingOAuthSignIn(clientChallenge: string): boolean {
  return pendingOAuthVerifier(clientChallenge) !== null;
}

export function oauthStartUrl(provider: OAuthProvider, next: string, clientChallenge: string) {
  const query = new URLSearchParams({ next, client_challenge: clientChallenge });
  return `${API_BASE}/api/auth/oauth/${provider}/start/?${query}`;
}

/**
 * Prepare a browser-bound OAuth sign-in and return the URL to navigate to.
 * Rejects with a readable Error when the browser cannot hold the verifier.
 */
export async function beginOAuthSignIn(
  provider: OAuthProvider,
  next = "/profile",
): Promise<string> {
  let verifier: string;
  let challenge: string;
  try {
    verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    challenge = await oauthChallengeFor(verifier);
  } catch {
    throw new Error("This browser cannot start a secure sign-in. Try another browser.");
  }
  try {
    const entries = readOAuthVerifiers();
    entries[challenge] = { verifier, createdAt: Date.now() };
    writeOAuthVerifiers(entries);
  } catch {
    throw new Error(
      "Your browser blocked the storage secure sign-in needs. Allow site data and try again.",
    );
  }
  return oauthStartUrl(provider, next, challenge);
}

export async function fetchOAuthProviders(): Promise<OAuthProviderAvailability[]> {
  const data = await request<{ providers: OAuthProviderAvailability[] }>(
    "/api/auth/oauth/providers/",
  );
  return data.providers;
}

/**
 * Redeem a sign-in code for the attempt identified by `clientChallenge`. The
 * verifier is read from this tab's sessionStorage only; it is kept for a retry
 * after 429/5xx/offline failures and dropped once the code is spent or refused.
 */
export async function completeOAuth(code: string, clientChallenge: string): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const verifier = pendingOAuthVerifier(clientChallenge);
  if (!verifier) {
    throw new ApiError(400, {
      code: "oauth_verifier_missing",
      detail: OAUTH_DIFFERENT_BROWSER_MESSAGE,
    });
  }
  let data: unknown;
  try {
    data = await request<unknown>("/api/auth/oauth/exchange/", {
      method: "POST",
      body: { code, client_verifier: verifier },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.status !== 429) {
      forgetOAuthVerifier(clientChallenge);
    }
    throw error;
  }
  forgetOAuthVerifier(clientChallenge);
  return completeAuthentication(data, snapshot);
}

export async function completeOAuthLink(linkCode: string): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const data = await request<{ user: AuthUser }>("/api/auth/oauth/link/exchange/", {
    method: "POST",
    body: { code: linkCode },
    auth: true,
  });
  return saveCurrentUser(data.user, snapshot);
}

/**
 * Start linking a provider to the signed-in account. Accounts with a password
 * must confirm it; OAuth-only accounts need a recent sign-in instead. A failed
 * step-up rejects with ApiError code "reauthentication_required".
 */
export async function startOAuthLink(provider: OAuthProvider, password?: string): Promise<string> {
  const data = await request<{ authorization_url: string }>(`/api/auth/oauth/${provider}/link/`, {
    method: "POST",
    body: password === undefined ? {} : { password },
    auth: true,
  });
  return data.authorization_url;
}

/**
 * Disconnect a provider. The server revokes every refresh token and returns a
 * fresh pair for this session, which replaces the stored one.
 */
export async function unlinkOAuthProvider(
  provider: OAuthProvider,
  password?: string,
): Promise<void> {
  const snapshot = authSnapshot();
  const data = await request<unknown>(`/api/auth/oauth/${provider}/`, {
    method: "DELETE",
    body: password === undefined ? {} : { password },
    auth: true,
  });
  replaceSessionTokens(data, snapshot, (user) => ({
    ...user,
    social_identities: (user.social_identities ?? []).filter(
      (identity) => identity.provider !== provider,
    ),
  }));
}

export interface RegisterPayload {
  username: string;
  email: string;
  password: string;
  password_confirm: string;
  phone?: string;
  address?: string;
  bio?: string;
  city?: string;
  language?: "EN" | "RU" | "UZ";
  currency?: "USD" | "UZS";
}

export async function register(payload: RegisterPayload): Promise<AuthUser> {
  const snapshot = authSnapshot();
  await request("/api/auth/register/", { method: "POST", body: payload });
  assertCurrentAccount(snapshot);
  // the register endpoint returns no tokens — log in right after
  return login(payload.email, payload.password);
}

/**
 * Sign out this browser. Local auth is cleared synchronously; the refresh
 * token read at call time is then revoked best-effort (about 5 s at most).
 * Never rejects.
 */
export async function logout(): Promise<void> {
  const refresh = loadAuth()?.refresh;
  saveAuth(null, true);
  if (refresh) await revokeRefreshToken(refresh);
}

/**
 * Revoke every refresh token of the signed-in account, then sign out here.
 * On failure the session is kept and the ApiError/OfflineError is rethrown.
 */
export async function logoutEverywhere(): Promise<void> {
  const snapshot = authSnapshot();
  await request<void>("/api/auth/logout-all/", { method: "POST", body: {}, auth: true });
  assertCurrentAccount(snapshot);
  saveAuth(null, true);
}

export async function fetchProfile(): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const user = await request<AuthUser>("/api/auth/profile/", { auth: true });
  return saveCurrentUser(user, snapshot);
}

/**
 * Background re-read of the signed-in user (loyalty balance, staff status).
 * Stores the result without starting a new session and skips the write when
 * nothing changed. Concurrent calls share one request. Resolves null when
 * signed out or when the refresh failed; never rejects.
 */
export function refreshCurrentUser(): Promise<AuthUser | null> {
  const stored = loadAuth();
  if (!stored) return Promise.resolve(null);
  const startedWith = JSON.stringify(stored.user);
  if (
    currentUserRefresh?.userId === stored.user.id &&
    currentUserRefresh.generation === authGeneration &&
    currentUserRefresh.writes === userWrites &&
    currentUserRefresh.user === startedWith
  ) {
    return currentUserRefresh.promise;
  }
  const snapshot = authSnapshot();
  const writes = userWrites;
  const promise = (async () => {
    try {
      const user = await request<AuthUser>("/api/auth/profile/", { auth: true });
      assertCurrentAccount(snapshot);
      const current = loadAuth();
      if (!current) return null;
      // Something stored a newer user while this read was in flight (a profile
      // save, link or unlink here, or a write from another tab). This response
      // may predate it, so keep the stored user.
      if (userWrites !== writes || JSON.stringify(current.user) !== startedWith) {
        return current.user;
      }
      if (JSON.stringify(current.user) === JSON.stringify(user)) return current.user;
      return saveCurrentUser(user, snapshot);
    } catch {
      return null;
    }
  })();
  currentUserRefresh = {
    userId: stored.user.id,
    generation: authGeneration,
    writes,
    user: startedWith,
    promise,
  };
  void promise.then(() => {
    if (currentUserRefresh?.promise === promise) currentUserRefresh = null;
  });
  return promise;
}

export async function updateProfile(
  patch: Partial<
    Pick<AuthUser, "username" | "phone" | "address" | "bio" | "city" | "language" | "currency">
  >,
): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const user = await request<AuthUser>("/api/auth/profile/", {
    method: "PATCH",
    body: patch,
    auth: true,
  });
  return saveCurrentUser(user, snapshot);
}

/**
 * Change the password. The server revokes every earlier credential and returns
 * a new pair, which keeps this tab signed in as the same session.
 */
export async function changePassword(payload: {
  old_password: string;
  new_password: string;
  new_password_confirm: string;
}): Promise<void> {
  const snapshot = authSnapshot();
  const data = await request<unknown>("/api/auth/profile/password/", {
    method: "POST",
    body: payload,
    auth: true,
  });
  replaceSessionTokens(data, snapshot);
}

/* ── support chat (apps.contact) ──────────────────────────────── */

function toPaged<T>(data: T[] | Partial<PaginatedResponse<T>> | null | undefined): Paged<T> {
  if (Array.isArray(data)) return { results: data, next: null, count: data.length };
  const results = Array.isArray(data?.results) ? data.results : [];
  return {
    results,
    next: typeof data?.next === "string" && data.next ? data.next : null,
    count: typeof data?.count === "number" ? data.count : results.length,
  };
}

function pageQuery(page: number | undefined, query = new URLSearchParams()) {
  if (page !== undefined) {
    if (!Number.isInteger(page) || page < 1) throw new RangeError(`Invalid page: ${page}`);
    query.set("page", String(page));
  }
  return query;
}

function withQuery(path: string, query: URLSearchParams) {
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

/** One page of the signed-in user's support thread, newest first. */
export async function fetchMyMessagesPage(page?: number): Promise<Paged<SupportMessage>> {
  const data = await request<SupportMessage[] | PaginatedResponse<SupportMessage>>(
    withQuery("/api/contact/my-messages/", pageQuery(page)),
    { auth: true },
  );
  return toPaged(data);
}

/** One page of the staff support queue, newest first. */
export async function fetchAdminMessagesPage(
  params: { page?: number; isRead?: boolean; userEmail?: string } = {},
): Promise<Paged<AdminSupportMessage>> {
  const query = pageQuery(params.page);
  if (params.isRead !== undefined) query.set("is_read", String(params.isRead));
  if (params.userEmail) query.set("user__email", params.userEmail);
  const data = await request<AdminSupportMessage[] | PaginatedResponse<AdminSupportMessage>>(
    withQuery("/api/contact/admin/messages/", query),
    { auth: true },
  );
  return toPaged(data);
}

/** Customer messages staff have not read yet. */
export async function fetchAdminUnreadCount(): Promise<number> {
  const data = await request<{ unread_count?: unknown } | null>(
    "/api/contact/admin/messages/unread-count/",
    { auth: true },
  );
  const count = data?.unread_count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    throw new ApiError(502, { detail: "The unread message count response was invalid." });
  }
  return count;
}

export async function fetchMyMessages(): Promise<SupportMessage[]> {
  const data = await request<SupportMessage[] | { results: SupportMessage[] }>(
    "/api/contact/my-messages/",
    { auth: true },
  );
  return Array.isArray(data) ? data : data.results;
}

export async function sendSupportMessage(body: string): Promise<SupportMessage> {
  // the model wants a subject — derive it from the message itself
  const subject = body.length > 60 ? `${body.slice(0, 57)}…` : body;
  return request<SupportMessage>("/api/contact/send/", {
    method: "POST",
    body: { subject, body },
    auth: true,
  });
}

export async function fetchAdminSupportMessages(): Promise<AdminSupportMessage[]> {
  const data = await request<AdminSupportMessage[] | { results: AdminSupportMessage[] }>(
    "/api/contact/admin/messages/?page_size=100",
    { auth: true },
  );
  return Array.isArray(data) ? data : data.results;
}

export async function sendAdminSupportMessage(
  id: number,
  body: string,
): Promise<AdminSupportMessage> {
  return request<AdminSupportMessage>(`/api/contact/admin/messages/${id}/reply/`, {
    method: "POST",
    body: { body },
    auth: true,
  });
}

export async function markSupportMessageRead(id: number): Promise<AdminSupportMessage> {
  return request<AdminSupportMessage>(`/api/contact/admin/messages/${id}/`, {
    method: "PATCH",
    body: { is_read: true },
    auth: true,
  });
}

/* ── catalog, cart & orders ───────────────────────────────────── */

async function fetchAllPages<T>(path: string, query: URLSearchParams): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    if (page > 1) query.set("page", String(page));
    const response = await request<T[] | PaginatedResponse<T>>(`${path}?${query}`);
    if (Array.isArray(response)) return items.concat(response);
    items.push(...response.results);
    if (!response.next) return items;
  }
}

let categoriesRequest: Promise<ApiCategory[]> | null = null;

export function fetchCategories(): Promise<ApiCategory[]> {
  categoriesRequest ??= fetchAllPages<ApiCategory>(
    "/api/categories/",
    new URLSearchParams({ page_size: "100" }),
  ).finally(() => {
    categoriesRequest = null;
  });
  return categoriesRequest;
}

export async function fetchCities(): Promise<ApiCity[]> {
  return fetchAllPages("/api/marketplace/cities/", new URLSearchParams({ page_size: "100" }));
}

export async function fetchProducts(
  params: {
    search?: string;
    category?: string | null;
    city?: string | null;
    vendor?: string | null;
    ordering?: string;
    page_size?: number;
  } = {},
): Promise<ApiProductListItem[]> {
  const query = new URLSearchParams();
  query.set("page_size", String(params.page_size ?? 100));
  if (params.search) query.set("search", params.search);
  if (params.category) query.set("category", params.category);
  if (params.city) query.set("city", params.city);
  if (params.vendor) query.set("vendor", params.vendor);
  if (params.ordering) query.set("ordering", params.ordering);

  return fetchAllPages("/api/products/", query);
}

export async function fetchProduct(slug: string): Promise<ApiProductDetail> {
  return request<ApiProductDetail>(`/api/products/${encodeURIComponent(slug)}/`);
}

export async function fetchDeliveryZones(city?: string | null): Promise<ApiDeliveryZone[]> {
  const query = new URLSearchParams();
  query.set("page_size", "100");
  if (city) query.set("city", city);
  return fetchAllPages("/api/orders/delivery-zones/", query);
}

export async function fetchCouriers(): Promise<ApiCourier[]> {
  const data = await request<ApiCourier[] | PaginatedResponse<ApiCourier>>(
    "/api/marketplace/couriers/?page_size=100",
    { auth: true },
  );
  return Array.isArray(data) ? data : data.results;
}

export async function validatePromoCode(payload: { code: string; subtotal: string }): Promise<{
  code: string;
  discount_type: "fixed_amount" | "percent";
  discount_value: string;
  discount_amount: string;
}> {
  return request("/api/marketplace/promo-codes/validate/", {
    method: "POST",
    body: payload,
  });
}

export async function fetchCart(): Promise<ApiCart> {
  return request<ApiCart>("/api/cart/", { auth: true });
}

export function mergeGuestSelections(
  payload: GuestSelectionMergePayload,
): Promise<GuestSelectionMergeResult> {
  return request<GuestSelectionMergeResult>("/api/cart/merge/", {
    method: "POST",
    body: payload,
    auth: true,
  });
}

export async function addCartItem(productId: number, quantity = 1): Promise<ApiCart> {
  return request<ApiCart>("/api/cart/items/", {
    method: "POST",
    body: { product_id: productId, quantity },
    auth: true,
  });
}

export async function updateCartItem(productId: number, quantity: number): Promise<ApiCart> {
  return request<ApiCart>(`/api/cart/items/${productId}/`, {
    method: "PATCH",
    body: { quantity },
    auth: true,
  });
}

export async function removeCartItem(productId: number): Promise<void> {
  await request<void>(`/api/cart/items/${productId}/`, {
    method: "DELETE",
    auth: true,
  });
}

export async function clearRemoteCart(): Promise<void> {
  await request<void>("/api/cart/", { method: "DELETE", auth: true });
}

export async function createOrder(payload: {
  checkout_id?: string;
  checkout_quote?: { items: Record<string, number>; total: string };
  shipping_address: string;
  phone: string;
  payment_method: ApiPaymentMethod;
  delivery_address?: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  delivery_date?: string;
  delivery_time_slot?: string;
  delivery_zone_id?: number | null;
  city_slug?: string;
  promo_code?: string;
  recipient_name?: string;
  recipient_phone?: string;
  gift_note?: string;
  call_recipient_before_delivery?: boolean;
  notes?: string;
}): Promise<ApiOrder> {
  return request<ApiOrder>("/api/orders/create/", {
    method: "POST",
    body: payload,
    auth: true,
  });
}

export async function fetchPaymentConfiguration(): Promise<{
  methods: ApiPaymentOption[];
  uzs_per_price_unit: string;
}> {
  return request("/api/orders/payment-methods/");
}

export async function initializePayment(
  orderId: number,
  provider: "test" | "payme" | "click",
  idempotencyKey: string,
): Promise<ApiPaymentAttempt> {
  return request<ApiPaymentAttempt>(`/api/orders/${orderId}/payments/`, {
    method: "POST",
    body: { provider, idempotency_key: idempotencyKey },
    auth: true,
  });
}

export async function fetchPayment(orderId: number, paymentId: string): Promise<ApiPaymentAttempt> {
  return request<ApiPaymentAttempt>(
    `/api/orders/${orderId}/payments/${encodeURIComponent(paymentId)}/`,
    { auth: true },
  );
}

export async function fetchOrders(): Promise<ApiOrder[]> {
  const data = await request<ApiOrder[] | PaginatedResponse<ApiOrder>>(
    "/api/orders/?page_size=100",
    { auth: true },
  );
  return Array.isArray(data) ? data : data.results;
}

export interface StaffOrderQuery {
  page?: number;
  /** 1-100; the server default is 12. */
  page_size?: number;
  status?: ApiOrderStatus;
  payment_method?: ApiPaymentMethod;
  payment_status?: ApiPaymentStatus;
  /** A zone id, or "none" for orders without a zone. */
  delivery_zone?: number | "none";
  /** A city slug, or "none" for orders without a city. */
  city?: string;
  /** A courier id, or "none" for unassigned orders. */
  assigned_courier?: number | "none";
  /** YYYY-MM-DD */
  delivery_date?: string;
}

/**
 * One page of the staff order queue, filtered on the server (newest first), so
 * staff can reach any order rather than only the newest page.
 */
export async function fetchStaffOrders(params: StaffOrderQuery = {}): Promise<Paged<ApiOrder>> {
  const { page, page_size: pageSize, ...filters } = params;
  const query = pageQuery(page);
  if (pageSize !== undefined) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new RangeError(`Invalid page size: ${pageSize}`);
    }
    query.set("page_size", String(pageSize));
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const data = await request<ApiOrder[] | PaginatedResponse<ApiOrder>>(
    withQuery("/api/orders/", query),
    { auth: true },
  );
  return toPaged(data);
}

export async function repeatOrder(id: number): Promise<{
  cart: ApiCart;
  added: Array<{ product: string; quantity: number }>;
  skipped: string[];
}> {
  return request(`/api/orders/${id}/repeat/`, {
    method: "POST",
    body: {},
    auth: true,
  });
}

/**
 * Cancel an order. Customers send no options. Staff cancelling an order that
 * is already being prepared or delivered (unpaid) must give a reason and say
 * whether the items return to stock.
 */
export async function cancelOrder(
  id: number,
  options: { reason?: string; restock?: boolean } = {},
): Promise<ApiOrder> {
  const body: { reason?: string; restock?: boolean } = {};
  if (options.reason !== undefined) body.reason = options.reason;
  if (options.restock !== undefined) body.restock = options.restock;
  return request<ApiOrder>(`/api/orders/${id}/cancel/`, {
    method: "POST",
    body,
    auth: true,
  });
}

export async function updateOrderStatus(
  id: number,
  orderStatus: ApiOrderStatus,
): Promise<ApiOrder> {
  return request<ApiOrder>(`/api/orders/${id}/status/`, {
    method: "PATCH",
    body: { status: orderStatus },
    auth: true,
  });
}

export async function updatePaymentStatus(
  id: number,
  paymentStatus: ApiPaymentStatus,
  reason: string,
): Promise<ApiOrder> {
  return request<ApiOrder>(`/api/orders/${id}/payment-status/`, {
    method: "PATCH",
    body: { payment_status: paymentStatus, reason },
    auth: true,
  });
}

export async function payTestOrder(id: number): Promise<ApiOrder> {
  return request<ApiOrder>(`/api/orders/${id}/pay-test/`, {
    method: "POST",
    body: {},
    auth: true,
  });
}

export async function assignCourier(id: number, courierId: number | null): Promise<ApiOrder> {
  return request<ApiOrder>(`/api/orders/${id}/courier/`, {
    method: "PATCH",
    body: { courier_id: courierId },
    auth: true,
  });
}

export async function fetchAdminDashboard(): Promise<ApiAdminDashboard> {
  return request<ApiAdminDashboard>("/api/orders/dashboard/", { auth: true });
}

export async function fetchWishlist(): Promise<ApiCartItem["product"][]> {
  const data = await request<
    Array<{ product: ApiProductListItem }> | PaginatedResponse<{ product: ApiProductListItem }>
  >("/api/marketplace/wishlist/?page_size=100", { auth: true });
  const items = Array.isArray(data) ? data : data.results;
  return items.map((item) => item.product);
}

export async function addWishlistItem(productId: number): Promise<void> {
  await request("/api/marketplace/wishlist/", {
    method: "POST",
    body: { product_id: productId },
    auth: true,
  });
}

export async function removeWishlistItem(productId: number): Promise<void> {
  await request<void>(`/api/marketplace/wishlist/${productId}/`, {
    method: "DELETE",
    auth: true,
  });
}

/* ── reviews, ratings & likes (apps.reviews) ──────────────────── */

export interface ReviewItem {
  id: number;
  author: string;
  rating: number;
  body: string;
  created_at: string;
  is_mine: boolean;
}

export type ProductReview = ReviewItem;

/** Longest review body the backend accepts. */
export const REVIEW_BODY_MAX_LENGTH = 2000;

/**
 * One payload with everything the product page needs. Rating figures cover
 * every review; `reviews` holds only the newest page, and `reviewsNextPage`
 * is the page to request from fetchProductReviewsPage for more (or null).
 */
export interface ProductSocial {
  product: string;
  rating_average: number | null;
  rating_count: number;
  my_review: { rating: number; body: string } | null;
  reviews: ProductReview[];
  reviewsNextPage: number | null;
}

interface ApiProductSocial extends Omit<ProductSocial, "reviewsNextPage"> {
  reviews_next_page?: unknown;
}

function productSocialFromApi(data: ApiProductSocial): ProductSocial {
  const nextPage = data.reviews_next_page;
  return {
    product: data.product,
    rating_average: data.rating_average,
    rating_count: data.rating_count,
    my_review: data.my_review,
    reviews: Array.isArray(data.reviews) ? data.reviews : [],
    reviewsNextPage:
      typeof nextPage === "number" && Number.isInteger(nextPage) && nextPage > 1 ? nextPage : null,
  };
}

function productReviewsPath(productId: string, suffix = "") {
  return `/api/reviews/products/${encodeURIComponent(productId)}/${suffix}`;
}

/** Public summary; sends the token when signed in so my_review fills in. */
export async function fetchProductSocial(productId: string): Promise<ProductSocial> {
  const data = await request<ApiProductSocial>(productReviewsPath(productId), { auth: true });
  return productSocialFromApi(data);
}

/** Older reviews beyond the summary, newest first (10 per page). */
export async function fetchProductReviewsPage(
  productId: string,
  page: number,
): Promise<Paged<ProductReview>> {
  const data = await request<ProductReview[] | PaginatedResponse<ProductReview>>(
    withQuery(productReviewsPath(productId, "reviews/"), pageQuery(page)),
    { auth: true },
  );
  return toPaged(data);
}

/** Create or update the signed-in user's review; returns the refreshed summary. */
export async function submitReview(
  productId: string,
  payload: { rating: number; body: string },
): Promise<ProductSocial> {
  const data = await request<ApiProductSocial>(productReviewsPath(productId, "review/"), {
    method: "POST",
    body: payload,
    auth: true,
  });
  return productSocialFromApi(data);
}

/** Remove the signed-in user's own review; returns the refreshed summary. */
export async function deleteMyReview(productId: string): Promise<ProductSocial> {
  const data = await request<ApiProductSocial>(productReviewsPath(productId, "review/"), {
    method: "DELETE",
    auth: true,
  });
  return productSocialFromApi(data);
}

export interface AssistantCapabilities {
  enabled: boolean;
  web_search_enabled: boolean;
}

export interface FlowerAdvice {
  answer: string;
  sources: Array<{ title: string; url: string }>;
}

export function fetchAssistantCapabilities(): Promise<AssistantCapabilities> {
  return request<AssistantCapabilities>("/api/contact/assistant/capabilities/");
}

export function askFlowerAdvice(payload: {
  message: string;
  language: "EN" | "RU" | "UZ";
  use_web_search: boolean;
}): Promise<FlowerAdvice> {
  return request<FlowerAdvice>("/api/contact/assistant/", {
    method: "POST",
    body: payload,
    auth: true,
  });
}
