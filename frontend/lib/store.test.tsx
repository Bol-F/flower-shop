// @vitest-environment jsdom

import { StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  OfflineError,
  type ApiCart,
  type ApiCity,
  type ApiProductListItem,
  type AuthUser,
  type GuestSelectionMergePayload,
  type GuestSelectionMergeResult,
  type SessionEndReason,
} from "./api";
import { apiProductToProduct } from "./catalog";
import { copy } from "./i18n";
import { emptySelection, newGuestMerge } from "./selection-state";
import { StoreProvider, useStore } from "./store";
import ProductCard from "../components/ProductCard";

const mocks = vi.hoisted(() => ({
  auth: null as { user: AuthUser; access: string; refresh: string } | null,
  listeners: new Set<(auth: { user: AuthUser; access: string; refresh: string } | null) => void>(),
  sessionEndListeners: new Set<(reason: SessionEndReason) => void>(),
  fetchCart: vi.fn(),
  fetchWishlist: vi.fn(),
  merge: vi.fn(),
  addCart: vi.fn(),
  updateCart: vi.fn(),
  removeCart: vi.fn(),
  clearCart: vi.fn(),
  addWishlist: vi.fn(),
  removeWishlist: vi.fn(),
  logout: vi.fn(),
  logoutEverywhere: vi.fn(),
  refreshCurrentUser: vi.fn(),
  fetchCities: vi.fn(),
  setRequestLanguage: vi.fn(),
}));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  loadAuth: () => mocks.auth,
  subscribeAuth: (listener: (auth: typeof mocks.auth) => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
  subscribeSessionEnd: (listener: (reason: SessionEndReason) => void) => {
    mocks.sessionEndListeners.add(listener);
    return () => mocks.sessionEndListeners.delete(listener);
  },
  logout: mocks.logout,
  logoutEverywhere: mocks.logoutEverywhere,
  refreshCurrentUser: mocks.refreshCurrentUser,
  fetchCities: mocks.fetchCities,
  setRequestLanguage: mocks.setRequestLanguage,
  fetchPaymentConfiguration: async () => ({ uzs_per_price_unit: "13000" }),
  fetchCart: mocks.fetchCart,
  fetchWishlist: mocks.fetchWishlist,
  mergeGuestSelections: mocks.merge,
  addCartItem: mocks.addCart,
  updateCartItem: mocks.updateCart,
  removeCartItem: mocks.removeCart,
  clearRemoteCart: mocks.clearCart,
  addWishlistItem: mocks.addWishlist,
  removeWishlistItem: mocks.removeWishlist,
}));

const user = (id: number): AuthUser => ({
  id,
  username: `customer-${id}`,
  email: `customer-${id}@example.test`,
  phone: "",
  address: "",
  bio: "",
  city: "Tashkent",
  language: "EN",
  currency: "USD",
  loyalty_points: 0,
  is_staff: false,
  date_joined: "2026-10-18",
});

const rose: ApiProductListItem = {
  id: 1,
  slug: "rose",
  name: "Rose",
  price: "20.00",
  image: null,
  category: null,
  category_name: "Flowers",
  city_name: null,
  city_slug: null,
  vendor_name: null,
  vendor_slug: null,
  stock_quantity: 5,
  is_available: true,
  is_in_stock: true,
  is_low_stock: false,
  stock_status: "in_stock",
  rating_average: null,
  rating_count: 0,
  created_at: "2026-01-01",
};
const tulip: ApiProductListItem = { ...rose, id: 2, slug: "tulip", name: "Tulip" };
const roseProduct = apiProductToProduct(rose);
const tulipProduct = apiProductToProduct(tulip);

function cart(...items: Array<[ApiProductListItem, number]>): ApiCart {
  return {
    id: 1,
    items: items.map(([product, quantity], index) => ({
      id: index + 1,
      product,
      quantity,
      subtotal: String(Number(product.price) * quantity),
    })),
    total_price: String(
      items.reduce((sum, [product, quantity]) => sum + Number(product.price) * quantity, 0),
    ),
    total_items: items.reduce((sum, [, quantity]) => sum + quantity, 0),
    updated_at: "2026-10-18",
  };
}

const city = (id: number, name: string): ApiCity => ({
  id,
  name,
  slug: name.toLowerCase(),
  country: "Uzbekistan",
  currency: "UZS",
  is_active: true,
  default_delivery_fee: "5.00",
  free_delivery_threshold: "100.00",
});
const servedCities = [city(1, "Tashkent"), city(2, "Samarkand"), city(3, "Bukhara")];

function merged(
  resultCart: ApiCart,
  wishlist: ApiProductListItem[] = [],
): GuestSelectionMergeResult {
  return { cart: resultCart, wishlist, adjusted_products: [], unavailable_products: [] };
}

function changeAuth(next: AuthUser | null) {
  mocks.auth = next
    ? { user: next, access: `access-${next.id}`, refresh: `refresh-${next.id}` }
    : null;
  for (const listener of mocks.listeners) listener(mocks.auth);
}

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <StoreProvider>{children}</StoreProvider>
    </StrictMode>
  );
}

function signedIn(id: number, overrides: Partial<AuthUser> = {}) {
  const account = { ...user(id), ...overrides };
  return { user: account, access: `access-${id}`, refresh: `refresh-${id}` };
}

type AuthListener = (auth: typeof mocks.auth) => void;

/** Deliver an auth change to some tabs only, e.g. while another tab is frozen. */
function deliverAuth(listeners: Iterable<AuthListener>, next: AuthUser | null) {
  mocks.auth = next ? signedIn(next.id, next) : null;
  for (const listener of listeners) listener(mocks.auth);
}

/** JSDOM does not fire `storage` for its own writes; a real second tab would. */
function otherTabWroteSelections() {
  window.dispatchEvent(new StorageEvent("storage", { key: "bloompetal:v1" }));
}

const JOURNAL_KEY = "bloompetal:guest-merge:v1:1";

function seedJournal(mergeId: string, quantity = 1) {
  const merge = newGuestMerge(
    { ...emptySelection(), cart: { rose: quantity }, cartProducts: { rose: roseProduct } },
    mergeId,
  )!;
  const journal = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "[]") as unknown[];
  localStorage.setItem(JOURNAL_KEY, JSON.stringify([...journal, merge]));
  return merge;
}

/** Cart API that applies the backend merge rules: additive, one receipt per merge id. */
function fakeCartServer() {
  const catalog = new Map([rose, tulip].map((product) => [product.slug, product]));
  const quantities = new Map<string, number>();
  const receipts = new Map<string, string>();
  const current = () =>
    cart(
      ...[...quantities].map(
        ([slug, quantity]) => [catalog.get(slug)!, quantity] as [ApiProductListItem, number],
      ),
    );
  mocks.merge.mockImplementation(async (payload: GuestSelectionMergePayload) => {
    const totals = new Map<string, number>();
    for (const item of payload.items) {
      totals.set(item.product_slug, (totals.get(item.product_slug) ?? 0) + item.quantity);
    }
    const fingerprint = JSON.stringify({
      items: [...totals].sort(),
      wishlist: [...new Set(payload.wishlist)].sort(),
    });
    const receipt = receipts.get(payload.merge_id);
    if (receipt !== undefined && receipt !== fingerprint) {
      throw new ApiError(400, {
        merge_id: ["This merge ID was already used for different selections."],
      });
    }
    if (receipt === undefined) {
      receipts.set(payload.merge_id, fingerprint);
      for (const [slug, quantity] of totals) {
        quantities.set(slug, (quantities.get(slug) ?? 0) + quantity);
      }
    }
    return merged(current());
  });
  mocks.fetchCart.mockImplementation(async () => current());
  return { quantities };
}

function resetMocks() {
  localStorage.clear();
  mocks.auth = null;
  mocks.listeners.clear();
  mocks.sessionEndListeners.clear();
  vi.clearAllMocks();
  mocks.fetchCart.mockResolvedValue(cart());
  mocks.fetchWishlist.mockResolvedValue([]);
  mocks.merge.mockResolvedValue(merged(cart()));
  mocks.addCart.mockResolvedValue(cart([rose, 1]));
  mocks.updateCart.mockResolvedValue(cart([rose, 1]));
  mocks.removeCart.mockResolvedValue(undefined);
  mocks.clearCart.mockResolvedValue(undefined);
  mocks.addWishlist.mockResolvedValue(undefined);
  mocks.removeWishlist.mockResolvedValue(undefined);
  // Like the real client: local auth is cleared synchronously, revocation is best effort.
  mocks.logout.mockImplementation(async () => {
    changeAuth(null);
  });
  mocks.logoutEverywhere.mockImplementation(async () => {
    changeAuth(null);
  });
  mocks.refreshCurrentUser.mockImplementation(async () => mocks.auth?.user ?? null);
  mocks.fetchCities.mockResolvedValue(servedCities);
}

function tearDown() {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.lang = "";
}

describe("account-scoped cart and favorite synchronization", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  it("merges guest cart and favorites into an existing account without duplicates", async () => {
    mocks.merge.mockResolvedValue(merged(cart([rose, 5], [tulip, 1]), [rose, tulip]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    act(() => {
      result.current.addToCart(roseProduct, 3);
      result.current.toggleFavorite(roseProduct);
      changeAuth(user(1));
    });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(mocks.merge.mock.calls[0][0]).toMatchObject({
      items: [{ product_slug: "rose", quantity: 3 }],
      wishlist: ["rose"],
    });
    expect(result.current.cart).toEqual({ rose: 5, tulip: 1 });
    expect(result.current.favorites).toEqual(["rose", "tulip"]);
    expect(mocks.addCart).not.toHaveBeenCalled();
    expect(localStorage.getItem("bloompetal:guest-merge:v1:1")).toBeNull();
  });

  it("enables quick add after the signed-in cart is ready and keeps the first click", async () => {
    const pending = deferred<ApiCart>();
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    mocks.fetchCart.mockReturnValueOnce(pending.promise);
    render(<ProductCard product={roseProduct} />, { wrapper });
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add Rose to cart" });
    await waitFor(() => expect(mocks.fetchCart).toHaveBeenCalled());
    expect(add.disabled).toBe(true);
    await act(async () => pending.resolve(cart()));
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(mocks.addCart).toHaveBeenCalledWith(rose.id, 1));
  });

  it("merges into an empty account once despite StrictMode and auth refresh events", async () => {
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    mocks.merge.mockResolvedValue(merged(cart([rose, 2]), [rose]));
    act(() => {
      result.current.addToCart(roseProduct, 2);
      result.current.toggleFavorite(roseProduct);
      changeAuth(user(1));
    });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    act(() => changeAuth({ ...user(1), username: "new-name" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(mocks.fetchCart).not.toHaveBeenCalled();
    expect(result.current.cart).toEqual({ rose: 2 });
    expect(result.current.name).toBe("new-name");
  });

  it("preserves the exact retry bundle after an ambiguous merge failure", async () => {
    mocks.merge
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(merged(cart([rose, 4]), [rose]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    act(() => {
      result.current.addToCart(roseProduct, 2);
      result.current.toggleFavorite(roseProduct);
      changeAuth(user(1));
    });
    await waitFor(() => expect(result.current.cartError).toContain("Retry syncing"));
    const firstPayload = mocks.merge.mock.calls[0][0];
    expect(result.current.cart).toEqual({ rose: 2 });
    expect(result.current.cartSyncBlocked).toBe(true);
    expect(JSON.parse(localStorage.getItem("bloompetal:guest-merge:v1:1")!)[0].payload).toEqual(
      firstPayload,
    );
    await act(() => result.current.reloadCart());
    expect(mocks.merge.mock.calls[1][0]).toEqual(firstPayload);
    expect(result.current.cart).toEqual({ rose: 4 });
    expect(result.current.cartSyncBlocked).toBe(false);
  });

  it("recovers an unconfirmed merge after remount instead of submitting a new merge id", async () => {
    mocks.merge.mockRejectedValueOnce(new Error("offline"));
    const first = renderHook(useStore, { wrapper });
    await waitFor(() => expect(first.result.current.hydrated).toBe(true));
    act(() => {
      first.result.current.addToCart(roseProduct, 2);
      changeAuth(user(1));
    });
    await waitFor(() => expect(first.result.current.cartError).not.toBe(""));
    const firstPayload = mocks.merge.mock.calls[0][0];
    first.unmount();
    mocks.merge.mockResolvedValue(merged(cart([rose, 2])));
    const second = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.merge).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(second.result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge.mock.calls[1][0]).toEqual(firstPayload);
    expect(second.result.current.cart).toEqual({ rose: 2 });
  });

  it("reuses the guest draft id if a tab closes before the account-owned snapshot was persisted", async () => {
    mocks.merge.mockRejectedValueOnce(new Error("offline"));
    const first = renderHook(useStore, { wrapper });
    await waitFor(() => expect(first.result.current.hydrated).toBe(true));
    act(() => first.result.current.addToCart(roseProduct, 2));
    const guestSnapshot = localStorage.getItem("bloompetal:v1")!;
    act(() => changeAuth(user(1)));
    await waitFor(() => expect(first.result.current.cartError).not.toBe(""));
    const firstPayload = mocks.merge.mock.calls[0][0];
    first.unmount();
    // Simulate interrupted persistence: the journal is durable, but the old
    // guest snapshot is still present. Its draft id must not become a new merge.
    localStorage.setItem("bloompetal:v1", guestSnapshot);
    mocks.merge.mockResolvedValue(merged(cart([rose, 2])));
    const second = renderHook(useStore, { wrapper });
    await waitFor(() => expect(second.result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge).toHaveBeenCalledTimes(2);
    expect(mocks.merge.mock.calls[1][0]).toEqual(firstPayload);
    expect(localStorage.getItem("bloompetal:guest-merge:v1:1")).toBeNull();
  });

  it("keeps another account's selections out of the guest cart and next merge", async () => {
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    mocks.fetchCart.mockResolvedValue(cart([rose, 2]));
    mocks.fetchWishlist.mockResolvedValue([rose]);
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart.rose).toBe(2));
    act(() => result.current.signOut());
    expect(result.current.cart).toEqual({});
    expect(result.current.favorites).toEqual([]);
    act(() => {
      result.current.addToCart(tulipProduct, 1);
      result.current.toggleFavorite(tulipProduct);
      changeAuth(user(2));
    });
    await waitFor(() => expect(mocks.merge).toHaveBeenCalledTimes(1));
    expect(mocks.merge.mock.calls[0][0]).toMatchObject({
      items: [{ product_slug: "tulip", quantity: 1 }],
      wishlist: ["tulip"],
    });
  });

  it("ignores an old account's delayed cart and wishlist load after logout", async () => {
    const cartLoad = deferred<ApiCart>();
    const wishlistLoad = deferred<ApiProductListItem[]>();
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    mocks.fetchCart.mockReturnValue(cartLoad.promise);
    mocks.fetchWishlist.mockReturnValue(wishlistLoad.promise);
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.fetchCart).toHaveBeenCalled());
    act(() => result.current.signOut());
    await act(async () => {
      cartLoad.resolve(cart([rose, 3]));
      wishlistLoad.resolve([rose]);
    });
    expect(result.current.user).toBeNull();
    expect(result.current.cart).toEqual({});
    expect(result.current.favorites).toEqual([]);
    expect(result.current.cartLoading).toBe(false);
  });

  it("ignores old mutation responses and drops queued writes when switching accounts", async () => {
    const firstAdd = deferred<ApiCart>();
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    mocks.addCart.mockReturnValueOnce(firstAdd.promise);
    act(() => {
      result.current.addToCart(roseProduct, 1);
      result.current.addToCart(roseProduct, 1);
    });
    await waitFor(() => expect(mocks.addCart).toHaveBeenCalledTimes(1));
    mocks.fetchCart.mockResolvedValue(cart([tulip, 3]));
    act(() => changeAuth(user(2)));
    await waitFor(() => expect(result.current.cart.tulip).toBe(3));
    await act(async () => firstAdd.resolve(cart([rose, 1])));
    expect(mocks.addCart).toHaveBeenCalledTimes(1);
    expect(result.current.cart).toEqual({ tulip: 3 });
    expect(mocks.merge).not.toHaveBeenCalled();
  });

  it("serializes rapid cart changes without letting an older response overwrite the last edit", async () => {
    const firstAdd = deferred<ApiCart>();
    const secondAdd = deferred<ApiCart>();
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    mocks.addCart.mockReturnValueOnce(firstAdd.promise).mockReturnValueOnce(secondAdd.promise);
    act(() => {
      result.current.addToCart(roseProduct, 1);
      result.current.addToCart(roseProduct, 1);
    });
    await waitFor(() => expect(mocks.addCart).toHaveBeenCalledTimes(1));
    expect(result.current.cart.rose).toBe(2);
    expect(result.current.cartLoading).toBe(true);
    await act(async () => firstAdd.resolve(cart([rose, 1])));
    await waitFor(() => expect(mocks.addCart).toHaveBeenCalledTimes(2));
    expect(result.current.cartLoading).toBe(true);
    await act(async () => secondAdd.resolve(cart([rose, 2])));
    expect(result.current.cartLoading).toBe(false);
    expect(result.current.cart.rose).toBe(2);
  });

  it("keeps the retry bundle in memory when storage writes are blocked", async () => {
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    mocks.merge
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(merged(cart([rose, 1])));
    act(() => {
      result.current.addToCart(roseProduct, 1);
      changeAuth(user(1));
    });
    await waitFor(() => expect(result.current.cartError).not.toBe(""));
    const firstPayload = mocks.merge.mock.calls[0][0];
    await act(() => result.current.reloadCart());
    expect(mocks.merge.mock.calls[1][0]).toEqual(firstPayload);
    expect(result.current.cart).toEqual({ rose: 1 });
  });

  it("clamps guest quantities to stock and never duplicates rapid favorite toggles", async () => {
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    act(() => {
      result.current.addToCart(roseProduct, 10);
      result.current.toggleFavorite(roseProduct);
      result.current.toggleFavorite(roseProduct);
    });
    expect(result.current.cart).toEqual({ rose: 5 });
    expect(result.current.favorites).toEqual([]);
    act(() => result.current.setCartQty("rose", 500));
    expect(result.current.cart).toEqual({ rose: 5 });
    act(() => result.current.addToCart({ ...tulipProduct, stock: 0, isInStock: false }));
    expect(result.current.cart).toEqual({ rose: 5 });
  });

  it("does not re-merge a legacy signed-in snapshot on the first upgrade", async () => {
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({
        cart: { rose: 2 },
        cartProducts: { rose: roseProduct },
        favorites: ["rose"],
      }),
    );
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.fetchCart).toHaveBeenCalled());
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge).not.toHaveBeenCalled();
    expect(result.current.cart).toEqual({});
  });

  it("does not block a healthy cart solely because wishlist loading is unavailable", async () => {
    mocks.auth = { user: user(1), access: "a", refresh: "r" };
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({
        schemaVersion: 2,
        selectionOwner: 1,
        cart: {},
        favorites: ["tulip"],
        favoriteProducts: { tulip: tulipProduct },
      }),
    );
    mocks.fetchCart.mockResolvedValue(cart([rose, 1]));
    mocks.fetchWishlist.mockRejectedValue(new Error("temporarily unavailable"));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart.rose).toBe(1));
    expect(result.current.cartSyncBlocked).toBe(false);
    expect(result.current.favorites).toEqual(["tulip"]);
    expect(result.current.cartError).toBe("");
  });
});

describe("guest merge failures", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  it("drops a bundle the server permanently refuses, then loads the account cart", async () => {
    seedJournal("11111111-1111-4111-8111-111111111111");
    mocks.auth = signedIn(1);
    mocks.merge.mockRejectedValue(
      new ApiError(400, {
        merge_id: ["This merge ID was already used for different selections."],
      }),
    );
    mocks.fetchCart.mockResolvedValue(cart([rose, 3]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(result.current.cartError).toBe("");
    expect(result.current.cart).toEqual({ rose: 3 });
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be added to your account");

    await act(() => result.current.reloadCart());
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(result.current.cartSyncBlocked).toBe(false);
  });

  it("still sends the bundles after a refused one", async () => {
    seedJournal("11111111-1111-4111-8111-111111111111");
    const second = seedJournal("22222222-2222-4222-8222-222222222222", 2);
    mocks.auth = signedIn(1);
    mocks.merge
      .mockRejectedValueOnce(new ApiError(400, { merge_id: ["Already used."] }))
      .mockResolvedValueOnce(merged(cart([rose, 2])));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge.mock.calls[1][0]).toEqual(second.payload);
    expect(mocks.fetchCart).not.toHaveBeenCalled();
    expect(result.current.cart).toEqual({ rose: 2 });
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull();
  });

  it.each([
    ["a server error", () => new ApiError(503, { detail: "Service unavailable" })],
    ["throttling", () => new ApiError(429, { detail: "Request was throttled." })],
    ["an expired session", () => new ApiError(401, { detail: "Session expired." })],
    ["a network failure", () => new OfflineError()],
    [
      "an account change during the request",
      () => new ApiError(409, { code: "auth_changed", detail: "Account changed." }),
    ],
  ])("keeps the exact bundle and the Retry state after %s", async (_label, failure) => {
    const bundle = seedJournal("11111111-1111-4111-8111-111111111111");
    mocks.auth = signedIn(1);
    mocks.merge.mockRejectedValueOnce(failure()).mockResolvedValueOnce(merged(cart([rose, 1])));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartError).toContain("Retry syncing"));
    expect(result.current.cartSyncBlocked).toBe(true);
    expect(JSON.parse(localStorage.getItem(JOURNAL_KEY)!)[0].payload).toEqual(bundle.payload);

    await act(() => result.current.reloadCart());
    expect(mocks.merge.mock.calls[1][0]).toEqual(bundle.payload);
    expect(result.current.cartSyncBlocked).toBe(false);
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull();
  });
});

describe("guest tabs sharing one browser", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  async function openTabs() {
    const tabA = renderHook(useStore, { wrapper });
    await waitFor(() => expect(tabA.result.current.hydrated).toBe(true));
    const listenersA = new Set(mocks.listeners);
    const tabB = renderHook(useStore, { wrapper });
    await waitFor(() => expect(tabB.result.current.hydrated).toBe(true));
    const listenersB = [...mocks.listeners].filter((listener) => !listenersA.has(listener));
    return { tabA, tabB, listenersA, listenersB };
  }

  it("re-reads the shared guest snapshot before writing, so no tab drops another's items", async () => {
    const { tabA, tabB } = await openTabs();
    act(() => tabA.result.current.addToCart(roseProduct, 1));
    // Tab B has not seen A's write yet.
    act(() => tabB.result.current.addToCart(tulipProduct, 1));
    act(() => tabA.result.current.setCartQty("rose", 2));
    expect(JSON.parse(localStorage.getItem("bloompetal:v1")!).cart).toEqual({ rose: 2, tulip: 1 });
    expect(tabA.result.current.cart).toEqual({ rose: 2, tulip: 1 });

    act(() => otherTabWroteSelections());
    expect(tabB.result.current.cart).toEqual({ rose: 2, tulip: 1 });
    expect(tabB.result.current.guestSelectionId).toBe(tabA.result.current.guestSelectionId);

    mocks.merge.mockResolvedValue(merged(cart([rose, 2], [tulip, 1])));
    act(() => changeAuth(user(1)));
    await waitFor(() => expect(tabA.result.current.cartSyncBlocked).toBe(false));
    await waitFor(() => expect(tabB.result.current.cartSyncBlocked).toBe(false));
    const payloads = mocks.merge.mock.calls.map(([payload]) => payload);
    expect(payloads.length).toBeGreaterThan(0);
    expect(new Set(payloads.map((payload) => payload.merge_id)).size).toBe(1);
    for (const payload of payloads) {
      expect(payload.items).toEqual([
        { product_slug: "rose", quantity: 2 },
        { product_slug: "tulip", quantity: 1 },
      ]);
    }
  });

  it("does not let a late tab replay a claimed guest session as a conflicting merge", async () => {
    const server = fakeCartServer();
    const { tabA, tabB, listenersA, listenersB } = await openTabs();
    act(() => tabA.result.current.addToCart(roseProduct, 1));
    act(() => otherTabWroteSelections());
    act(() => tabB.result.current.addToCart(tulipProduct, 1));
    act(() => otherTabWroteSelections());
    expect(tabA.result.current.cart).toEqual({ rose: 1, tulip: 1 });
    // Tab B is frozen from here on and misses A's last guest edit.
    act(() => tabA.result.current.setCartQty("tulip", 2));
    expect(tabB.result.current.cart).toEqual({ rose: 1, tulip: 1 });

    act(() => deliverAuth(listenersA, user(1)));
    await waitFor(() => expect(tabA.result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(JOURNAL_KEY)).toBeNull();

    act(() => otherTabWroteSelections());
    act(() => deliverAuth(listenersB, user(1)));
    await waitFor(() => expect(tabB.result.current.cartSyncBlocked).toBe(false));
    expect(mocks.merge).toHaveBeenCalledTimes(1);
    expect(tabB.result.current.cartError).toBe("");
    expect(tabB.result.current.cart).toEqual({ rose: 1, tulip: 2 });
    expect(Object.fromEntries(server.quantities)).toEqual({ rose: 1, tulip: 2 });
    expect(screen.queryAllByRole("alert").every((alert) => alert.textContent === "")).toBe(true);
  });

  it("shares preferences, never selections, between tabs of one account", async () => {
    mocks.auth = signedIn(1);
    mocks.fetchCart.mockResolvedValue(cart([rose, 2]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart).toEqual({ rose: 2 }));
    const own = JSON.parse(localStorage.getItem("bloompetal:v1")!);
    const elsewhere = { cart: { tulip: 1 }, cartProducts: { tulip: tulipProduct } };

    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({ ...own, ...elsewhere, selectionOwner: null, city: "Bukhara" }),
    );
    act(() => otherTabWroteSelections());
    expect(result.current.cart).toEqual({ rose: 2 });
    expect(result.current.city).toBe("Tashkent");

    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({ ...own, ...elsewhere, city: "Samarkand", language: "RU" }),
    );
    act(() => otherTabWroteSelections());
    expect(result.current.cart).toEqual({ rose: 2 });
    expect(result.current.city).toBe("Samarkand");
    expect(result.current.language).toBe("RU");
  });
});

describe("signed-in session state", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  const preferences = (state: { city: string; currency: string; language: string }) => ({
    city: state.city,
    currency: state.currency,
    language: state.language,
  });

  it("keeps device city, currency and language across token refreshes and reloads", async () => {
    mocks.auth = signedIn(1);
    const first = renderHook(useStore, { wrapper });
    await waitFor(() => expect(first.result.current.cartSyncBlocked).toBe(false));
    act(() => {
      first.result.current.setCity("Samarkand");
      first.result.current.setCurrency("UZS");
      first.result.current.setLanguage("RU");
    });
    const chosen = { city: "Samarkand", currency: "UZS", language: "RU" };
    // Token rotation stores the same user again and notifies every listener.
    act(() => changeAuth(user(1)));
    expect(preferences(first.result.current)).toEqual(chosen);

    first.unmount();
    const second = renderHook(useStore, { wrapper });
    await waitFor(() => expect(second.result.current.cartSyncBlocked).toBe(false));
    expect(preferences(second.result.current)).toEqual(chosen);

    act(() => changeAuth({ ...user(2), city: "Bukhara", currency: "USD", language: "UZ" }));
    expect(preferences(second.result.current)).toEqual({
      city: "Bukhara",
      currency: "USD",
      language: "UZ",
    });
  });

  it("keeps the error and Retry after a later write succeeds", async () => {
    mocks.auth = signedIn(1);
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    mocks.addCart
      .mockRejectedValueOnce(new ApiError(502, { detail: "Bad gateway" }))
      .mockResolvedValueOnce(cart([rose, 2]));
    act(() => {
      result.current.addToCart(roseProduct, 1);
      result.current.addToCart(roseProduct, 1);
    });
    await waitFor(() => expect(result.current.cartLoading).toBe(false));
    expect(mocks.addCart).toHaveBeenCalledTimes(2);
    expect(result.current.cartSyncBlocked).toBe(true);
    expect(result.current.cartError).toContain("Retry syncing");

    mocks.fetchCart.mockResolvedValue(cart([rose, 2]));
    await act(() => result.current.reloadCart());
    expect(result.current.cartSyncBlocked).toBe(false);
    expect(result.current.cartError).toBe("");
  });

  it("refreshes the stored user on load and, throttled, when the tab regains attention", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    mocks.auth = signedIn(1);
    mocks.refreshCurrentUser.mockImplementation(async () => {
      const current = mocks.auth!.user;
      changeAuth({ ...current, loyalty_points: current.loyalty_points + 40 });
      return mocks.auth!.user;
    });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.user?.loyalty_points).toBe(40));
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(1);
    act(() => result.current.setCity("Samarkand"));

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(1);

    now += 61_000;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(2);
    expect(result.current.user?.loyalty_points).toBe(80);
    expect(result.current.city).toBe("Samarkand");

    now += 61_000;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.refreshCurrentUser).toHaveBeenCalledTimes(3);
  });

  it("does not refresh a profile for guests", async () => {
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.refreshCurrentUser).not.toHaveBeenCalled();
  });

  it("exposes a stable account key and drops account feedback on sign-out", async () => {
    mocks.auth = signedIn(1);
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(result.current.accountKey).toBe("account:1");
    act(() => changeAuth({ ...user(1), username: "renamed" }));
    expect(result.current.accountKey).toBe("account:1");

    act(() =>
      result.current.showToast("Could not sync wishlist with the server.", { tone: "error" }),
    );
    act(() => result.current.signOut());
    expect(mocks.logout).toHaveBeenCalledTimes(1);
    expect(result.current.accountKey).toBe("guest");
    expect(screen.getByRole("alert").textContent).toBe("");

    act(() => changeAuth(user(2)));
    expect(result.current.accountKey).toBe("account:2");
  });

  it("clears the local session without waiting for server-side revocation", async () => {
    mocks.auth = signedIn(1);
    mocks.fetchCart.mockResolvedValue(cart([rose, 1]));
    mocks.logout.mockImplementation(() => new Promise<void>(() => undefined));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart).toEqual({ rose: 1 }));
    act(() => result.current.signOut());
    expect(result.current.user).toBeNull();
    expect(result.current.cart).toEqual({});
    expect(result.current.name).toBe("");
  });

  it("signs out everywhere only after the server confirmed it", async () => {
    mocks.auth = signedIn(1);
    mocks.logoutEverywhere.mockRejectedValueOnce(
      new ApiError(503, { detail: "Service unavailable" }),
    );
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    let failure: unknown;
    await act(async () => {
      await result.current.signOutEverywhere().catch((error: unknown) => {
        failure = error;
      });
    });
    expect(failure).toBeInstanceOf(ApiError);
    expect(result.current.user?.id).toBe(1);

    await act(() => result.current.signOutEverywhere());
    expect(mocks.logoutEverywhere).toHaveBeenCalledTimes(2);
    expect(result.current.user).toBeNull();
    expect(result.current.accountKey).toBe("guest");
  });
});

describe("sessions the server ended", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  const messageKey = {
    expired: "sessionExpired",
    revoked: "sessionRevoked",
    reused: "sessionReused",
  } as const;

  /** What the API layer does: clear local auth, then say why. */
  function serverEndedSession(reason: SessionEndReason) {
    changeAuth(null);
    for (const listener of mocks.sessionEndListeners) listener(reason);
  }

  it.each(["expired", "revoked", "reused"] as const)(
    "shows the signed-out state and says why when the session was %s",
    async (reason) => {
      mocks.auth = signedIn(1);
      mocks.fetchCart.mockResolvedValue(cart([rose, 1]));
      const { result } = renderHook(useStore, { wrapper });
      await waitFor(() => expect(result.current.cart).toEqual({ rose: 1 }));

      act(() => serverEndedSession(reason));

      expect(result.current.user).toBeNull();
      expect(result.current.accountKey).toBe("guest");
      expect(result.current.cart).toEqual({});
      expect(screen.getByRole("status").textContent).toContain(copy.EN.account[messageKey[reason]]);
      // Signing out locally already happened; nothing else is revoked from here.
      expect(mocks.logout).not.toHaveBeenCalled();
    },
  );

  it("words the message in the selected language and follows a switch", async () => {
    mocks.auth = signedIn(1, { language: "RU" });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));

    act(() => serverEndedSession("revoked"));
    expect(screen.getByRole("status").textContent).toContain(copy.RU.account.sessionRevoked);

    act(() => result.current.setLanguage("UZ"));
    expect(screen.getByRole("status").textContent).toContain(copy.UZ.account.sessionRevoked);
  });

  it("stops listening when the provider unmounts", async () => {
    const { result, unmount } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    expect(mocks.sessionEndListeners.size).toBe(1);

    unmount();
    expect(mocks.sessionEndListeners.size).toBe(0);
  });
});

describe("hydration", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  function Probe() {
    const store = useStore();
    return (
      <p>{`${store.hydrated}|${store.accountKey}|${store.language}|${store.currency}|${store.city}`}</p>
    );
  }

  it("renders the same defaults on the server whatever this browser stored", () => {
    mocks.auth = signedIn(1);
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({
        schemaVersion: 2,
        selectionOwner: 1,
        language: "RU",
        currency: "UZS",
        city: "Samarkand",
        cart: {},
        favorites: [],
      }),
    );
    const html = renderToString(
      <StoreProvider>
        <Probe />
      </StoreProvider>,
    );
    expect(html).toContain("false|guest|EN|USD|Tashkent");
    // The live regions exist from the first paint, so the first toast is announced.
    expect(html).toContain('role="status"');
    expect(html).toContain('role="alert"');
  });

  it("leaves the document language alone until the stored language is applied", async () => {
    document.documentElement.lang = "ru";
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({ schemaVersion: 2, selectionOwner: null, language: "RU", cart: {} }),
    );
    const oldValues: Array<string | null> = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) oldValues.push(record.oldValue);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["lang"],
      attributeOldValue: true,
    });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.language).toBe("RU"));
    oldValues.push(...observer.takeRecords().map((record) => record.oldValue));
    observer.disconnect();
    expect(document.documentElement.lang).toBe("ru");
    expect(oldValues).not.toContain("en");
  });
});

describe("toasts", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  async function renderStore() {
    const rendered = renderHook(useStore, { wrapper });
    await waitFor(() => expect(rendered.result.current.hydrated).toBe(true));
    return rendered;
  }

  it("shows errors as dismissible alerts that do not time out", async () => {
    const { result } = await renderStore();
    const status = screen.getByRole("status");
    const alert = screen.getByRole("alert");
    expect(status.textContent).toBe("");
    expect(alert.textContent).toBe("");
    vi.useFakeTimers();

    act(() =>
      result.current.showToast("Could not sync wishlist with the server.", { tone: "error" }),
    );
    expect(alert.textContent).toContain("Could not sync wishlist with the server.");
    expect(alert.textContent).not.toContain("✓");
    expect(status.textContent).toBe("");
    act(() => vi.advanceTimersByTime(60_000));
    expect(alert.textContent).toContain("Could not sync wishlist with the server.");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(alert.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Dismiss notification" })).toBeNull();
  });

  it("announces confirmations politely and hides them after a few seconds", async () => {
    const { result } = await renderStore();
    const status = screen.getByRole("status");
    vi.useFakeTimers();
    act(() => result.current.addToCart(roseProduct, 1));
    expect(status.textContent).toContain("Rose");
    expect(status.querySelector('[data-tone="success"]')?.textContent).toContain("✓");
    act(() => vi.advanceTimersByTime(2_500));
    expect(status.textContent).toContain("Rose");
    act(() => vi.advanceTimersByTime(2_000));
    expect(status.textContent).toBe("");
  });

  it("never marks warnings or untyped messages with the success check", async () => {
    const { result } = await renderStore();
    const status = screen.getByRole("status");
    act(() => result.current.addToCart(roseProduct, 5));
    act(() => result.current.addToCart(roseProduct, 1));
    const warning = status.querySelector('[data-tone="warning"]');
    expect(warning?.textContent).toContain("All available stock is already in your cart.");
    expect(warning?.textContent).not.toContain("✓");

    act(() => result.current.showToast("Saved for later"));
    expect(status.querySelector('[data-tone="info"]')?.textContent).toContain("Saved for later");
    expect(status.textContent).not.toContain("✓");
  });

  it("pauses the timeout while the pointer is over the toast", async () => {
    const { result } = await renderStore();
    const status = screen.getByRole("status");
    vi.useFakeTimers();
    act(() => result.current.showToast("Order #5 created", { tone: "success" }));
    const toast = status.parentElement!;
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(30_000));
    expect(status.textContent).toContain("Order #5 created");
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(4_000));
    expect(status.textContent).toBe("");
  });

  it("renders inside an open modal dialog, where the rest of the page is inert", async () => {
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      // JSDOM has no top layer; treat an open dialog flagged as modal like showModal().
      if (selector === ":modal") {
        return (
          this instanceof HTMLDialogElement &&
          this.hasAttribute("open") &&
          this.dataset.modal === "true"
        );
      }
      return matches.call(this, selector);
    });
    const { result } = await renderStore();
    const dialog = document.createElement("dialog");
    dialog.dataset.modal = "true";
    document.body.append(dialog);
    await act(async () => {
      dialog.setAttribute("open", "");
    });
    act(() => result.current.showToast("Order #5 created", { tone: "success" }));
    expect(dialog.contains(screen.getByRole("status"))).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Order #5 created");

    await act(async () => {
      dialog.removeAttribute("open");
    });
    expect(dialog.contains(screen.getByRole("status"))).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("Order #5 created");

    await act(async () => {
      dialog.setAttribute("open", "");
    });
    expect(dialog.contains(screen.getByRole("status"))).toBe(true);
    // A drawer that unmounts while open takes its dialog out of the document.
    await act(async () => {
      dialog.remove();
    });
    expect(document.body.contains(screen.getByRole("status"))).toBe(true);
  });
});

describe("per-line quantity limit", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  // Plenty of stock: only the backend's CART_MAX_ITEM_QUANTITY (10) can stop the line.
  const bigRose: ApiProductListItem = { ...rose, stock_quantity: 50 };
  const bigRoseProduct = apiProductToProduct(bigRose);

  it("never sends a quantity above the limit the server enforces", async () => {
    mocks.auth = signedIn(1);
    mocks.fetchCart.mockResolvedValue(cart([bigRose, 10]));
    mocks.updateCart.mockResolvedValue(cart([bigRose, 10]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart).toEqual({ rose: 10 }));
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));

    act(() => result.current.setCartQty("rose", 11));
    act(() => result.current.addToCart(bigRoseProduct, 3));
    await waitFor(() => expect(result.current.cartLoading).toBe(false));

    expect(result.current.cart).toEqual({ rose: 10 });
    for (const [, quantity] of mocks.updateCart.mock.calls)
      expect(quantity).toBeLessThanOrEqual(10);
    expect(mocks.addCart).not.toHaveBeenCalled();
    expect(result.current.cartSyncBlocked).toBe(false);
    expect(screen.getByRole("status").textContent).toContain(
      "You already have 10 × Rose in your cart, the most you can order at once.",
    );
  });

  it("adds only up to the limit and says the limit, not the stock, stopped it", async () => {
    mocks.auth = signedIn(1);
    mocks.addCart.mockResolvedValue(cart([bigRose, 10]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));

    act(() => result.current.addToCart(bigRoseProduct, 15));

    expect(result.current.cart).toEqual({ rose: 10 });
    await waitFor(() => expect(mocks.addCart).toHaveBeenCalledWith(1, 10));
    const warning = screen.getByRole("status").querySelector('[data-tone="warning"]');
    expect(warning?.textContent).toContain(
      "Added 10 × Rose. You can order up to 10 of one item at a time.",
    );
    expect(warning?.textContent).not.toContain("stock");
  });

  it("shows why the server refused a change and reloads its cart instead of blocking", async () => {
    mocks.auth = signedIn(1);
    mocks.fetchCart.mockResolvedValue(cart([bigRose, 3]));
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cart).toEqual({ rose: 3 }));
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    const reason = "You can order at most 3 of one item at a time.";
    mocks.addCart.mockRejectedValueOnce(new ApiError(400, { quantity: [reason] }));

    act(() => result.current.addToCart(bigRoseProduct, 1));
    await waitFor(() => expect(mocks.fetchCart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.cartLoading).toBe(false));

    expect(result.current.cart).toEqual({ rose: 3 });
    expect(result.current.cartSyncBlocked).toBe(false);
    expect(result.current.cartError).toBe("");
    expect(screen.getByRole("status").textContent).toContain(reason);
  });

  it("explains merge adjustments by stock and order limits", async () => {
    mocks.merge.mockResolvedValue({
      ...merged(cart([bigRose, 10])),
      adjusted_products: ["rose"],
    });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.hydrated).toBe(true));
    act(() => result.current.addToCart(bigRoseProduct, 10));

    act(() => changeAuth(user(1)));
    await waitFor(() => expect(mocks.merge).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));

    expect(mocks.merge.mock.calls[0][0].items).toEqual([{ product_slug: "rose", quantity: 10 }]);
    expect(screen.getByRole("status").textContent).toContain(
      "Your saved selections were updated to match current stock and order limits.",
    );
  });
});

describe("delivery city", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  function storeCity(value: string) {
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({ schemaVersion: 2, selectionOwner: null, city: value, cart: {} }),
    );
  }

  it("moves a city the API does not serve to the first served city", async () => {
    mocks.fetchCities.mockResolvedValue([city(1, "Tashkent")]);
    storeCity("Samarkand");
    const { result } = renderHook(useStore, { wrapper });

    await waitFor(() => expect(result.current.city).toBe("Tashkent"));
    expect(JSON.parse(localStorage.getItem("bloompetal:v1")!).city).toBe("Tashkent");

    act(() => result.current.setCity("Bukhara"));
    await waitFor(() => expect(result.current.city).toBe("Tashkent"));
  });

  it("normalizes a city saved as a slug to its served name", async () => {
    storeCity("samarkand");
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.city).toBe("Samarkand"));
  });

  it("corrects an unserved city saved on the profile when the account signs in", async () => {
    mocks.fetchCities.mockResolvedValue([city(1, "Tashkent")]);
    mocks.auth = signedIn(1, { city: "Namangan" });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    await waitFor(() => expect(result.current.city).toBe("Tashkent"));
  });

  it("keeps the stored city while the city list cannot be loaded", async () => {
    mocks.fetchCities.mockRejectedValue(new OfflineError());
    storeCity("Samarkand");
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.fetchCities).toHaveBeenCalled());
    await act(async () => undefined);
    expect(result.current.city).toBe("Samarkand");

    // A failed list is fetched again next time instead of being cached.
    mocks.fetchCities.mockResolvedValue([city(1, "Tashkent")]);
    act(() => result.current.setCity("Bukhara"));
    await waitFor(() => expect(result.current.city).toBe("Tashkent"));
  });

  it("keeps the stored city when the API serves no city at all", async () => {
    mocks.fetchCities.mockResolvedValue([]);
    storeCity("Samarkand");
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.fetchCities).toHaveBeenCalled());
    await act(async () => undefined);
    expect(result.current.city).toBe("Samarkand");
  });
});

describe("localized store messages", () => {
  beforeEach(resetMocks);
  afterEach(tearDown);

  it("shows cart sync errors in the selected language and follows a language switch", async () => {
    mocks.auth = signedIn(1, { language: "RU" });
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(result.current.language).toBe("RU");
    mocks.addCart.mockRejectedValueOnce(new ApiError(502, { detail: "Bad gateway" }));

    act(() => result.current.addToCart(roseProduct, 1));
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(true));
    expect(result.current.cartError).toBe(copy.RU.cart.syncFailed);

    act(() => result.current.setLanguage("UZ"));
    expect(result.current.cartError).toBe(copy.UZ.cart.syncFailed);
  });

  it("asks the API for messages in the selected language once it is known", async () => {
    localStorage.setItem(
      "bloompetal:v1",
      JSON.stringify({ schemaVersion: 2, selectionOwner: null, language: "RU", cart: {} }),
    );
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(mocks.setRequestLanguage).toHaveBeenLastCalledWith("RU"));
    // Never the pre-hydration default.
    expect(mocks.setRequestLanguage).not.toHaveBeenCalledWith("EN");

    act(() => result.current.setLanguage("UZ"));
    expect(mocks.setRequestLanguage).toHaveBeenLastCalledWith("UZ");
  });

  it("words store toasts in the selected language", async () => {
    mocks.auth = signedIn(1, { language: "RU" });
    mocks.fetchWishlist.mockRejectedValue(new OfflineError());
    const { result } = renderHook(useStore, { wrapper });
    await waitFor(() => expect(result.current.cartSyncBlocked).toBe(false));
    expect(screen.getByRole("alert").textContent).toContain(copy.RU.cart.wishlistSyncFailed);

    act(() => result.current.setLanguage("EN"));
    expect(screen.getByRole("alert").textContent).toContain(copy.EN.cart.wishlistSyncFailed);
  });
});
