// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  type ApiAdminDashboard,
  type ApiCity,
  type ApiCourier,
  type ApiDeliveryZone,
  type ApiOrder,
  type ApiOrderStatus,
  type Paged,
  type StaffOrderQuery,
} from "@/lib/api";
import { STAFF_SUPPORT_POLL_MS } from "./StaffSupportQueue";
import StaffWorkspace from "./StaffWorkspace";
import { staffOrder } from "./staffOrderFixture";
import { STAFF_ORDERS_POLL_MS, STAFF_ORDERS_STALLED_MS } from "./useStaffOrders";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchStaffOrders: vi.fn(),
  fetchAdminDashboard: vi.fn(),
  fetchCouriers: vi.fn(),
  fetchAdminMessagesPage: vi.fn(),
  fetchAdminUnreadCount: vi.fn(),
  fetchCities: vi.fn(),
  fetchDeliveryZones: vi.fn(),
  updateOrderStatus: vi.fn(),
  assignCourier: vi.fn(),
  cancelOrder: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/store", () => ({
  useStore: () => mocks.store,
  usePriceFormatter: () => (amount: number, currency: string) => `${currency} ${amount}`,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchStaffOrders: mocks.fetchStaffOrders,
  fetchAdminDashboard: mocks.fetchAdminDashboard,
  fetchCouriers: mocks.fetchCouriers,
  fetchAdminMessagesPage: mocks.fetchAdminMessagesPage,
  fetchAdminUnreadCount: mocks.fetchAdminUnreadCount,
  fetchCities: mocks.fetchCities,
  fetchDeliveryZones: mocks.fetchDeliveryZones,
  updateOrderStatus: mocks.updateOrderStatus,
  assignCourier: mocks.assignCourier,
  cancelOrder: mocks.cancelOrder,
}));

const order = staffOrder;

/** `length` orders, newest first like the API, starting at id `first`. */
function run(first: number, length: number, overrides: Partial<ApiOrder> = {}) {
  return Array.from({ length }, (_, index) => order(first - index, overrides));
}

/** One page of the order list, as fetchStaffOrders returns it. */
function paged(results: ApiOrder[], count = results.length): Paged<ApiOrder> {
  return { results, next: null, count };
}

/**
 * Stands in for the order list endpoint: it filters by status and pages like
 * the server, and saving an order changes what the next request returns.
 */
function orderServer(initial: ApiOrder[]) {
  let stored = initial;
  mocks.fetchStaffOrders.mockImplementation(async (query: StaffOrderQuery = {}) => {
    const matching = stored.filter((item) => !query.status || item.status === query.status);
    const size = query.page_size ?? 12;
    const start = ((query.page ?? 1) - 1) * size;
    return paged(matching.slice(start, start + size), matching.length);
  });
  return {
    save(updated: ApiOrder) {
      stored = stored.map((item) => (item.id === updated.id ? updated : item));
      return updated;
    },
  };
}

const statusDisplay: Partial<Record<ApiOrderStatus, string>> = {
  confirmed: "Confirmed",
  delivered: "Delivered",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const dashboard: ApiAdminDashboard = {
  today_orders: 7,
  pending_orders: 3,
  confirmed_orders: 1,
  preparing_orders: 2,
  delivered_orders: 1,
  total_revenue_today: "120.00",
  total_revenue_month: "900.00",
  low_stock_products: [],
  out_of_stock_products: [],
  unavailable_products: [],
  best_selling_products: [],
  revenue_by_day: [],
  orders_by_status: [],
  payment_status_summary: [],
  city_order_summary: [],
  top_customers: [],
  delivery_queue: [],
};

const courier: ApiCourier = {
  id: 9,
  user: 90,
  user_email: "courier@example.test",
  user_username: "Dilshod",
  phone: "",
  city: null,
  is_active: true,
  current_status: "available",
  created_at: "2026-12-01T10:00:00Z",
};

const samarkand: ApiCity = {
  id: 2,
  name: "Samarkand",
  slug: "samarkand",
  country: "Uzbekistan",
  currency: "UZS",
  is_active: true,
  default_delivery_fee: "0.00",
  free_delivery_threshold: "0.00",
};

const registan: ApiDeliveryZone = {
  id: 4,
  name: "Registan",
  city: "Samarkand",
  city_slug: "samarkand",
  fee: "2.00",
  is_active: true,
  requires_manual_confirmation: false,
  description: "",
};

const forbidden = () =>
  new ApiError(403, { detail: "You do not have permission to perform this action." });

function orderHeadings() {
  return screen.queryAllByRole("heading", { level: 3, name: /^Order #\d+$/ });
}

function orderArticle(id: number) {
  return screen.getByRole("heading", { level: 3, name: `Order #${id}` }).closest("article")!;
}

/** The fulfilment steps an order row offers right now. */
function statusSteps(id: number) {
  const group = within(orderArticle(id)).getByRole("group", { name: `Status for order #${id}` });
  return within(group)
    .queryAllByRole("button")
    .filter((button) => !(button as HTMLButtonElement).disabled)
    .filter((button) => button.textContent !== "Cancel order")
    .map((button) => button.textContent);
}

/**
 * The order filters fieldset, found through its legend: a role query over a
 * page of 25 order rows takes long enough to time tests out on a busy machine.
 */
function filterGroup() {
  const group = screen.getByText("Filter orders", { selector: "legend" }).closest("fieldset");
  if (!group) throw new Error("The order filters are not on the page.");
  return group;
}

/** A control in the order filters (order rows have their own fields with similar names). */
function filter(label: string) {
  return within(filterGroup()).getByLabelText(label);
}

function pager() {
  const pages = document.querySelector<HTMLElement>('nav[aria-label="Order pages"]');
  if (!pages) throw new Error("The order pages navigation is not on the page.");
  return pages;
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Lets fake timers and the promises they settle run. */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  // Reset, not clear: a queued once-value must not leak into the next test.
  vi.resetAllMocks();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  mocks.fetchStaffOrders.mockResolvedValue(paged([]));
  mocks.fetchAdminDashboard.mockResolvedValue(dashboard);
  mocks.fetchCouriers.mockResolvedValue([courier]);
  mocks.fetchCities.mockResolvedValue([]);
  mocks.fetchDeliveryZones.mockResolvedValue([]);
  mocks.fetchAdminMessagesPage.mockResolvedValue({ results: [], next: null, count: 0 });
  mocks.fetchAdminUnreadCount.mockResolvedValue(0);
  mocks.store = {
    hydrated: true,
    user: {
      id: 3,
      username: "Staffer",
      email: "staff@example.test",
      is_staff: true,
      loyalty_points: 0,
      city: "Tashkent",
      currency: "USD",
      language: "EN",
      phone: "",
      address: "",
      bio: "",
      date_joined: "2026-10-19",
      has_password: true,
    },
    name: "Staffer",
    city: "Tashkent",
    currency: "USD",
    language: "EN",
    setUser: vi.fn(),
    setName: vi.fn(),
    setCity: vi.fn(),
    setCurrency: vi.fn(),
    setLanguage: vi.fn(),
    signOut: vi.fn(),
    showToast: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("staff order list", () => {
  it("asks the server for one page and shows the server's count", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    render(<StaffWorkspace />);

    const summary = await screen.findByText("Showing 1–25 of 60 orders.");
    expect(summary).toHaveAttribute("aria-live", "polite");
    expect(mocks.fetchStaffOrders).toHaveBeenCalledWith({ page: 1, page_size: 25 });
    expect(orderHeadings()).toHaveLength(25);
    expect(within(pager()).getByText("Page 1 of 3")).toBeInTheDocument();
    const previous = within(pager()).getByRole("button", { name: "Previous page" });
    expect(previous).toHaveAttribute("aria-disabled", "true");
    // Unavailable, but still focusable.
    expect(previous).toBeEnabled();
  });

  it("turns pages on the server and moves focus to the new page", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged(run(60, 25), 60));
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 60 orders.");

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged(run(35, 25), 60));
    const next = within(pager()).getByRole("button", { name: "Next page" });
    next.focus();
    fireEvent.click(next);

    expect(await screen.findByText("Showing 26–50 of 60 orders.")).toBeInTheDocument();
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 2, page_size: 25 });
    expect(within(pager()).getByText("Page 2 of 3")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 3, name: "Order #35" })).toHaveFocus(),
    );

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged(run(10, 10), 60));
    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Showing 51–60 of 60 orders.")).toBeInTheDocument();
    const last = within(pager()).getByRole("button", { name: "Next page" });
    expect(last).toHaveAttribute("aria-disabled", "true");

    const calls = mocks.fetchStaffOrders.mock.calls.length;
    fireEvent.click(last);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(calls);
  });

  it("sends every filter to the server and starts again from the first page", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    mocks.fetchCities.mockResolvedValue([samarkand]);
    mocks.fetchDeliveryZones.mockResolvedValue([registan]);
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 60 orders.");

    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 2, page_size: 25 }),
    );

    fireEvent.change(filter("Status"), { target: { value: "preparing" } });
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
        status: "preparing",
        page: 1,
        page_size: 25,
      }),
    );

    await waitFor(() =>
      expect(
        within(filter("Delivery zone")).getByRole("option", {
          name: "Registan (Samarkand)",
        }),
      ).toBeInTheDocument(),
    );
    fireEvent.change(filter("Payment method"), { target: { value: "card" } });
    fireEvent.change(filter("Payment status"), { target: { value: "refunded" } });
    fireEvent.change(filter("Delivery zone"), { target: { value: "4" } });
    fireEvent.change(filter("City"), { target: { value: "samarkand" } });
    fireEvent.change(filter("Courier"), { target: { value: "none" } });
    fireEvent.change(filter("Delivery date"), {
      target: { value: "2026-12-24" },
    });
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
        status: "preparing",
        payment_method: "card",
        payment_status: "refunded",
        delivery_zone: 4,
        city: "samarkand",
        assigned_courier: "none",
        delivery_date: "2026-12-24",
        page: 1,
        page_size: 25,
      }),
    );
    expect(await screen.findByText("Showing 1–25 of 60 matching orders.")).toBeInTheDocument();

    fireEvent.click(within(filterGroup()).getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 }),
    );
  });

  it("filters to the orders that need a decision on the server, from the first page", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 60 orders.");

    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 2, page_size: 25 }),
    );

    const needsDecision = within(filterGroup()).getByRole("checkbox", {
      name: "Needs a decision only",
    });
    const clear = within(filterGroup()).getByRole("button", { name: "Clear filters" });
    expect(needsDecision).not.toBeChecked();
    expect(clear).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(needsDecision);
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
        needs_decision: true,
        page: 1,
        page_size: 25,
      }),
    );
    expect(needsDecision).toBeChecked();
    expect(clear).not.toHaveAttribute("aria-disabled");
    expect(await screen.findByText("Showing 1–25 of 60 matching orders.")).toBeInTheDocument();

    fireEvent.click(clear);
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 }),
    );
    expect(needsDecision).not.toBeChecked();
    expect(clear).toHaveAttribute("aria-disabled", "true");
  });

  it("offers every city and zone in the filters, not only those on the page", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([
        order(1, { delivery_zone: { ...registan, id: 7, name: "Chilonzor", city: "Tashkent" } }),
      ]),
    );
    mocks.fetchCities.mockResolvedValue([samarkand]);
    mocks.fetchDeliveryZones.mockResolvedValue([registan]);
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    const cities = within(filter("City"));
    await waitFor(() =>
      expect(cities.getByRole("option", { name: "Samarkand" })).toBeInTheDocument(),
    );
    expect(cities.getByRole("option", { name: "Tashkent" })).toBeInTheDocument();
    const zones = within(filter("Delivery zone"));
    expect(zones.getByRole("option", { name: "Registan (Samarkand)" })).toBeInTheDocument();
    expect(zones.getByRole("option", { name: "Chilonzor (Tashkent)" })).toBeInTheDocument();
    expect(within(filter("Courier")).getByRole("option", { name: "Dilshod" })).toBeInTheDocument();
  });

  it("changes the page size and keeps the first order on screen in view", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(120, 25), 120));
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 120 orders.");

    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await screen.findByText("Showing 26–50 of 120 orders.");
    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await screen.findByText("Showing 51–75 of 120 orders.");

    mocks.fetchStaffOrders.mockResolvedValue(paged(run(70, 50), 120));
    fireEvent.change(within(pager()).getByLabelText("Orders per page"), {
      target: { value: "50" },
    });
    // Order 51 opened page 3 of 25; it is on page 2 of 50.
    expect(await screen.findByText("Showing 51–100 of 120 orders.")).toBeInTheDocument();
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 2, page_size: 50 });
    expect(within(pager()).getByText("Page 2 of 3")).toBeInTheDocument();
  });

  it("shows only the newest filter's answer when an older one arrives late", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1), order(2)]));
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    const pending = deferred<Paged<ApiOrder>>();
    const delivered = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(delivered.promise);
    fireEvent.change(filter("Status"), { target: { value: "pending" } });
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2));
    fireEvent.change(filter("Status"), { target: { value: "delivered" } });
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(3));
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
      status: "delivered",
      page: 1,
      page_size: 25,
    });

    // The earlier filter answers first: it is not shown under the newer filter.
    await act(async () => {
      pending.resolve(paged([order(5)], 1));
    });
    expect(screen.queryByRole("heading", { name: "Order #5" })).not.toBeInTheDocument();
    expect(orderHeadings()).toHaveLength(0);
    expect(screen.getByText("Loading delivery orders")).toBeInTheDocument();

    await act(async () => {
      delivered.resolve(
        paged([order(9, { status: "delivered", status_display: "Delivered" })], 31),
      );
    });
    expect(screen.getByRole("heading", { name: "Order #9" })).toBeInTheDocument();
    expect(screen.getByText("Showing 1–1 of 31 matching orders.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Order #5" })).not.toBeInTheDocument();
  });

  it("replaces an in-flight order request when the interface language changes", async () => {
    vi.useFakeTimers();
    const english = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders
      .mockReturnValueOnce(english.promise)
      .mockResolvedValueOnce(paged([order(1, { delivery_time_slot_display: "Утро" })]));
    const { rerender } = render(<StaffWorkspace />);
    await flush();
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(1);

    mocks.store = { ...mocks.store, language: "RU" };
    rerender(<StaffWorkspace />);
    await flush();
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Утро")).toBeVisible();

    await act(async () => {
      english.resolve(paged([order(1, { delivery_time_slot_display: "Morning" })]));
    });
    expect(screen.getByText("Утро")).toBeVisible();
    expect(screen.queryByText("Morning")).not.toBeInTheDocument();
  });

  it("ignores a slow answer for a page staff have already left", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged(run(60, 25), 60));
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 60 orders.");

    const second = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(paged(run(60, 25), 60));
    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2));
    fireEvent.click(within(pager()).getByRole("button", { name: "Previous page" }));
    expect(await screen.findByText("Showing 1–25 of 60 orders.")).toBeInTheDocument();

    await act(async () => {
      second.resolve(paged(run(35, 25), 60));
    });
    expect(screen.getByText("Showing 1–25 of 60 orders.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Order #35" })).not.toBeInTheDocument();
    expect(within(pager()).getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("steps back a page when the page on screen no longer exists", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    render(<StaffWorkspace />);
    await screen.findByText("Showing 1–25 of 60 orders.");
    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await screen.findByText("Showing 26–50 of 60 orders.");

    // Orders left these filters, so page 2 is gone by the next refresh.
    mocks.fetchStaffOrders
      .mockRejectedValueOnce(new ApiError(404, { detail: "Invalid page." }))
      .mockResolvedValue(paged(run(20, 20), 20));
    act(() => setVisibility("visible"));

    expect(await screen.findByText("Showing 20 orders.")).toBeInTheDocument();
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a clear-filters button that has nothing to clear focusable and inert", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged([order(1)]));
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    const clear = screen.getByRole("button", { name: "Clear filters" });
    expect(clear).toHaveAttribute("aria-disabled", "true");
    expect(clear).toBeEnabled();
    fireEvent.click(clear);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(1);

    fireEvent.change(filter("Status"), { target: { value: "pending" } });
    expect(clear).not.toHaveAttribute("aria-disabled");
  });

  it("says when no orders match the filters", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([], 0));
    fireEvent.change(filter("Status"), { target: { value: "cancelled" } });
    expect(await screen.findByText("No orders match these filters")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Order pages" })).not.toBeInTheDocument();

    // The empty panel's own button leaves the page as the list reloads: focus stays in the panel.
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    const clearButtons = screen.getAllByRole("button", { name: "Clear filters" });
    const emptyPanelClear = clearButtons[clearButtons.length - 1];
    emptyPanelClear.focus();
    fireEvent.click(emptyPanelClear);
    await screen.findByRole("heading", { name: "Order #1" });
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 });
    expect(screen.getByRole("heading", { level: 2, name: "Delivery orders" })).toHaveFocus();
  });
});

describe("staff order polling", () => {
  it("refreshes only the page on screen and pauses while the tab is hidden", async () => {
    vi.useFakeTimers();
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    render(<StaffWorkspace />);
    await flush();
    expect(screen.getByText("Showing 1–25 of 60 orders.")).toBeInTheDocument();

    fireEvent.click(within(pager()).getByRole("button", { name: "Next page" }));
    await flush();
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 2, page_size: 25 });

    mocks.fetchStaffOrders.mockClear();
    mocks.fetchAdminDashboard.mockClear();
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(1);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledWith({ page: 2, page_size: 25 });
    expect(mocks.fetchAdminDashboard).toHaveBeenCalledTimes(1);

    act(() => setVisibility("hidden"));
    mocks.fetchStaffOrders.mockClear();
    mocks.fetchAdminDashboard.mockClear();
    await flush(STAFF_ORDERS_POLL_MS * 4);
    expect(mocks.fetchStaffOrders).not.toHaveBeenCalled();
    expect(mocks.fetchAdminDashboard).not.toHaveBeenCalled();

    // Back in view: the page on screen is refreshed at once, then polling resumes.
    act(() => setVisibility("visible"));
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(1);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledWith({ page: 2, page_size: 25 });
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);
  });

  it("does not start a second request for a page that is still loading", async () => {
    vi.useFakeTimers();
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    await flush();

    const slow = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(slow.promise);
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);
    // The server is slower than the poll: the request already out is not raced,
    // by the next poll or by staff glancing at another tab and coming back.
    await flush(STAFF_ORDERS_POLL_MS);
    act(() => setVisibility("hidden"));
    await flush(1000);
    act(() => setVisibility("visible"));
    expect(STAFF_ORDERS_POLL_MS + 1000).toBeLessThan(STAFF_ORDERS_STALLED_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      slow.resolve(paged([order(1, { status: "confirmed", status_display: "Confirmed" })]));
    });
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);
  });

  it("asks again when a request goes unanswered, so one stuck request cannot stop the refreshes", async () => {
    vi.useFakeTimers();
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    await flush();

    // This request never gets an answer in time (a half-open connection, say).
    const stuck = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(stuck.promise);
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);

    // Unanswered for STAFF_ORDERS_STALLED_MS: it counts as failed and the page is asked for again.
    expect(STAFF_ORDERS_POLL_MS * 2).toBe(STAFF_ORDERS_STALLED_MS);
    const retry = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(retry.promise);
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(3);
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't load orders. We'll keep trying.",
    );
    // The page loaded earlier stays on screen meanwhile.
    expect(screen.getByRole("heading", { name: "Order #1" })).toBeInTheDocument();

    await act(async () => {
      retry.resolve(
        paged([order(2), order(1, { status: "confirmed", status_display: "Confirmed" })]),
      );
    });
    expect(screen.getByRole("heading", { name: "Order #2" })).toBeInTheDocument();
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // The stuck request answers at last: its copy is older than the one on screen.
    await act(async () => {
      stuck.resolve(paged([order(1)]));
    });
    expect(screen.getByRole("heading", { name: "Order #2" })).toBeInTheDocument();
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);

    // And polling carries on as usual.
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(4);
  });

  it("asks again at once on return to a tab left with a request open for too long", async () => {
    vi.useFakeTimers();
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    await flush();

    const stuck = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(stuck.promise);
    await flush(STAFF_ORDERS_POLL_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);

    // The laptop sleeps with the request open: no polls, but the clock moves on.
    act(() => setVisibility("hidden"));
    await flush(STAFF_ORDERS_STALLED_MS);
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(2), order(1)]));
    act(() => setVisibility("visible"));
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(3);
    await flush();
    expect(screen.getByRole("heading", { name: "Order #2" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("partial staff permissions", () => {
  it("still shows orders when the courier list is forbidden", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([order(1, { assigned_courier_id: 4, assigned_courier_name: "Aziz" })]),
    );
    mocks.fetchCouriers.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(
      await screen.findByText(
        "Your staff account can't view couriers, so couriers can't be assigned here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Courier for order #1")).not.toBeInTheDocument();
    expect(within(orderArticle(1)).getByText("Courier: Aziz")).toBeInTheDocument();
    // The courier filter still works from the couriers named on the orders.
    expect(within(filter("Courier")).getByRole("option", { name: "Aziz" })).toBeInTheDocument();
    expect(screen.queryByText("No orders yet")).not.toBeInTheDocument();
  });

  it("still shows orders when the dashboard is forbidden, without guessing its figures", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged([order(1), order(2)]));
    mocks.fetchAdminDashboard.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(
      await screen.findByText("Your staff account doesn't include the sales dashboard."),
    ).toBeInTheDocument();
    const today = screen.getByText("Orders today").closest("div")!;
    expect(within(today).getByText("—")).toBeInTheDocument();
    expect(within(today).queryByText("2")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Delivery queue" })).not.toBeInTheDocument();
  });

  it("explains when orders themselves cannot be loaded", async () => {
    mocks.fetchStaffOrders.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your staff account can't view orders.",
    );
    expect(screen.queryByText("No orders yet")).not.toBeInTheDocument();
  });
});

describe("order changes", () => {
  it("does not let a poll that started before a status change undo it", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    const confirmed = await screen.findByRole("button", { name: "Confirmed" });

    const poll = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(poll.promise);
    act(() => setVisibility("visible"));
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2);

    mocks.updateOrderStatus.mockResolvedValue(
      order(1, { status: "confirmed", status_display: "Confirmed" }),
    );
    fireEvent.click(confirmed);
    await waitFor(() =>
      expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]),
    );
    expect(screen.getByRole("button", { name: "Confirmed" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(mocks.updateOrderStatus).toHaveBeenCalledWith(1, "confirmed");
    // The step just taken disappears; focus stays on the order instead of falling to <body>.
    expect(screen.getByRole("heading", { name: "Order #1" })).toHaveFocus();

    // The stale poll is dropped, and the page is fetched again now that the change is done.
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([order(1, { status: "confirmed", status_display: "Confirmed" })]),
    );
    await act(async () => {
      poll.resolve(paged([order(1)]));
    });
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);
    expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(3));
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({ page: 1, page_size: 25 });
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);
  });

  it("fetches a new filter's page again when an order changed while it loaded", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    const confirmed = await screen.findByRole("button", { name: "Confirmed" });

    const change = deferred<ApiOrder>();
    mocks.updateOrderStatus.mockReturnValue(change.promise);
    fireEvent.click(confirmed);
    await waitFor(() => expect(mocks.updateOrderStatus).toHaveBeenCalledWith(1, "confirmed"));

    // Staff switch filters while the change is in flight; the change lands before the new page.
    const filtered = deferred<Paged<ApiOrder>>();
    mocks.fetchStaffOrders.mockReturnValueOnce(filtered.promise);
    fireEvent.change(filter("Payment method"), { target: { value: "cash" } });
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(2));
    await act(async () => {
      change.resolve(order(1, { status: "confirmed", status_display: "Confirmed" }));
    });

    // The new page may have been read before the change: it is shown, then fetched again.
    mocks.fetchStaffOrders.mockResolvedValueOnce(
      paged([order(1, { status: "confirmed", status_display: "Confirmed" })]),
    );
    await act(async () => {
      filtered.resolve(paged([order(1)]));
    });
    await waitFor(() => expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(3));
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
      payment_method: "cash",
      page: 1,
      page_size: 25,
    });
    await waitFor(() =>
      expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]),
    );
  });

  it("applies polls that start after the change", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    mocks.fetchStaffOrders.mockResolvedValueOnce(
      paged([order(1, { status: "preparing", status_display: "Preparing" })]),
    );
    await act(async () => {
      setVisibility("visible");
    });
    await waitFor(() => expect(statusSteps(1)).toEqual(["Courier picked up", "Delivered"]));
  });

  it("shows a failed status change on that order", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged([order(1), order(2)]));
    mocks.updateOrderStatus.mockRejectedValue(
      new ApiError(400, { status: ["Pending orders must be confirmed first."] }),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    fireEvent.click(within(orderArticle(1)).getByRole("button", { name: "Delivered" }));
    fireEvent.click(within(orderArticle(1)).getByRole("button", { name: "Mark as delivered" }));
    const alert = await within(orderArticle(1)).findByRole("alert");
    expect(alert).toHaveTextContent("Pending orders must be confirmed first.");
    expect(within(orderArticle(2)).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("fetches the page again after a change, so an order that left the filters goes", async () => {
    const server = orderServer([order(3), order(2), order(1)]);
    mocks.updateOrderStatus.mockImplementation(async (id: number, status: ApiOrderStatus) =>
      server.save(order(id, { status, status_display: statusDisplay[status] })),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #3" });
    fireEvent.change(filter("Status"), { target: { value: "pending" } });
    expect(await screen.findByText("Showing 3 matching orders.")).toBeInTheDocument();
    const calls = mocks.fetchStaffOrders.mock.calls.length;

    const confirm = within(orderArticle(2)).getByRole("button", { name: "Confirmed" });
    confirm.focus();
    fireEvent.click(confirm);

    // Order #2 is no longer pending: the server's page and count apply at once, not at the next poll.
    expect(await screen.findByText("Showing 2 matching orders.")).toBeInTheDocument();
    expect(mocks.fetchStaffOrders).toHaveBeenCalledTimes(calls + 1);
    expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
      status: "pending",
      page: 1,
      page_size: 25,
    });
    expect(screen.queryByRole("heading", { name: "Order #2" })).not.toBeInTheDocument();
    expect(mocks.store.showToast).toHaveBeenCalledWith("Order #2 marked confirmed", {
      tone: "success",
    });
    // Focus moves to the order now in its place instead of falling back to the page.
    expect(screen.getByRole("heading", { name: "Order #1" })).toHaveFocus();

    // The last order on the page goes: focus moves to the order above it.
    fireEvent.click(within(orderArticle(1)).getByRole("button", { name: "Confirmed" }));
    expect(await screen.findByText("Showing 1 matching order.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Order #3" })).toHaveFocus();

    // No order is left on the page: focus moves to the panel title.
    fireEvent.click(within(orderArticle(3)).getByRole("button", { name: "Confirmed" }));
    expect(await screen.findByText("No orders match these filters")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Delivery orders" })).toHaveFocus();
  });

  it("assigns a courier from the order row", async () => {
    const server = orderServer([order(1)]);
    mocks.assignCourier.mockImplementation(async (id: number, courierId: number | null) =>
      server.save(order(id, { assigned_courier_id: courierId, assigned_courier_name: "Dilshod" })),
    );
    render(<StaffWorkspace />);

    const select = await screen.findByLabelText("Courier for order #1");
    fireEvent.change(select, { target: { value: "9" } });
    await waitFor(() => expect(mocks.assignCourier).toHaveBeenCalledWith(1, 9));
    await waitFor(() => expect(select).toHaveValue("9"));
    expect(mocks.store.showToast).toHaveBeenCalledWith("Courier assigned to order #1", {
      tone: "success",
    });
  });
});

describe("order lifecycle (mirrors the backend's forward-only transitions)", () => {
  it("offers no status change for delivered or cancelled orders", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([
        order(1, { status: "delivered", status_display: "Delivered", payment_status: "paid" }),
        order(2, { status: "cancelled", status_display: "Cancelled" }),
      ]),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    expect(statusSteps(1)).toEqual([]);
    expect(within(orderArticle(1)).getByText("Delivered orders are final.")).toBeInTheDocument();
    expect(statusSteps(2)).toEqual([]);
    expect(
      within(orderArticle(2)).queryByRole("button", { name: "Cancel order" }),
    ).not.toBeInTheDocument();
  });

  it("offers only forward steps", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([
        order(1, { status: "courier_picked_up", status_display: "Courier picked up" }),
        order(2, { status: "shipped", status_display: "Shipped" }),
        order(3, { status: "processing", status_display: "Processing" }),
      ]),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    expect(statusSteps(1)).toEqual(["Delivered"]);
    // Legacy stages map onto the current ones.
    expect(statusSteps(2)).toEqual(["Delivered"]);
    expect(statusSteps(3)).toEqual(["Courier picked up", "Delivered"]);
  });

  it("holds card orders at confirmation until the payment is confirmed", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([
        order(1, { payment_method: "card", payment_status: "pending", payment_provider: "payme" }),
        order(2, {
          status: "confirmed",
          status_display: "Confirmed",
          payment_method: "card",
          payment_status: "unpaid",
        }),
        order(3, { payment_method: "card", payment_status: "paid" }),
      ]),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    expect(statusSteps(1)).toEqual(["Confirmed"]);
    expect(statusSteps(2)).toEqual([]);
    expect(
      within(orderArticle(2)).getByText(
        "Preparing and delivery unlock once the payment is confirmed.",
      ),
    ).toBeInTheDocument();
    expect(statusSteps(3)).toEqual(["Confirmed", "Preparing", "Courier picked up", "Delivered"]);
    // Paid orders need a refund before they can be cancelled.
    expect(
      within(orderArticle(3)).queryByRole("button", { name: "Cancel order" }),
    ).not.toBeInTheDocument();
  });

  it("asks before marking an order delivered and returns focus when declined", async () => {
    const server = orderServer([
      order(1, { status: "courier_picked_up", status_display: "Courier picked up" }),
    ]);
    mocks.updateOrderStatus.mockImplementation(async (id: number, status: ApiOrderStatus) =>
      server.save(order(id, { status, status_display: statusDisplay[status] })),
    );
    render(<StaffWorkspace />);

    const deliver = await screen.findByRole("button", { name: "Delivered" });
    deliver.focus();
    fireEvent.click(deliver);
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Mark order #1 as delivered\? This can't be undone\./),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Mark as delivered" })).toHaveFocus(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Delivered" })).toHaveFocus());
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delivered" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as delivered" }));
    await waitFor(() => expect(mocks.updateOrderStatus).toHaveBeenCalledWith(1, "delivered"));
    await waitFor(() => expect(statusSteps(1)).toEqual([]));
    expect(screen.getByRole("heading", { name: "Order #1" })).toHaveFocus();
    expect(mocks.store.showToast).toHaveBeenCalledWith("Order #1 marked delivered", {
      tone: "success",
    });
  });

  it("flags a refunded order already in fulfilment and lets staff close it", async () => {
    const refunded = order(7, {
      status: "preparing",
      status_display: "Preparing",
      payment_method: "card",
      payment_status: "refunded",
      payment_status_display: "Refunded",
    });
    const server = orderServer([refunded, order(8)]);
    mocks.cancelOrder.mockImplementation(async () =>
      server.save({ ...refunded, status: "cancelled", status_display: "Cancelled" }),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #7" });

    const row = orderArticle(7);
    expect(within(row).getByText("Needs a decision.")).toBeInTheDocument();
    expect(row).toHaveTextContent("The payment was refunded, so this order can't move forward.");
    expect(statusSteps(7)).toEqual([]);
    expect(
      screen.getByText(
        /^1 order on this page was refunded, or its payment failed after it was started, and needs a decision\./,
      ),
    ).toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button", { name: "Cancel order" }));
    const reason = within(row).getByLabelText("Reason");
    await waitFor(() => expect(reason).toHaveFocus());

    // A reason and a stock decision are both required for a started order.
    fireEvent.click(within(row).getByRole("button", { name: "Cancel order #7" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent("Give a reason");
    expect(reason).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(reason, { target: { value: "Customer refunded by Payme" } });
    fireEvent.click(within(row).getByRole("button", { name: "Cancel order #7" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent(
      "Choose whether the flowers go back to stock",
    );
    expect(mocks.cancelOrder).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByRole("radio", { name: "Return them to stock" }));
    fireEvent.click(within(row).getByRole("button", { name: "Cancel order #7" }));
    await waitFor(() =>
      expect(mocks.cancelOrder).toHaveBeenCalledWith(7, {
        reason: "Customer refunded by Payme",
        restock: true,
      }),
    );
    await waitFor(() =>
      expect(within(orderArticle(7)).getByText("Cancelled orders are final.")).toBeInTheDocument(),
    );
    expect(mocks.store.showToast).toHaveBeenCalledWith("Order #7 cancelled", { tone: "success" });
  });

  it("sends a write-off choice and shows a refused cancellation on the form", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([
        order(4, {
          status: "courier_picked_up",
          status_display: "Courier picked up",
          payment_status: "failed",
          payment_status_display: "Failed",
        }),
      ]),
    );
    mocks.cancelOrder.mockRejectedValue(
      new ApiError(400, {
        order: ["Payment confirmation is in progress. Check its status before cancelling."],
      }),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #4" });

    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Recipient refused the bouquet" },
    });
    fireEvent.click(screen.getByRole("radio", { name: /Write them off/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel order #4" }));

    await waitFor(() =>
      expect(mocks.cancelOrder).toHaveBeenCalledWith(4, {
        reason: "Recipient refused the bouquet",
        restock: false,
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Payment confirmation is in progress.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Keep order" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel order" })).toHaveFocus());
  });

  it("cancels an order before fulfilment without asking about stock", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged([order(5)]));
    mocks.cancelOrder.mockResolvedValue(
      order(5, { status: "cancelled", status_display: "Cancelled" }),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #5" });

    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(screen.getByText("The items go back to stock.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order #5" }));

    await waitFor(() => expect(mocks.cancelOrder).toHaveBeenCalledWith(5, { reason: "" }));
  });

  it("shows every order that needs a decision from the notice, with the admin list as well", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(
      paged(
        [
          order(1, {
            status: "preparing",
            status_display: "Preparing",
            payment_status: "refunded",
          }),
          order(2, {
            status: "delivered",
            status_display: "Delivered",
            payment_status: "refunded",
          }),
          order(3),
        ],
        80,
      ),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    const notice = screen.getByText(/^1 order on this page was refunded/);
    // The admin list stays on offer, in the panel header and in the notice.
    const links = [
      screen.getByRole("link", { name: /^Orders needing a decision/ }),
      within(notice).getByRole("link", { name: /^open them in the admin/ }),
    ];
    for (const link of links) {
      expect(link.getAttribute("href")).toMatch(/\/admin\/orders\/order\/\?attention=refund$/);
      expect(link).toHaveAttribute("target", "_blank");
    }

    // The notice's own action filters the list on the server, across every page.
    fireEvent.click(
      within(notice).getByRole("button", { name: "Show every order that needs a decision" }),
    );
    await waitFor(() =>
      expect(mocks.fetchStaffOrders).toHaveBeenLastCalledWith({
        needs_decision: true,
        page: 1,
        page_size: 25,
      }),
    );
    const needsDecision = within(filterGroup()).getByRole("checkbox", {
      name: "Needs a decision only",
    });
    expect(needsDecision).toBeChecked();
    // The button left with the page it was on: focus moves to the box it ticked.
    expect(needsDecision).toHaveFocus();

    const filtered = await screen.findByText(/^1 order on this page was refunded/);
    expect(within(filtered).queryByRole("button")).not.toBeInTheDocument();
    expect(within(filtered).getByRole("link", { name: /^Open them in the admin/ })).toHaveAttribute(
      "target",
      "_blank",
    );
  });
});

describe("dashboard labels", () => {
  it("counts every active order, not just the queue the API sends", async () => {
    const queue = run(10, 10, { status: "confirmed", status_display: "Confirmed" });
    mocks.fetchAdminDashboard.mockResolvedValue({
      ...dashboard,
      orders_by_status: [
        { status: "pending", count: 8 },
        { status: "confirmed", count: 10 },
        { status: "preparing", count: 5 },
        { status: "courier_picked_up", count: 2 },
        { status: "delivered", count: 40 },
      ],
      delivery_queue: queue,
    });
    render(<StaffWorkspace />);

    const section = (await screen.findByRole("heading", { name: "Delivery queue" })).closest(
      "section",
    )!;
    expect(within(section).getByText("25 active")).toBeInTheDocument();
    expect(section).toHaveTextContent(
      "Pending, confirmed, preparing and out-for-delivery orders. Showing the 4 newest.",
    );
    expect(within(section).getAllByRole("listitem")).toHaveLength(4);
  });

  it("calls today's paid total what it is", async () => {
    render(<StaffWorkspace />);

    const card = (await screen.findByText("Payments received today")).closest("div")!;
    expect(await within(card).findByText("USD 120")).toBeInTheDocument();
    expect(card).toHaveTextContent("Unpaid cash orders and refunds are not included.");
    expect(screen.queryByText("Revenue today")).not.toBeInTheDocument();
  });
});

describe("staff support queue", () => {
  function message(id: number, overrides: Record<string, unknown> = {}) {
    return {
      id,
      body: `Message ${id}`,
      is_from_admin: false,
      created_at: `2026-12-05T10:0${id}:00Z`,
      user_email: `buyer${id}@example.test`,
      user_username: `Buyer ${id}`,
      is_read: false,
      ...overrides,
    };
  }

  it("shows the server's unread total and the newest conversations", async () => {
    mocks.fetchAdminMessagesPage.mockResolvedValue({
      results: [message(2), message(1, { is_read: true })],
      next: "http://api.test/api/contact/admin/messages/?page=2",
      count: 140,
    });
    mocks.fetchAdminUnreadCount.mockResolvedValue(137);
    render(<StaffWorkspace />);

    const section = (await screen.findByRole("heading", { name: "Customer messages" })).closest(
      "section",
    )!;
    expect(await within(section).findByText("137 unread messages")).toBeInTheDocument();
    expect(within(section).getByText("Buyer 2")).toBeInTheDocument();
    expect(within(section).getAllByText("Unread")).toHaveLength(1);
    expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledWith();
  });

  it("stops polling once the account turns out not to have access", async () => {
    vi.useFakeTimers();
    mocks.fetchAdminMessagesPage.mockRejectedValue(forbidden());
    mocks.fetchAdminUnreadCount.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);
    await flush();
    expect(screen.getByText("Your staff account can't view support messages.")).toBeInTheDocument();
    expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(1);

    await flush(STAFF_SUPPORT_POLL_MS * 3);
    expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(1);
  });

  it("keeps polling through a temporary failure", async () => {
    vi.useFakeTimers();
    mocks.fetchAdminMessagesPage.mockRejectedValueOnce(new ApiError(503, {}));
    render(<StaffWorkspace />);
    await flush(STAFF_SUPPORT_POLL_MS);
    expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(2);
    expect(screen.getByText("No customer messages yet.")).toBeInTheDocument();
  });
});
