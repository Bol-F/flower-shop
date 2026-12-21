"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  addCartItem,
  addWishlistItem,
  ApiError,
  apiErrorMessage,
  clearRemoteCart,
  fetchCart,
  fetchCities,
  fetchPaymentConfiguration,
  fetchWishlist,
  loadAuth,
  mergeGuestSelections,
  logout as apiLogout,
  logoutEverywhere,
  refreshCurrentUser,
  removeCartItem,
  removeWishlistItem,
  setRequestLanguage,
  subscribeAuth,
  subscribeSessionEnd,
  updateCartItem,
  type ApiCart,
  type ApiCity,
  type AuthUser,
  type GuestSelectionMergeResult,
  type SessionEndReason,
} from "./api";
import { apiProductToProduct } from "./catalog";
import { servedCityName } from "./cities";
import { formatPrice as formatCurrencyPrice, UZS_PER_USD } from "./currency";
import { copy, fill } from "./i18n";
import {
  htmlLang,
  PERSISTED_STATE_KEY,
  revealSavedPreferences,
  savedCurrency,
  savedLanguage,
} from "./preferences";
import {
  emptySelection,
  hasSelections,
  limitedByLineCap,
  MAX_CART_LINE_QUANTITY,
  newGuestMerge,
  pendingSelection,
  readPendingGuestMerges,
  selectionFrom,
  stockLimit,
  type PendingGuestMerge,
  type SelectionState,
} from "./selection-state";
import type { CategoryId, Currency, Language, Product } from "./types";

/**
 * One small client store for everything that must survive navigation:
 * profile preferences (currency / name / city), favorites, the cart and
 * the catalog filters driven from the header. Persisted to localStorage.
 */

interface PersistedState extends SelectionState {
  schemaVersion: 2;
  selectionOwner: number | null;
  guestSelectionId: string | null;
  currency: Currency;
  language: Language;
  name: string;
  city: string;
}

const DEFAULTS: PersistedState = {
  schemaVersion: 2,
  selectionOwner: null,
  guestSelectionId: null,
  currency: "USD",
  language: "EN",
  name: "",
  city: "Tashkent",
  ...emptySelection(),
};

export interface CartLine {
  product: Product;
  qty: number;
  subtotal: number;
}

// Shared with the pre-paint script in app/layout.tsx.
const STORAGE_KEY = PERSISTED_STATE_KEY;
const PROFILE_REFRESH_INTERVAL_MS = 60_000;
const MAX_FAVORITES = 100;
const MAX_CART_PRODUCTS = 100;

type LanguageText = (typeof copy)[Language];
type CartText = LanguageText["cart"];
/** Store messages resolve against the current language when shown, so they follow a switch. */
type StoreText = (text: CartText, all: LanguageText) => string;

/** What to tell someone whose session the server ended. */
const SESSION_END_TEXT: Record<SessionEndReason, StoreText> = {
  expired: (_cart, text) => text.account.sessionExpired,
  revoked: (_cart, text) => text.account.sessionRevoked,
  reused: (_cart, text) => text.account.sessionReused,
};
type CartErrorKind = "syncFailed" | "syncPending";

export type ToastTone = "success" | "info" | "warning" | "error";

export interface ToastOptions {
  /** Defaults to "info". Errors stay until dismissed and are announced assertively. */
  tone?: ToastTone;
}

interface Toast {
  id: number;
  message: string | StoreText;
  tone: ToastTone;
}

/** null: stays until dismissed or replaced. */
const TOAST_DURATION_MS: Record<ToastTone, number | null> = {
  success: 4000,
  info: 4000,
  warning: 7000,
  error: null,
};

interface StoreValue extends PersistedState {
  /** False for the server render and the first client render (both use DEFAULTS). */
  hydrated: boolean;
  /**
   * "guest" or "account:<id>". Changes on sign-in, sign-out and account switch,
   * never on token refresh or profile edits: key per-account UI on it so private
   * component state is dropped with the account.
   */
  accountKey: string;
  paymentRate: number;
  syncPaymentRate: (rate: string) => void;
  /* backend account (null when browsing as guest) */
  user: AuthUser | null;
  setUser: (u: AuthUser | null) => void;
  signOut: () => void;
  /** Revokes every session of the account; rejects (and keeps this session) on failure. */
  signOutEverywhere: () => Promise<void>;
  /* catalog filters (session-only) */
  query: string;
  category: CategoryId | null;
  setQuery: (q: string) => void;
  setCategory: (c: CategoryId | null) => void;
  /* preferences */
  setCurrency: (c: Currency) => void;
  setLanguage: (l: Language) => void;
  setName: (n: string) => void;
  setCity: (c: string) => void;
  /* favorites */
  toggleFavorite: (product: Product | string) => void;
  /* cart */
  addToCart: (product: Product | string, qty?: number) => void;
  setCartQty: (id: string, qty: number) => void;
  removeFromCart: (id: string) => void;
  clearCart: (options?: { remote?: boolean }) => void;
  reloadCart: () => Promise<void>;
  cartLines: CartLine[];
  cartCount: number;
  cartLoading: boolean;
  cartError: string;
  cartSyncBlocked: boolean;
  /* feedback */
  showToast: (message: string, options?: ToastOptions) => void;
  dismissToast: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

function hydratePersisted(raw: string | null, currentUserId: number | null): PersistedState {
  if (!raw) return DEFAULTS;
  const parsed = JSON.parse(raw) as Partial<PersistedState>;
  const selections = selectionFrom(parsed);
  const { cart, cartProducts } = selections;

  // Very old snapshots stored bare ids. Without a product snapshot such a line
  // can be neither shown nor ordered, and would only inflate the cart badge.
  for (const id of Object.keys(cart)) {
    if (!cartProducts[id]) delete cart[id];
  }

  // v1 mixed guest and signed-in snapshots. If already signed in, treat that
  // legacy snapshot as account-owned rather than adding it a second time.
  const selectionOwner =
    parsed.schemaVersion === 2
      ? typeof parsed.selectionOwner === "number"
        ? parsed.selectionOwner
        : null
      : currentUserId;
  return {
    ...DEFAULTS,
    // Parsed exactly like the pre-paint script, so both agree on what is shown.
    currency: savedCurrency(parsed.currency),
    language: savedLanguage(parsed.language),
    name: typeof parsed.name === "string" ? parsed.name : "",
    city: typeof parsed.city === "string" ? parsed.city : "Tashkent",
    ...selections,
    selectionOwner,
    guestSelectionId:
      typeof parsed.guestSelectionId === "string" &&
      /^[0-9a-f-]{36}$/i.test(parsed.guestSelectionId)
        ? parsed.guestSelectionId
        : null,
  };
}

/**
 * Fold another tab's last write into this tab's state. Every guest tab shares
 * one guest snapshot, because guest selections exist only in this browser.
 * Account selections come from the server, so account tabs share preferences
 * only. A snapshot of another owner is ignored: this tab first has to handle
 * the auth change that produced it.
 */
function withStoredChanges(local: PersistedState, stored: PersistedState | null): PersistedState {
  if (!stored || stored.selectionOwner !== local.selectionOwner) return local;
  const shared: Partial<PersistedState> = {
    currency: stored.currency,
    language: stored.language,
    city: stored.city,
    name: stored.name,
  };
  if (local.selectionOwner === null) {
    Object.assign(shared, {
      favorites: stored.favorites,
      favoriteProducts: stored.favoriteProducts,
      cart: stored.cart,
      cartProducts: stored.cartProducts,
      guestSelectionId: stored.guestSelectionId,
    });
  }
  const differs = (Object.keys(shared) as Array<keyof PersistedState>).some(
    (key) => JSON.stringify(local[key]) !== JSON.stringify(shared[key]),
  );
  return differs ? { ...local, ...shared } : local;
}

function profilePreferences(user: AuthUser, previous: PersistedState) {
  return {
    city: user.city || previous.city,
    currency: user.currency || previous.currency,
    language: user.language || previous.language,
  };
}

const TRANSIENT_CLIENT_ERRORS = new Set([401, 408, 425, 429]);

/**
 * The server refused this exact bundle and will refuse it again, e.g. a merge
 * id already used for other contents. Auth, timeout and throttling responses
 * are transient, like network errors and 5xx.
 */
function isPermanentMergeRejection(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    !TRANSIENT_CLIENT_ERRORS.has(error.status) &&
    error.code !== "auth_changed"
  );
}

function cartStateFromApi(cart: ApiCart): Pick<PersistedState, "cart" | "cartProducts"> {
  const quantities: Record<string, number> = {};
  const snapshots: Record<string, Product> = {};

  for (const item of cart.items) {
    const product = apiProductToProduct(item.product);
    quantities[product.id] = item.quantity;
    snapshots[product.id] = product;
  }

  return { cart: quantities, cartProducts: snapshots };
}

/* A modal <dialog> makes everything outside it inert, so toasts render inside
 * the topmost one while it is open. */
function isModalDialog(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return false;
  }
}

function topModalDialog(): HTMLDialogElement | null {
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  for (let index = open.length - 1; index >= 0; index -= 1) {
    if (isModalDialog(open[index])) return open[index];
  }
  return null;
}

function noModalDialog(): HTMLDialogElement | null {
  return null;
}

function subscribeModalDialogs(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["open"],
  });
  return () => observer.disconnect();
}

const TOAST_STYLES: Record<ToastTone, { card: string; badge: string; icon: string }> = {
  success: { card: "bg-ink text-paper", badge: "bg-blossom text-white", icon: "✓" },
  info: { card: "bg-ink text-paper", badge: "bg-stone text-white", icon: "i" },
  warning: { card: "bg-ink text-paper", badge: "bg-bronze text-ink", icon: "!" },
  error: {
    card: "border border-berry bg-berrysoft text-berrydeep",
    badge: "bg-berry text-white",
    icon: "!",
  },
};

function ToastMessage({ toast, text }: { toast: Toast; text: LanguageText }) {
  const style = TOAST_STYLES[toast.tone];
  return (
    <span className="flex items-center gap-2.5" data-tone={toast.tone}>
      <span
        aria-hidden="true"
        className={`grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold ${style.badge}`}
      >
        {style.icon}
      </span>
      <span>
        {typeof toast.message === "string" ? toast.message : toast.message(text.cart, text)}
      </span>
    </span>
  );
}

/**
 * Both live regions stay mounted (empty when idle) so a new message is a
 * content change that screen readers announce. The dismiss control sits
 * outside them so it is not read as part of the message.
 */
function ToastRegion({
  toast,
  text,
  onDismiss,
  onHold,
  onRelease,
}: {
  toast: Toast | null;
  text: LanguageText;
  onDismiss: () => void;
  onHold: (reason: "pointer" | "focus") => void;
  onRelease: (reason: "pointer" | "focus") => void;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
      <div
        className={
          toast
            ? `pointer-events-auto flex min-w-0 max-w-xl animate-fade-up items-center rounded-md py-1 pr-1 pl-4 text-sm font-semibold shadow-lift [overflow-wrap:anywhere] ${TOAST_STYLES[toast.tone].card}`
            : undefined
        }
        onMouseEnter={() => onHold("pointer")}
        onMouseLeave={() => onRelease("pointer")}
        onFocus={() => onHold("focus")}
        onBlur={(event: FocusEvent<HTMLDivElement>) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            onRelease("focus");
          }
        }}
      >
        <div role="status" aria-live="polite" aria-atomic="true">
          {toast && toast.tone !== "error" ? (
            <ToastMessage key={toast.id} toast={toast} text={text} />
          ) : null}
        </div>
        <div role="alert" aria-live="assertive" aria-atomic="true">
          {toast?.tone === "error" ? (
            <ToastMessage key={toast.id} toast={toast} text={text} />
          ) : null}
        </div>
        {toast ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={text.cart.dismissNotification}
            className="ml-1 grid size-11 shrink-0 place-items-center rounded-md text-xl leading-none transition-colors hover:bg-white/10 focus-visible:outline-white"
          >
            <span aria-hidden="true">×</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [persisted, setPersisted] = useState<PersistedState>(DEFAULTS);
  const persistedRef = useRef(persisted);
  const [user, setUserState] = useState<AuthUser | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [paymentRate, setPaymentRate] = useState(UZS_PER_USD);
  const syncPaymentRate = useCallback((value: string) => {
    const rate = Number(value);
    if (Number.isFinite(rate) && rate > 0) setPaymentRate(rate);
  }, []);
  const [refreshingCart, setRefreshingCart] = useState(false);
  const [pendingCartWrites, setPendingCartWrites] = useState(0);
  const cartLoading = refreshingCart || pendingCartWrites > 0;
  const [cartErrorKind, setCartErrorKind] = useState<CartErrorKind | null>(null);
  const [cartSyncBlocked, setCartSyncBlocked] = useState(false);
  const blockedRef = useRef(false);
  const sessionRef = useRef({ userId: null as number | null, generation: 0 });
  const initializedRef = useRef(false);
  // False after this tab failed to persist: storage is then older than memory.
  const storageCurrentRef = useRef(true);
  const lastProfileRefresh = useRef(Number.NEGATIVE_INFINITY);
  // One successful city list per page load; a failed request is retried later.
  const servedCities = useRef<Promise<ApiCity[]> | null>(null);
  const pendingMemory = useRef(new Map<number, PendingGuestMerge[]>());
  const pendingStorageUnavailable = useRef(new Set<number>());
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const cartRevision = useRef(0);
  const wishlistRevision = useRef(0);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryId | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastRef = useRef<Toast | null>(null);
  const toastSequence = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastHolds = useRef(new Set<"pointer" | "focus">());
  const modalHost = useSyncExternalStore(subscribeModalDialogs, topModalDialog, noModalDialog);

  const readStoredSnapshot = useCallback((): PersistedState | null => {
    if (!storageCurrentRef.current) return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? hydratePersisted(raw, loadAuth()?.user.id ?? null) : null;
    } catch {
      return null;
    }
  }, []);

  const commit = useCallback(
    (change: (previous: PersistedState) => PersistedState) => {
      // Re-read before writing so this tab never overwrites another tab's newer edits.
      const base = initializedRef.current
        ? withStoredChanges(persistedRef.current, readStoredSnapshot())
        : persistedRef.current;
      let next = change(base);
      if (next.selectionOwner === null && !next.guestSelectionId && hasSelections(next)) {
        next = { ...next, guestSelectionId: crypto.randomUUID() };
      }
      persistedRef.current = next;
      setPersisted(next);
      if (!initializedRef.current) return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        storageCurrentRef.current = true;
      } catch {
        // Keep checkout and sign-in usable when browser storage is unavailable.
        storageCurrentRef.current = false;
      }
    },
    [readStoredSnapshot],
  );

  const blockCart = useCallback((blocked: boolean) => {
    blockedRef.current = blocked;
    setCartSyncBlocked(blocked);
  }, []);

  const readPending = useCallback((userId: number) => {
    if (pendingStorageUnavailable.current.has(userId)) {
      return pendingMemory.current.get(userId) ?? [];
    }
    try {
      const pending = readPendingGuestMerges(
        localStorage.getItem(`bloompetal:guest-merge:v1:${userId}`),
      );
      pendingMemory.current.set(userId, pending);
      return pending;
    } catch {
      pendingStorageUnavailable.current.add(userId);
      return pendingMemory.current.get(userId) ?? [];
    }
  }, []);

  const savePending = useCallback((userId: number, pending: PendingGuestMerge[]) => {
    pendingMemory.current.set(userId, pending);
    try {
      const key = `bloompetal:guest-merge:v1:${userId}`;
      if (pending.length) localStorage.setItem(key, JSON.stringify(pending));
      else localStorage.removeItem(key);
    } catch {
      // A blocked storage API still has the in-memory retry bundle for this tab.
      pendingStorageUnavailable.current.add(userId);
    }
  }, []);

  const dropPending = useCallback(
    (userId: number, mergeId: string) => {
      savePending(
        userId,
        readPending(userId).filter((item) => item.payload.merge_id !== mergeId),
      );
    },
    [readPending, savePending],
  );

  const stopToastTimer = useCallback(() => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = null;
  }, []);

  const startToastTimer = useCallback(() => {
    stopToastTimer();
    const current = toastRef.current;
    const duration = current ? TOAST_DURATION_MS[current.tone] : null;
    if (!current || duration === null || toastHolds.current.size) return;
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null;
      if (toastRef.current?.id !== current.id) return;
      toastRef.current = null;
      setToast(null);
    }, duration);
  }, [stopToastTimer]);

  const dismissToast = useCallback(() => {
    stopToastTimer();
    toastHolds.current.clear();
    toastRef.current = null;
    setToast(null);
  }, [stopToastTimer]);

  const showToast = useCallback(
    (message: string | StoreText, options?: ToastOptions) => {
      toastSequence.current += 1;
      const next: Toast = { id: toastSequence.current, message, tone: options?.tone ?? "info" };
      toastRef.current = next;
      setToast(next);
      startToastTimer();
    },
    [startToastTimer],
  );

  const holdToast = useCallback(
    (reason: "pointer" | "focus") => {
      toastHolds.current.add(reason);
      stopToastTimer();
    },
    [stopToastTimer],
  );

  const releaseToast = useCallback(
    (reason: "pointer" | "focus") => {
      if (!toastHolds.current.delete(reason)) return;
      startToastTimer();
    },
    [startToastTimer],
  );

  useEffect(() => stopToastTimer, [stopToastTimer]);

  useEffect(() => {
    // Moving into or out of a dialog remounts the region; the old node never
    // reports pointer leave or blur, so its holds must not keep the toast forever.
    toastHolds.current.clear();
    startToastTimer();
  }, [modalHost, startToastTimer]);

  const applyUser = useCallback(
    (nextUser: AuthUser | null) => {
      const nextId = nextUser?.id ?? null;
      const changed = sessionRef.current.userId !== nextId;
      if (changed) {
        sessionRef.current = { userId: nextId, generation: sessionRef.current.generation + 1 };
        queueRef.current = Promise.resolve();
        cartRevision.current += 1;
        wishlistRevision.current += 1;
        setRefreshingCart(false);
        setPendingCartWrites(0);
        setCartErrorKind(null);
        blockCart(nextId !== null);
        // Feedback about the previous account must not stay on screen for the next one.
        dismissToast();
      }
      const stored = readStoredSnapshot();
      // Build the merge from the shared guest snapshot, which includes other tabs' edits.
      const previous = withStoredChanges(persistedRef.current, stored);
      // Another tab already moved this guest session into an account. This tab's
      // stale guest copy must not become a second merge under the same id.
      const claimedElsewhere =
        previous.selectionOwner === null && stored !== null && stored.selectionOwner !== null;
      if (
        changed &&
        nextId !== null &&
        previous.selectionOwner === null &&
        !claimedElsewhere &&
        hasSelections(previous)
      ) {
        const merge = newGuestMerge(previous, previous.guestSelectionId ?? crypto.randomUUID());
        if (merge) {
          const pending = readPending(nextId);
          if (!pending.some((item) => item.payload.merge_id === merge.payload.merge_id)) {
            savePending(nextId, [...pending, merge]);
          }
        }
      }
      commit((prev) => {
        const ownerChanged = prev.selectionOwner !== nextId;
        return {
          ...prev,
          ...(ownerChanged
            ? nextId === null
              ? emptySelection()
              : pendingSelection(readPending(nextId))
            : {}),
          selectionOwner: nextId,
          guestSelectionId:
            nextId === null && prev.selectionOwner === null ? prev.guestSelectionId : null,
          name: nextUser?.username || (nextId === null ? "" : prev.name),
          // Profile values seed the device preferences only when an account takes
          // over; token refreshes and reloads keep the city/currency/language chosen here.
          ...(ownerChanged && nextUser ? profilePreferences(nextUser, prev) : {}),
        };
      });
      setUserState(nextUser);
    },
    [blockCart, commit, dismissToast, readPending, readStoredSnapshot, savePending],
  );

  type Session = typeof sessionRef.current;
  const isCurrent = useCallback(
    (session: Session) =>
      session.userId !== null &&
      sessionRef.current.generation === session.generation &&
      sessionRef.current.userId === session.userId &&
      loadAuth()?.user.id === session.userId,
    [],
  );

  const enqueue = useCallback(
    (session: Session, action: () => Promise<void>) => {
      const task = queueRef.current.then(async () => {
        if (isCurrent(session)) await action();
      });
      // Keep a failed operation from preventing a later explicit retry.
      queueRef.current = task.catch(() => undefined);
      return task;
    },
    [isCurrent],
  );

  // The error (and its Retry action) stays until reloadCart succeeds: a later
  // successful write does not repair the change that failed before it.
  const applyRemoteCart = useCallback(
    (cart: ApiCart) => {
      commit((prev) => ({ ...prev, ...cartStateFromApi(cart) }));
    },
    [commit],
  );

  const reloadCart = useCallback(async () => {
    const session = sessionRef.current;
    if (session.userId === null) return;
    const userId = session.userId;
    const expectedCartRevision = cartRevision.current;
    const expectedWishlistRevision = wishlistRevision.current;
    await enqueue(session, async () => {
      setRefreshingCart(true);
      try {
        let cart: ApiCart | undefined;
        let wishlist: Awaited<ReturnType<typeof fetchWishlist>> | undefined;
        let rejected = false;
        for (const pending of readPending(userId)) {
          if (!isCurrent(session)) return;
          let result: GuestSelectionMergeResult;
          try {
            result = await mergeGuestSelections(pending.payload);
          } catch (error) {
            if (!isCurrent(session) || !isPermanentMergeRejection(error)) throw error;
            // Retrying cannot succeed, and resending the bundle under a new id
            // would add items a first, accepted merge already added.
            dropPending(userId, pending.payload.merge_id);
            rejected = true;
            continue;
          }
          if (!isCurrent(session)) return;
          // Only discard after confirmation. A lost response safely retries the
          // same merge id, never an additive POST for each guest cart item.
          dropPending(userId, pending.payload.merge_id);
          cart = result.cart;
          wishlist = result.wishlist;
          if (result.adjusted_products.length || result.unavailable_products.length) {
            // Stock and the per-line limit both clamp merged quantities.
            showToast((t) => t.selectionsAdjusted, { tone: "warning" });
          }
        }
        if (rejected) {
          showToast((t) => t.selectionsRejected, { tone: "error" });
        }
        if (!cart || !wishlist) {
          const [remoteCart, remoteWishlist] = await Promise.allSettled([
            fetchCart(),
            fetchWishlist(),
          ]);
          if (remoteCart.status === "rejected") throw remoteCart.reason;
          cart = remoteCart.value;
          if (remoteWishlist.status === "fulfilled") wishlist = remoteWishlist.value;
          else if (isCurrent(session)) {
            showToast((t) => t.wishlistSyncFailed, { tone: "error" });
          }
        }
        if (!isCurrent(session)) return;
        if (cartRevision.current === expectedCartRevision) applyRemoteCart(cart);
        if (wishlist && wishlistRevision.current === expectedWishlistRevision) {
          const products = wishlist;
          commit((prev) => ({
            ...prev,
            favorites: products.map((product) => product.slug),
            favoriteProducts: Object.fromEntries(
              products.map((product) => [product.slug, apiProductToProduct(product)]),
            ),
          }));
        }
        blockCart(false);
        setCartErrorKind(null);
      } catch {
        if (!isCurrent(session)) return;
        blockCart(true);
        setCartErrorKind("syncPending");
      } finally {
        if (isCurrent(session)) setRefreshingCart(false);
      }
    });
  }, [applyRemoteCart, blockCart, commit, dropPending, enqueue, isCurrent, readPending, showToast]);

  useEffect(() => {
    let active = true;
    void fetchPaymentConfiguration()
      .then((config) => {
        if (active) syncPaymentRate(config.uzs_per_price_unit);
      })
      .catch(() => {
        // Demo/offline catalog retains the documented default rate.
      });
    return () => {
      active = false;
    };
  }, [syncPaymentRate]);

  useEffect(() => {
    // one-time hydration from localStorage: the server render must use
    // DEFAULTS, so the stored state can only be applied after mount
    if (!initializedRef.current) {
      initializedRef.current = true;
      try {
        const state = hydratePersisted(
          localStorage.getItem(STORAGE_KEY),
          loadAuth()?.user.id ?? null,
        );
        commit(() => state);
      } catch {
        /* corrupted storage — fall back to defaults */
      }
    }
    const applyAuth = (auth: ReturnType<typeof loadAuth>) => {
      applyUser(auth?.user ?? null);
    };
    applyAuth(loadAuth());
    // Browser-only storage/auth hydration must follow the server's default render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHydrated(true);
    const syncFromOtherTab = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      // Adopt without writing back, so two tabs never echo the same snapshot.
      const next = withStoredChanges(persistedRef.current, readStoredSnapshot());
      if (next === persistedRef.current) return;
      persistedRef.current = next;
      setPersisted(next);
    };
    window.addEventListener("storage", syncFromOtherTab);
    const unsubscribe = subscribeAuth(applyAuth);
    // The auth listener above has already shown the signed-out state; say why.
    const unsubscribeSessionEnd = subscribeSessionEnd((reason) => {
      showToast(SESSION_END_TEXT[reason], { tone: "warning" });
    });
    return () => {
      unsubscribe();
      unsubscribeSessionEnd();
      window.removeEventListener("storage", syncFromOtherTab);
    };
  }, [applyUser, commit, readStoredSnapshot, showToast]);

  const userId = user?.id ?? null;
  useEffect(() => {
    if (!hydrated || userId === null) return;
    const timer = window.setTimeout(() => {
      void reloadCart();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [hydrated, reloadCart, userId]);

  useEffect(() => {
    if (!hydrated) return;
    // The stored user is a login-time copy: re-read loyalty points and staff
    // status on load and when the tab regains attention. The API layer writes a
    // changed user through the auth listener above.
    const refreshProfile = () => {
      if (!loadAuth()) return;
      const now = Date.now();
      if (now - lastProfileRefresh.current < PROFILE_REFRESH_INTERVAL_MS) return;
      lastProfileRefresh.current = now;
      void refreshCurrentUser();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshProfile();
    };
    refreshProfile();
    window.addEventListener("focus", refreshProfile);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refreshProfile);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [hydrated]);

  const city = persisted.city;
  useEffect(() => {
    if (!hydrated) return;
    // A stored or profile-saved city the API does not serve empties the catalog
    // and blocks checkout. Normalize it once the served list is known; while the
    // list cannot be loaded the stored choice stays as it is.
    let active = true;
    servedCities.current ??= fetchCities();
    const request = servedCities.current;
    request.then(
      (cities) => {
        if (!active) return;
        const stored = persistedRef.current.city;
        const next = servedCityName(cities, stored);
        if (next === null || next === stored) return;
        commit((prev) => (prev.city === stored ? { ...prev, city: next } : prev));
      },
      () => {
        if (servedCities.current === request) servedCities.current = null;
      },
    );
    return () => {
      active = false;
    };
  }, [city, commit, hydrated]);

  // A layout effect: it runs after the saved preferences reach the DOM and
  // before that frame is painted, so the page the pre-paint script hid
  // reappears already in the saved language and currency.
  useLayoutEffect(() => {
    // Before hydration the language is only the default, not the visitor's.
    if (!hydrated) return;
    document.documentElement.lang = htmlLang(persisted.language);
    revealSavedPreferences();
    // Server messages (stock, limits, validation) then arrive in the same language.
    setRequestLanguage(persisted.language);
  }, [hydrated, persisted.language]);

  const signOut = useCallback(() => {
    // Local auth is cleared synchronously; server-side revocation is best effort.
    void apiLogout();
    applyUser(null);
  }, [applyUser]);

  const signOutEverywhere = useCallback(async () => {
    await logoutEverywhere();
    applyUser(null);
  }, [applyUser]);

  const setUser = applyUser;

  const setName = useCallback(
    (name: string) => {
      commit((prev) => (prev.name === name ? prev : { ...prev, name }));
    },
    [commit],
  );

  const syncCartMutation = useCallback(
    (action: () => Promise<ApiCart | void>) => {
      const session = sessionRef.current;
      const expectedRevision = cartRevision.current;
      setPendingCartWrites((count) => count + 1);
      void enqueue(session, async () => {
        try {
          const cart = await action();
          if (isCurrent(session) && cart && cartRevision.current === expectedRevision) {
            applyRemoteCart(cart);
          }
        } catch (error) {
          if (!isCurrent(session)) return;
          blockCart(true);
          if (error instanceof ApiError && error.status === 400) {
            // The server refused this change (stock, the per-line limit, an
            // unavailable product) and would refuse a retry too: say why and
            // replace the optimistic local cart with the server's.
            const reason = apiErrorMessage(error, "");
            showToast((t) => reason || t.changeRefused, { tone: "warning" });
            void reloadCart();
            return;
          }
          setCartErrorKind("syncFailed");
        } finally {
          if (isCurrent(session)) setPendingCartWrites((count) => count - 1);
        }
      });
    },
    [applyRemoteCart, blockCart, enqueue, isCurrent, reloadCart, showToast],
  );

  const value = useMemo<StoreValue>(() => {
    const update = (patch: Partial<PersistedState>) => commit((prev) => ({ ...prev, ...patch }));

    const productFor = (productOrId: Product | string) => {
      if (typeof productOrId !== "string") return productOrId;
      return (
        persistedRef.current.cartProducts[productOrId] ??
        persistedRef.current.favoriteProducts[productOrId]
      );
    };

    const canEditSelections = () => {
      if (sessionRef.current.userId === null || !blockedRef.current) return true;
      showToast((t) => t.syncBeforeEditing, { tone: "error" });
      void reloadCart();
      return false;
    };

    const updateLocalCart = (product: Product, qty: number, mode: "add" | "set") => {
      cartRevision.current += 1;
      commit((prev) => {
        const requested = mode === "add" ? (prev.cart[product.id] ?? 0) + qty : qty;
        const nextQty = Math.min(Math.max(0, Math.floor(requested)), stockLimit(product));
        const cart = { ...prev.cart };
        const cartProducts = { ...prev.cartProducts, [product.id]: product };
        if (nextQty <= 0) {
          delete cart[product.id];
          delete cartProducts[product.id];
        } else {
          cart[product.id] = nextQty;
        }
        return { ...prev, cart, cartProducts };
      });
    };

    const removeLocalCartItem = (id: string) => {
      cartRevision.current += 1;
      commit((prev) => {
        const cart = { ...prev.cart };
        const cartProducts = { ...prev.cartProducts };
        delete cart[id];
        delete cartProducts[id];
        return { ...prev, cart, cartProducts };
      });
    };

    const cartLines = Object.entries(persisted.cart).flatMap(([id, qty]) => {
      const product = persisted.cartProducts[id];
      return product ? [{ product, qty, subtotal: product.price * qty }] : [];
    });

    return {
      ...persisted,
      paymentRate,
      syncPaymentRate,
      hydrated,
      accountKey: user ? `account:${user.id}` : "guest",
      user,
      setUser,
      signOut,
      signOutEverywhere,
      query,
      category,
      setQuery,
      setCategory,
      setCurrency: (currency) => update({ currency }),
      setLanguage: (language) => update({ language }),
      setName,
      setCity: (city) => update({ city }),
      toggleFavorite: (productOrId) => {
        if (!canEditSelections()) return;
        const product = productFor(productOrId);
        const id = typeof productOrId === "string" ? productOrId : productOrId.id;
        const willRemove = persistedRef.current.favorites.includes(id);
        if (!willRemove && persistedRef.current.favorites.length >= MAX_FAVORITES) {
          showToast((t) => fill(t.favoritesLimit, { count: MAX_FAVORITES }), { tone: "warning" });
          return;
        }

        wishlistRevision.current += 1;
        commit((prev) => ({
          ...prev,
          favorites: willRemove ? prev.favorites.filter((f) => f !== id) : [...prev.favorites, id],
          favoriteProducts: product
            ? { ...prev.favoriteProducts, [id]: product }
            : prev.favoriteProducts,
        }));

        if (user && product?.backendId) {
          const session = sessionRef.current;
          void enqueue(session, async () => {
            try {
              if (willRemove) await removeWishlistItem(product.backendId!);
              else await addWishlistItem(product.backendId!);
            } catch {
              if (isCurrent(session)) {
                showToast((t) => t.wishlistSyncFailed, { tone: "error" });
              }
            }
          });
        }
      },
      addToCart: (productOrId, qty = 1) => {
        if (!canEditSelections() || !Number.isFinite(qty) || qty <= 0) return;
        const product = productFor(productOrId);
        if (!product) return;
        const previousQty = persistedRef.current.cart[product.id] ?? 0;
        if (
          previousQty === 0 &&
          Object.keys(persistedRef.current.cart).length >= MAX_CART_PRODUCTS
        ) {
          showToast((t) => fill(t.productsLimit, { count: MAX_CART_PRODUCTS }), {
            tone: "warning",
          });
          return;
        }
        updateLocalCart(product, qty, "add");
        const addedQty = (persistedRef.current.cart[product.id] ?? 0) - previousQty;
        // Which limit stopped the line: the shop's stock, or the per-line cap.
        const capped = limitedByLineCap(product);
        const limitValues = { count: MAX_CART_LINE_QUANTITY, name: product.name, qty: addedQty };
        if (addedQty <= 0) {
          showToast((t) => (capped ? fill(t.lineLimitReached, limitValues) : t.allStockInCart), {
            tone: "warning",
          });
          return;
        }

        if (user && product.backendId) {
          syncCartMutation(() => addCartItem(product.backendId!, addedQty));
        }
        if (addedQty < Math.floor(qty)) {
          showToast((t) => fill(capped ? t.addedUpToLimit : t.addedAllStock, limitValues), {
            tone: "warning",
          });
          return;
        }
        const language = persistedRef.current.language;
        const text = copy[language].detail;
        showToast(
          fill(addedQty === 1 ? text.addedOne : text.addedMany, {
            qty: addedQty,
            name: product.name,
          }),
          { tone: "success" },
        );
      },
      setCartQty: (id, qty) => {
        if (!canEditSelections() || !Number.isFinite(qty)) return;
        const product = productFor(id);
        if (!product) return;
        updateLocalCart(product, qty, "set");

        if (user && product.backendId) {
          const finalQty = persistedRef.current.cart[id] ?? 0;
          syncCartMutation(() =>
            finalQty <= 0
              ? removeCartItem(product.backendId!)
              : updateCartItem(product.backendId!, finalQty),
          );
        }
      },
      removeFromCart: (id) => {
        if (!canEditSelections()) return;
        const product = productFor(id);
        removeLocalCartItem(id);
        if (user && product?.backendId) {
          syncCartMutation(() => removeCartItem(product.backendId!));
        }
      },
      clearCart: (options) => {
        if (options?.remote !== false && !canEditSelections()) return;
        cartRevision.current += 1;
        commit((prev) => ({ ...prev, cart: {}, cartProducts: {} }));
        if (user && options?.remote !== false) {
          syncCartMutation(clearRemoteCart);
        }
      },
      reloadCart,
      cartLines,
      cartCount: Object.values(persisted.cart).reduce((a, b) => a + b, 0),
      cartLoading,
      cartError: cartErrorKind ? copy[persisted.language].cart[cartErrorKind] : "",
      cartSyncBlocked,
      showToast,
      dismissToast,
    };
  }, [
    persisted,
    paymentRate,
    syncPaymentRate,
    hydrated,
    user,
    setUser,
    setName,
    signOut,
    signOutEverywhere,
    query,
    category,
    commit,
    enqueue,
    isCurrent,
    reloadCart,
    cartLoading,
    cartErrorKind,
    cartSyncBlocked,
    syncCartMutation,
    showToast,
    dismissToast,
  ]);

  const toastRegion = (
    <ToastRegion
      toast={toast}
      text={copy[persisted.language]}
      onDismiss={dismissToast}
      onHold={holdToast}
      onRelease={releaseToast}
    />
  );

  return (
    <StoreContext.Provider value={value}>
      {children}
      {/* app-wide toast: one at a time, bottom center, inside an open modal dialog */}
      {modalHost ? createPortal(toastRegion, modalHost) : toastRegion}
    </StoreContext.Provider>
  );
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}

export function usePriceFormatter(): (amount: number, currency: Currency) => string {
  const { paymentRate, language } = useStore();
  return useCallback(
    (amount: number, currency: Currency) =>
      formatCurrencyPrice(amount, currency, paymentRate, language),
    [paymentRate, language],
  );
}
