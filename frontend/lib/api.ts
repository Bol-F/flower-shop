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

export class ApiError extends Error {
  /** DRF error payload, e.g. {email: ["..."], password: ["..."]} */
  details: Record<string, unknown>;
  status: number;

  constructor(status: number, details: Record<string, unknown>) {
    super(typeof details.detail === "string" ? details.detail : `Request failed (${status})`);
    this.status = status;
    this.details = details;
  }
}

/** thrown when the backend can't be reached at all */
export class OfflineError extends Error {
  constructor() {
    super("Can't reach the server. Is the backend running?");
  }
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
  saveAuth({ ...current, user });
  return user;
}

function completeAuthentication(data: unknown, snapshot: AuthSnapshot): AuthUser {
  assertCurrentAccount(snapshot);
  if (!isStoredAuth(data)) {
    throw new ApiError(502, { detail: "The sign-in response was invalid. Please try again." });
  }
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
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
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
    if (authGeneration !== generation) return null;

    // Another request or browser tab may already have rotated this token.
    if (current && current.user.id === stored.user.id && current.refresh !== token) {
      return current;
    }
    // Never overwrite or clear a different account that signed in meanwhile.
    if (!current || current.user.id !== stored.user.id || current.refresh !== token) {
      return null;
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

export function oauthStartUrl(provider: OAuthProvider, next = "/profile") {
  return `${API_BASE}/api/auth/oauth/${provider}/start/?${new URLSearchParams({ next })}`;
}

export async function fetchOAuthProviders(): Promise<OAuthProviderAvailability[]> {
  const data = await request<{ providers: OAuthProviderAvailability[] }>(
    "/api/auth/oauth/providers/",
  );
  return data.providers;
}

export async function completeOAuth(code: string): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const data = await request<{ access: string; refresh: string; user: AuthUser }>(
    "/api/auth/oauth/exchange/",
    { method: "POST", body: { code } },
  );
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

export async function startOAuthLink(provider: OAuthProvider): Promise<string> {
  const data = await request<{ authorization_url: string }>(`/api/auth/oauth/${provider}/link/`, {
    method: "POST",
    body: {},
    auth: true,
  });
  return data.authorization_url;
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

export function logout() {
  saveAuth(null, true);
}

export async function fetchProfile(): Promise<AuthUser> {
  const snapshot = authSnapshot();
  const user = await request<AuthUser>("/api/auth/profile/", { auth: true });
  return saveCurrentUser(user, snapshot);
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

export async function changePassword(payload: {
  old_password: string;
  new_password: string;
  new_password_confirm: string;
}): Promise<void> {
  await request<void>("/api/auth/profile/password/", {
    method: "POST",
    body: payload,
    auth: true,
  });
}

/* ── support chat (apps.contact) ──────────────────────────────── */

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

export async function cancelOrder(id: number): Promise<ApiOrder> {
  return request<ApiOrder>(`/api/orders/${id}/cancel/`, {
    method: "POST",
    body: {},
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

/** One payload with everything the product page needs. */
export interface ProductSocial {
  product: string;
  rating_average: number | null;
  rating_count: number;
  my_review: { rating: number; body: string } | null;
  reviews: ReviewItem[];
}

/** Public summary; sends the token when signed in so my_review fills in. */
export async function fetchProductSocial(productId: string): Promise<ProductSocial> {
  return request<ProductSocial>(`/api/reviews/products/${productId}/`, {
    auth: true,
  });
}

/** Create or update the signed-in user's review; returns the refreshed summary. */
export async function submitReview(
  productId: string,
  payload: { rating: number; body: string },
): Promise<ProductSocial> {
  return request<ProductSocial>(`/api/reviews/products/${productId}/review/`, {
    method: "POST",
    body: payload,
    auth: true,
  });
}

/** Remove the signed-in user's own review; returns the refreshed summary. */
export async function deleteMyReview(productId: string): Promise<ProductSocial> {
  return request<ProductSocial>(`/api/reviews/products/${productId}/review/`, {
    method: "DELETE",
    auth: true,
  });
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
