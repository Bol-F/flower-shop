// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  ApiError,
  createOrder,
  fetchCities,
  fetchDeliveryZones,
  fetchPaymentConfiguration,
} from "@/lib/api";
import { products } from "@/lib/data";
import { useStore } from "@/lib/store";
import Header from "./Header";

const reloadCart = vi.fn<() => Promise<void>>();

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
}));
vi.mock("./DeliveryMapPicker", () => ({ default: () => null }));

// JSDOM lacks the native dialog methods. Chrome covers actual modal behavior.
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

beforeAll(async () => {
  // These tests focus on checkout behavior. The browser smoke test covers the cold lazy load.
  await import("./checkout/CartDrawer");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.mocked(useStore).mockReturnValue({
    user: { id: 1, username: "QA buyer", address: "Isolated QA address", phone: "QA-only-phone" },
    name: "QA buyer",
    cartCount: 1,
    hydrated: true,
    language: "EN",
    currency: "USD",
    city: "Tashkent",
    cartLines: [{ product: products[0], qty: 1, subtotal: 10 }],
    cartLoading: false,
    cartSyncBlocked: false,
    cartError: "",
    syncPaymentRate: vi.fn(),
    showToast: vi.fn(),
    clearCart: vi.fn(),
    reloadCart: reloadCart.mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof useStore>);
  vi.mocked(fetchCities).mockResolvedValue([
    {
      id: 1,
      name: "Tashkent",
      slug: "tashkent-delivery",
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
        label: "Cash",
        detail: "",
        enabled: true,
        test_mode: false,
      },
    ],
  });
  vi.mocked(createOrder).mockRejectedValue(new Error("QA stops after checking the request"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function openCheckout() {
  render(<Header />);
  fireEvent.click(screen.getByRole("button", { name: "Cart (1 items)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Checkout" }));
  const submit = await screen.findByRole("button", { name: "Place cash order" });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  return submit.closest("form")!;
}

it("requires another window if the chosen delivery window ends before submission", async () => {
  vi.setSystemTime(new Date("2026-11-16T11:59:59+05:00"));
  const form = await openCheckout();
  const time = screen.getByRole("combobox", { name: "Delivery time" });
  fireEvent.change(time, { target: { value: "09:00-12:00" } });

  vi.setSystemTime(new Date("2026-11-16T12:00:00+05:00"));
  fireEvent.submit(form);
  expect(createOrder).not.toHaveBeenCalled();
  expect(screen.getAllByText("Choose a delivery date and time slot.").length).toBeGreaterThan(0);
  expect((time as HTMLSelectElement).value).toBe("");

  fireEvent.change(time, { target: { value: "12:00-15:00" } });
  await act(async () => fireEvent.submit(form));
  expect(createOrder).toHaveBeenCalledWith(
    expect.objectContaining({ delivery_date: "2026-11-16", delivery_time_slot: "12:00-15:00" }),
  );
});

it("opens checkout on tomorrow after the last Tashkent window has ended", async () => {
  vi.setSystemTime(new Date("2026-11-16T21:00:00+05:00"));
  await openCheckout();
  expect((screen.getByRole("combobox", { name: "Delivery day" }) as HTMLSelectElement).value).toBe(
    "tomorrow",
  );
  expect((screen.getByRole("option", { name: "Today" }) as HTMLOptionElement).disabled).toBe(true);
  expect((screen.getByRole("combobox", { name: "Delivery time" }) as HTMLSelectElement).value).toBe(
    "12:00-15:00",
  );
});

it("shows and submits standard city delivery when the city has no zones", async () => {
  vi.setSystemTime(new Date("2026-11-16T10:00:00+05:00"));
  const form = await openCheckout();

  expect(screen.getByRole("option", { name: "Standard delivery" })).toBeTruthy();
  expect(screen.getByText("8.5")).toBeTruthy();
  expect(screen.getAllByText("18.5")).toHaveLength(2);
  expect(fetchDeliveryZones).toHaveBeenCalledWith("tashkent-delivery");

  await act(async () => fireEvent.submit(form));
  expect(createOrder).toHaveBeenCalledWith(
    expect.objectContaining({
      city_slug: "tashkent-delivery",
      delivery_zone_id: null,
      checkout_quote: { items: { [products[0].id]: 1 }, total: "18.50" },
    }),
  );
});

it("refreshes a changed cart and asks the customer to review before submitting again", async () => {
  const message = "Your cart or price changed. Review the updated cart before ordering.";
  vi.mocked(createOrder).mockRejectedValueOnce(new ApiError(409, { checkout_quote: message }));
  const form = await openCheckout();
  await act(async () => fireEvent.submit(form));
  expect(reloadCart).toHaveBeenCalledTimes(1);
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Checkout" })).toBeTruthy();
  expect(createOrder).toHaveBeenCalledTimes(1);
});

it("blocks checkout when delivery pricing cannot be loaded", async () => {
  vi.mocked(fetchDeliveryZones).mockRejectedValue(new Error("Unavailable"));
  render(<Header />);
  fireEvent.click(screen.getByRole("button", { name: "Cart (1 items)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Checkout" }));

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load delivery pricing",
  );
  const submit = screen.getByRole("button", { name: "Place cash order" });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(submit.closest("form")!);
  expect(createOrder).not.toHaveBeenCalled();
});

it("avoids simultaneous submissions and retries the same checkout ID", async () => {
  const form = await openCheckout();
  await act(async () => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(createOrder).toHaveBeenCalledTimes(1);
  const first = vi.mocked(createOrder).mock.calls[0][0];
  expect(first.checkout_id).toMatch(/^[0-9a-f-]{36}$/);

  await act(async () => fireEvent.submit(form));
  expect(createOrder).toHaveBeenCalledTimes(2);
  expect(vi.mocked(createOrder).mock.calls[1][0].checkout_id).toBe(first.checkout_id);
});

it("focuses the cart when opened and restores focus after Escape", async () => {
  render(<Header />);
  const opener = screen.getByRole("button", { name: "Cart (1 items)" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close cart" }));
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});
