// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  OfflineError,
  createOrder,
  fetchCities,
  fetchDeliveryZones,
  fetchPaymentConfiguration,
  initializePayment,
  validatePromoCode,
  type ApiOrder,
  type ApiPaymentAttempt,
} from "@/lib/api";
import { products } from "@/lib/data";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Language, Product } from "@/lib/types";
import { leaveFor } from "../account/navigation";
import CartDrawer from "./CartDrawer";

vi.mock("@/lib/store", () => ({
  useStore: vi.fn(),
  usePriceFormatter: () => (value: number) => String(value),
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  createOrder: vi.fn(),
  fetchCities: vi.fn(),
  fetchDeliveryZones: vi.fn(),
  fetchPaymentConfiguration: vi.fn(),
  validatePromoCode: vi.fn(),
  initializePayment: vi.fn(),
}));
vi.mock("../account/navigation", () => ({ leaveFor: vi.fn() }));
vi.mock("leaflet", () => {
  const map = {
    setView: vi.fn(() => map),
    on: vi.fn(),
    remove: vi.fn(),
    invalidateSize: vi.fn(),
  };
  return {
    map: vi.fn(() => map),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    control: { zoom: vi.fn(() => ({ addTo: vi.fn() })) },
    divIcon: vi.fn(() => ({})),
    marker: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), setLatLng: vi.fn() })),
  };
});

// JSDOM lacks the native dialog methods.
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  },
  close: {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  },
});

const longName = "Garden roses with eucalyptus in a tall hand-thrown ceramic vase";
const bouquet: Product = {
  ...products[0],
  id: "garden-roses",
  slug: "garden-roses",
  name: longName,
  price: 10,
  stock: 5,
  isAvailable: true,
  isInStock: true,
};
const reloadCart = vi.fn<() => Promise<void>>();
const setCartQty = vi.fn();
const onClose = vi.fn();

function mockStore(overrides: Record<string, unknown> = {}) {
  vi.mocked(useStore).mockReturnValue({
    user: { id: 1, username: "QA buyer", address: "QA street 1", phone: "+998901234567" },
    language: "EN",
    currency: "USD",
    city: "Tashkent",
    cartCount: 1,
    cartLines: [{ product: bouquet, qty: 1, subtotal: 10 }],
    cartLoading: false,
    cartSyncBlocked: false,
    cartError: "",
    syncPaymentRate: vi.fn(),
    showToast: vi.fn(),
    clearCart: vi.fn(),
    reloadCart,
    setCartQty,
    removeFromCart: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useStore>);
}

beforeAll(async () => {
  // Warm the lazily loaded map picker so tests do not race the dynamic import.
  await import("../DeliveryMapPicker");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T10:00:00+05:00"));
  reloadCart.mockResolvedValue(undefined);
  mockStore();
  vi.mocked(fetchCities).mockResolvedValue([
    {
      id: 1,
      name: "Tashkent",
      slug: "tashkent",
      country: "Uzbekistan",
      currency: "UZS",
      is_active: true,
      default_delivery_fee: "8.50",
      free_delivery_threshold: "100.00",
    },
  ]);
  vi.mocked(fetchDeliveryZones).mockResolvedValue([]);
  vi.mocked(fetchPaymentConfiguration).mockResolvedValue({
    uzs_per_price_unit: "12650",
    methods: [
      {
        id: "cash",
        payment_method: "cash",
        provider: "cash",
        label: "Cash on delivery",
        detail: "Pay the courier when your flowers arrive",
        enabled: true,
        test_mode: false,
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const createdOrder = {
  id: 77,
  payment_method: "cash",
  payment_method_display: "Cash on delivery",
  payment_status: "unpaid",
  payment_status_display: "Unpaid",
  payment_reference: "",
  latest_payment: null,
} as unknown as ApiOrder;

function pendingOrder() {
  let resolve!: (order: ApiOrder) => void;
  vi.mocked(createOrder).mockReturnValueOnce(
    new Promise<ApiOrder>((settle) => {
      resolve = settle;
    }),
  );
  return (order: ApiOrder = createdOrder) => resolve(order);
}

const checkoutIds = () => vi.mocked(createOrder).mock.calls.map(([payload]) => payload.checkout_id);

async function openCheckout(language: Language = "EN") {
  render(<CartDrawer onClose={onClose} />);
  return startCheckout(language);
}

async function startCheckout(language: Language = "EN") {
  fireEvent.click(screen.getByRole("button", { name: copy[language].cart.checkout }));
  const submit = await screen.findByRole("button", {
    name: copy[language].checkout.placeCashOrder,
  });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  return submit.closest("form")!;
}

function textLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(textLeaves);
  return [];
}

describe("map address search", () => {
  it("searches on Enter instead of submitting the checkout form", async () => {
    const search = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ lat: "41.3", lon: "69.2", display_name: "Amir Temur Avenue 1" }],
    });
    vi.stubGlobal("fetch", search);
    await openCheckout();

    fireEvent.click(screen.getByRole("button", { name: "Choose on map" }));
    // The "Delivery address" label names the map search box too.
    const input = await screen.findByRole("textbox", { name: "Delivery address" });
    fireEvent.change(input, { target: { value: "Amir Temur 1" } });

    const notCancelled = fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

    expect(notCancelled).toBe(false);
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(String(search.mock.calls[0][0])).toContain(
      `nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent("Amir Temur 1")}`,
    );
    expect(await screen.findByText(/Address found on the map\./)).toBeTruthy();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it("does not let a late search result replace an address typed afterwards", async () => {
    let respond!: (value: unknown) => void;
    const search = vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    );
    vi.stubGlobal("fetch", search);
    const form = await openCheckout();
    fireEvent.click(screen.getByRole("button", { name: copy.EN.checkout.chooseOnMap }));
    const input = await screen.findByRole("textbox", { name: "Delivery address" });
    fireEvent.change(input, { target: { value: "Amir Temur 1" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(search).toHaveBeenCalledTimes(1);

    // The shopper gives up on the map and types the address with the apartment.
    fireEvent.click(screen.getByRole("button", { name: copy.EN.checkout.typeAddress }));
    expect(search.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const typed = screen.getByRole("textbox", { name: "Delivery address" });
    fireEvent.change(typed, { target: { value: "Chilonzor 5, apt 12" } });
    await act(async () =>
      respond({
        ok: true,
        json: async () => [{ lat: "41.3", lon: "69.2", display_name: "Amir Temur Avenue 1" }],
      }),
    );

    expect(
      (screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement).value,
    ).toBe("Chilonzor 5, apt 12");
    vi.mocked(createOrder).mockResolvedValueOnce(createdOrder);
    await act(async () => fireEvent.submit(form));
    expect(createOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery_address: "Chilonzor 5, apt 12",
        delivery_lat: null,
        delivery_lng: null,
      }),
    );
  });
});

describe("order submission", () => {
  it("reuses one checkout_id when retrying after a lost response", async () => {
    vi.mocked(createOrder)
      .mockRejectedValueOnce(new OfflineError())
      .mockRejectedValueOnce(new ApiError(502, { detail: "Bad gateway" }))
      .mockResolvedValueOnce(createdOrder);
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));
    await act(async () => fireEvent.submit(form));
    await act(async () => fireEvent.submit(form));

    const ids = checkoutIds();
    expect(ids).toHaveLength(3);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(new Set(ids).size).toBe(1);
    expect(screen.getByText("Order #77")).toBeTruthy();
  });

  it("starts a new checkout_id once the shopper edits the order", async () => {
    vi.mocked(createOrder)
      .mockRejectedValueOnce(new OfflineError())
      .mockRejectedValueOnce(new OfflineError());
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));
    fireEvent.change(screen.getByRole("textbox", { name: "Contact phone" }), {
      target: { value: "+998907777777" },
    });
    await act(async () => fireEvent.submit(form));

    const [first, second] = checkoutIds();
    expect(first).not.toBe(second);
    expect(vi.mocked(createOrder).mock.calls[1][0].phone).toBe("+998907777777");
  });

  it("sends one order for a double submit", async () => {
    const finish = pendingOrder();
    const form = await openCheckout();

    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    fireEvent.click(screen.getByRole("button", { name: "Placing order…" }));

    expect(createOrder).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Order #77")).toBeTruthy();
  });
});

describe("order errors", () => {
  it("shows the server's stock message and reloads the cart", async () => {
    const message = 'Only 1 item(s) available for "Garden roses".';
    vi.mocked(createOrder).mockRejectedValueOnce(new ApiError(400, { detail: message }));
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));

    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(reloadCart).toHaveBeenCalledTimes(1);
    // Back on the cart view, where the refreshed lines and their stock show.
    expect(screen.getByRole("button", { name: "Checkout" })).toBeTruthy();
  });

  it("reads nested quantity errors and treats them as cart conflicts", async () => {
    vi.mocked(createOrder).mockRejectedValueOnce(
      new ApiError(400, { quantity: ['You can order at most 20 of "Garden roses".'] }),
    );
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));

    expect(screen.getByRole("alert").textContent).toBe(
      'You can order at most 20 of "Garden roses".',
    );
    expect(reloadCart).toHaveBeenCalledTimes(1);
  });

  it("keeps field errors on the form and marks the field invalid", async () => {
    vi.mocked(createOrder).mockRejectedValueOnce(
      new ApiError(400, { phone: ["Enter a valid phone number."] }),
    );
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Enter a valid phone number.");
    expect(reloadCart).not.toHaveBeenCalled();
    const phone = screen.getByRole("textbox", { name: "Contact phone" });
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(phone.getAttribute("aria-describedby")).toBe(alert.id);
    expect(screen.getByRole("button", { name: "Place cash order" })).toBeTruthy();
  });

  it("explains a connection failure instead of a status code", async () => {
    vi.mocked(createOrder).mockRejectedValueOnce(new OfflineError());
    const form = await openCheckout();

    await act(async () => fireEvent.submit(form));

    expect(screen.getByRole("alert").textContent).toBe(copy.EN.checkout.errors.orderFailed);
    expect(screen.queryByText(/Request failed/)).toBeNull();
  });

  it("keeps the drawer open until a pending order settles", async () => {
    let resolveOrder!: (order: ApiOrder) => void;
    vi.mocked(createOrder).mockReturnValueOnce(
      new Promise<ApiOrder>((resolve) => {
        resolveOrder = resolve;
      }),
    );
    const form = await openCheckout();
    await act(async () => fireEvent.submit(form));

    expect(screen.getByRole("button", { name: "Placing order…" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Close cart" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();

    await act(async () =>
      resolveOrder({
        id: 77,
        payment_method: "cash",
        payment_method_display: "Cash on delivery",
        payment_status: "unpaid",
        payment_status_display: "Unpaid",
        payment_reference: "",
        latest_payment: null,
      } as unknown as ApiOrder),
    );

    expect(screen.getByText("Order #77")).toBeTruthy();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the cart lines from leaving or editing the cart while the order is created", async () => {
    const finish = pendingOrder();
    const form = await openCheckout();
    await act(async () => fireEvent.submit(form));

    const link = screen.getByRole("link", { name: longName });
    expect(link.getAttribute("aria-disabled")).toBe("true");
    // false: the click's default action (navigation) was cancelled.
    expect(fireEvent.click(link)).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    for (const name of [
      `Increase ${longName} quantity`,
      `Decrease ${longName} quantity`,
      `Remove ${longName} from cart`,
    ]) {
      const control = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(control.disabled).toBe(true);
      fireEvent.click(control);
    }
    expect(setCartQty).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(screen.getByText("Order #77")).toBeTruthy();
  });

  it("lets a cart line link close the drawer when nothing is being submitted", () => {
    // JSDOM cannot load another document; stop the browser's own link handling.
    const stopNavigation = (event: Event) => event.preventDefault();
    window.addEventListener("click", stopNavigation);
    render(<CartDrawer onClose={onClose} />);
    fireEvent.click(screen.getByRole("link", { name: longName }));
    window.removeEventListener("click", stopNavigation);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("hosted payment", () => {
  const openPayment = {
    id: "p-1",
    order_id: 77,
    provider: "payme",
    status: "pending",
    checkout_url: "https://checkout.example.test/pay",
    provider_reference: "",
  } as ApiPaymentAttempt;

  async function placeCardOrder() {
    vi.mocked(fetchPaymentConfiguration).mockResolvedValue({
      uzs_per_price_unit: "12650",
      methods: [
        {
          id: "payme",
          payment_method: "card",
          provider: "payme",
          label: "Pay by card",
          detail: "Secure checkout with Payme",
          enabled: true,
          test_mode: false,
        },
      ],
    });
    vi.mocked(createOrder).mockResolvedValueOnce({
      ...createdOrder,
      payment_method: "card",
      payment_status: "pending",
      latest_payment: openPayment,
    } as ApiOrder);
    render(<CartDrawer onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: copy.EN.cart.checkout }));
    const submit = await screen.findByRole("button", { name: copy.EN.checkout.continueToCard });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.submit(submit.closest("form")!));
    return screen.getByRole("button", { name: "Continue to Payme" });
  }

  it("opens the hosted page once the server confirms the order can be paid", async () => {
    vi.mocked(initializePayment).mockResolvedValue(openPayment);
    const button = await placeCardOrder();

    await act(async () => fireEvent.click(button));

    expect(initializePayment).toHaveBeenCalledWith(77, "payme", expect.any(String));
    expect(leaveFor).toHaveBeenCalledWith("https://checkout.example.test/pay");
  });

  it("stays and explains why a payment is refused", async () => {
    const reason = "The delivery window for this order has ended.";
    vi.mocked(initializePayment).mockRejectedValue(new ApiError(400, { order: reason }));
    const button = await placeCardOrder();

    await act(async () => fireEvent.click(button));

    expect(screen.getByRole("alert").textContent).toBe(reason);
    expect(leaveFor).not.toHaveBeenCalled();
  });
});

describe("account switch", () => {
  const otherAccount = {
    id: 2,
    username: "Other buyer",
    address: "Other street 9",
    phone: "+998900000002",
  };

  it("drops the previous account's delivery details and gift note", async () => {
    const view = render(<CartDrawer onClose={onClose} />);
    await startCheckout();
    expect(
      (screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement).value,
    ).toBe("QA street 1");
    fireEvent.click(screen.getByRole("checkbox", { name: copy.EN.checkout.sendAsGift }));
    fireEvent.change(screen.getByRole("textbox", { name: copy.EN.checkout.giftNote }), {
      target: { value: "Happy birthday, Mum" },
    });

    mockStore({ user: otherAccount });
    view.rerender(<CartDrawer onClose={onClose} />);

    // A fresh drawer for the new account: back on the cart, nothing carried over.
    expect(screen.queryByRole("textbox", { name: "Delivery address" })).toBeNull();
    await startCheckout();
    expect(
      (screen.getByRole("textbox", { name: "Delivery address" }) as HTMLInputElement).value,
    ).toBe("Other street 9");
    expect((screen.getByRole("textbox", { name: "Contact phone" }) as HTMLInputElement).value).toBe(
      "+998900000002",
    );
    expect(
      (screen.getByRole("checkbox", { name: copy.EN.checkout.sendAsGift }) as HTMLInputElement)
        .checked,
    ).toBe(false);
    expect(screen.queryByText("Happy birthday, Mum")).toBeNull();
  });

  it("does not show the previous account's order confirmation", async () => {
    vi.mocked(createOrder).mockResolvedValueOnce(createdOrder);
    const view = render(<CartDrawer onClose={onClose} />);
    const form = await startCheckout();
    await act(async () => fireEvent.submit(form));
    expect(screen.getByText("Order #77")).toBeTruthy();

    mockStore({ user: null });
    view.rerender(<CartDrawer onClose={onClose} />);

    expect(screen.queryByText("Order #77")).toBeNull();
    expect(screen.getByRole("link", { name: copy.EN.cart.signInToCheckout })).toBeTruthy();
  });
});

describe("cart view", () => {
  it("links an empty cart back to the catalog from any route", () => {
    mockStore({ cartCount: 0, cartLines: [] });
    render(<CartDrawer onClose={onClose} />);
    expect(screen.getByRole("link", { name: copy.EN.cart.browse }).getAttribute("href")).toBe(
      "/#catalog",
    );
  });

  it("moves focus into delivery and back to the checkout trigger", async () => {
    await openCheckout();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: copy.EN.checkout.delivery }),
    );
    fireEvent.click(screen.getByRole("button", { name: copy.EN.checkout.back }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: copy.EN.cart.checkout }),
    );
  });

  it("distinguishes checkout from cart and never promises free payment during loading", async () => {
    vi.mocked(fetchPaymentConfiguration).mockReturnValueOnce(new Promise(() => {}));
    render(<CartDrawer onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: copy.EN.cart.checkout }));
    expect(screen.getByRole("dialog", { name: "Checkout" })).toBeTruthy();
    expect(await screen.findByText(copy.EN.checkout.paymentChecking)).toBeTruthy();
    expect(screen.queryByText(copy.EN.checkout.noPaymentDue)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: copy.EN.checkout.back }));
    expect(screen.getByRole("dialog", { name: "Cart" })).toBeTruthy();
  });

  it("labels the pre-delivery amount as a subtotal and lets names wrap", () => {
    render(<CartDrawer onClose={onClose} />);

    expect(screen.getByText("Subtotal")).toBeTruthy();
    expect(screen.getByText("Delivery is calculated at checkout.")).toBeTruthy();
    expect(screen.queryByText("Total")).toBeNull();
    const name = screen.getByRole("link", { name: longName });
    expect(name.className).toContain("line-clamp-2");
    expect(name.className).not.toMatch(/\btruncate\b/);
  });

  it("shows refreshed stock on a line and offers the available quantity", () => {
    mockStore({
      cartCount: 3,
      cartLines: [{ product: { ...bouquet, stock: 1 }, qty: 3, subtotal: 30 }],
    });
    render(<CartDrawer onClose={onClose} />);

    expect(screen.getByText("Only 1 available. Lower the quantity to continue.")).toBeTruthy();
    const increase = screen.getByRole("button", { name: `Increase ${longName} quantity` });
    expect((increase as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Change to 1" }));
    expect(setCartQty).toHaveBeenCalledWith("garden-roses", 1);
  });

  it("stops the + button at the per-line limit even when more is in stock", () => {
    mockStore({
      cartCount: 10,
      cartLines: [{ product: { ...bouquet, stock: 50 }, qty: 10, subtotal: 100 }],
    });
    render(<CartDrawer onClose={onClose} />);

    const increase = screen.getByRole("button", { name: `Increase ${longName} quantity` });
    expect((increase as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(increase);
    expect(setCartQty).not.toHaveBeenCalled();
    expect(screen.queryByText(/of one item at a time/)).toBeNull();
  });

  it("asks to lower a line above the per-line limit, not to wait for stock", () => {
    mockStore({
      cartCount: 12,
      cartLines: [{ product: { ...bouquet, stock: 50 }, qty: 12, subtotal: 120 }],
    });
    render(<CartDrawer onClose={onClose} />);

    expect(screen.getByText("You can order up to 10 of one item at a time.")).toBeTruthy();
    expect(screen.queryByText(/available/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change to 10" }));
    expect(setCartQty).toHaveBeenCalledWith("garden-roses", 10);
  });
});

describe("promo code", () => {
  it("applies the code on Enter without placing the order", async () => {
    vi.mocked(validatePromoCode).mockResolvedValue({
      code: "SPRING",
      discount_type: "fixed_amount",
      discount_value: "2.00",
      discount_amount: "2.00",
    });
    await openCheckout();
    const promo = screen.getByRole("textbox", { name: "Promo code" });
    fireEvent.change(promo, { target: { value: "spring" } });

    expect(fireEvent.keyDown(promo, { key: "Enter", code: "Enter" })).toBe(false);

    await waitFor(() =>
      expect(validatePromoCode).toHaveBeenCalledWith({ code: "spring", subtotal: "10.00" }),
    );
    expect(await screen.findByText("Promo code SPRING applied.")).toBeTruthy();
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe("language", () => {
  it("shows a cart sync error and its Retry action in Russian", () => {
    mockStore({ language: "RU", cartError: copy.RU.cart.syncFailed, cartSyncBlocked: true });
    render(<CartDrawer onClose={onClose} />);

    expect(screen.getByRole("alert").textContent).toBe(copy.RU.cart.syncFailed);
    fireEvent.click(screen.getByRole("button", { name: copy.RU.cart.retrySync }));
    expect(reloadCart).toHaveBeenCalledTimes(1);
    const text = screen.getByRole("dialog").textContent ?? "";
    for (const english of [copy.EN.cart.syncFailed, copy.EN.cart.retrySync]) {
      expect(text).not.toContain(english);
    }
  });

  it("shows the empty cart's sync error in Uzbek", () => {
    mockStore({
      language: "UZ",
      cartCount: 0,
      cartLines: [],
      cartError: copy.UZ.cart.syncPending,
      cartSyncBlocked: true,
    });
    render(<CartDrawer onClose={onClose} />);

    expect(screen.getByRole("alert").textContent).toBe(copy.UZ.cart.syncPending);
    expect(screen.getByRole("button", { name: copy.UZ.cart.retrySync })).toBeTruthy();
  });

  it("renders the whole checkout in Russian without English copy", async () => {
    mockStore({ language: "RU" });
    const form = await openCheckout("RU");
    const ru = copy.RU.checkout;

    expect(screen.getByRole("textbox", { name: ru.address })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: ru.time })).toBeTruthy();
    expect(screen.getByRole("heading", { name: ru.summary })).toBeTruthy();
    expect(screen.getByText("1 товар")).toBeTruthy();

    const dialog = screen.getByRole("dialog");
    const rendered = [
      dialog.textContent ?? "",
      ...Array.from(dialog.querySelectorAll("[aria-label], [placeholder]")).flatMap((node) => [
        node.getAttribute("aria-label") ?? "",
        node.getAttribute("placeholder") ?? "",
      ]),
    ].join("\n");
    const english = [...textLeaves(copy.EN.cart), ...textLeaves(copy.EN.checkout)]
      .flatMap((text) => text.split(/\{\w+\}/))
      .map((fragment) => fragment.trim())
      .filter((fragment) => fragment.length >= 4);
    for (const fragment of english) expect(rendered).not.toContain(fragment);

    fireEvent.change(screen.getByRole("textbox", { name: ru.address }), {
      target: { value: " " },
    });
    await act(async () => fireEvent.submit(form));
    expect(screen.getByRole("alert").textContent).toBe(ru.errors.addressRequired);
    expect(createOrder).not.toHaveBeenCalled();
  });
});
