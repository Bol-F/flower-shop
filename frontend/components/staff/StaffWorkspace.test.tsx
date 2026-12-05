// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiAdminDashboard, type ApiCourier, type ApiOrder } from "@/lib/api";
import { STAFF_SUPPORT_POLL_MS } from "./StaffSupportQueue";
import StaffWorkspace from "./StaffWorkspace";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  fetchOrders: vi.fn(),
  fetchAdminDashboard: vi.fn(),
  fetchCouriers: vi.fn(),
  fetchAdminMessagesPage: vi.fn(),
  fetchAdminUnreadCount: vi.fn(),
  fetchCities: vi.fn(),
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
  fetchOrders: mocks.fetchOrders,
  fetchAdminDashboard: mocks.fetchAdminDashboard,
  fetchCouriers: mocks.fetchCouriers,
  fetchAdminMessagesPage: mocks.fetchAdminMessagesPage,
  fetchAdminUnreadCount: mocks.fetchAdminUnreadCount,
  fetchCities: mocks.fetchCities,
  updateOrderStatus: mocks.updateOrderStatus,
  assignCourier: mocks.assignCourier,
  cancelOrder: mocks.cancelOrder,
}));

function order(id: number, overrides: Partial<ApiOrder> = {}): ApiOrder {
  return {
    id,
    status: "pending",
    status_display: "Pending",
    status_timeline: [],
    user_email: `buyer${id}@example.test`,
    user_username: `Buyer ${id}`,
    city_name: "Tashkent",
    city_slug: "tashkent",
    vendor_name: "Studio",
    vendor_slug: "studio",
    subtotal_price: "40.00",
    total_price: "40.00",
    shipping_address: "Amir Temur 1",
    phone: "+998901234567",
    payment_method: "cash",
    payment_method_display: "Cash",
    payment_status: "unpaid",
    payment_status_display: "Unpaid",
    payment_provider: "cash",
    payment_reference: "",
    paid_at: null,
    promo_code: null,
    discount_amount: "0.00",
    loyalty_points_earned: 0,
    delivery_address: "Amir Temur 1",
    delivery_lat: null,
    delivery_lng: null,
    delivery_date: "2026-12-06",
    delivery_time_slot: "morning",
    delivery_time_slot_display: "09:00-12:00",
    delivery_zone: null,
    delivery_requires_confirmation: false,
    assigned_courier_id: null,
    assigned_courier_name: null,
    courier_assigned_at: null,
    courier_picked_up_at: null,
    delivered_at: null,
    recipient_name: "Recipient",
    recipient_phone: "",
    gift_note: "",
    call_recipient_before_delivery: false,
    delivery_fee: "0.00",
    notes: "",
    items: [],
    notification_logs: [],
    latest_payment: null,
    created_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:00:00Z",
    ...overrides,
  };
}

/** Newest first, like the API. */
function orders(count: number, overrides: Partial<ApiOrder> = {}) {
  return Array.from({ length: count }, (_, index) => order(count - index, overrides));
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

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  mocks.fetchOrders.mockResolvedValue([]);
  mocks.fetchAdminDashboard.mockResolvedValue(dashboard);
  mocks.fetchCouriers.mockResolvedValue([courier]);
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

afterEach(cleanup);

describe("staff order list", () => {
  it("makes every loaded order reachable and shows how many there are", async () => {
    mocks.fetchOrders.mockResolvedValue(orders(25));
    render(<StaffWorkspace />);

    expect(await screen.findByText("Showing 20 of 25 orders.")).toBeInTheDocument();
    expect(orderHeadings()).toHaveLength(20);
    expect(screen.queryByRole("heading", { name: "Order #5" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show 5 more orders" }));
    expect(orderHeadings()).toHaveLength(25);
    expect(screen.getByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(screen.getByText("Showing 25 of 25 orders.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /more orders?$/ })).not.toBeInTheDocument();
  });

  it("filters every loaded order, not just the first rows", async () => {
    mocks.fetchOrders.mockResolvedValue([
      ...orders(5, { status: "delivered", status_display: "Delivered" }).map((item) => ({
        ...item,
        id: item.id + 100,
      })),
      ...orders(22),
    ]);
    render(<StaffWorkspace />);
    await screen.findByText("Showing 20 of 27 orders.");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "pending" } });
    expect(screen.getByText("Showing 20 of 22 matching orders.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more orders" }));
    expect(screen.getByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Order #101" })).not.toBeInTheDocument();
  });

  it("says when older orders are not loaded here", async () => {
    mocks.fetchOrders.mockResolvedValue(orders(100));
    render(<StaffWorkspace />);
    expect(
      await screen.findByText(/Only the 100 most recent orders load here/),
    ).toBeInTheDocument();
  });
});

describe("partial staff permissions", () => {
  it("still shows orders when the courier list is forbidden", async () => {
    mocks.fetchOrders.mockResolvedValue([
      order(1, { assigned_courier_id: 4, assigned_courier_name: "Aziz" }),
    ]);
    mocks.fetchCouriers.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your staff account can't view couriers, so couriers can't be assigned here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Courier for order #1")).not.toBeInTheDocument();
    expect(within(orderArticle(1)).getByText("Courier: Aziz")).toBeInTheDocument();
    // The courier filter still works from the couriers named on the orders.
    expect(
      within(screen.getByLabelText("Courier")).getByRole("option", { name: "Aziz" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No orders yet")).not.toBeInTheDocument();
  });

  it("still shows orders when the dashboard is forbidden, without guessing its figures", async () => {
    mocks.fetchOrders.mockResolvedValue([order(1), order(2)]);
    mocks.fetchAdminDashboard.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("heading", { name: "Order #1" })).toBeInTheDocument();
    expect(
      screen.getByText("Your staff account doesn't include the sales dashboard."),
    ).toBeInTheDocument();
    const today = screen.getByText("Orders today").closest("div")!;
    expect(within(today).getByText("—")).toBeInTheDocument();
    expect(within(today).queryByText("2")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Delivery queue" })).not.toBeInTheDocument();
  });

  it("explains when orders themselves cannot be loaded", async () => {
    mocks.fetchOrders.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your staff account can't view orders.",
    );
    expect(screen.queryByText("No orders yet")).not.toBeInTheDocument();
  });
});

describe("order changes", () => {
  it("does not let a poll that started before a status change undo it", async () => {
    mocks.fetchOrders.mockResolvedValueOnce([order(1)]);
    render(<StaffWorkspace />);
    const confirmed = await screen.findByRole("button", { name: "Confirmed" });

    let resolvePoll!: (value: ApiOrder[]) => void;
    mocks.fetchOrders.mockReturnValueOnce(
      new Promise<ApiOrder[]>((resolve) => (resolvePoll = resolve)),
    );
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.fetchOrders).toHaveBeenCalledTimes(2);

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

    await act(async () => {
      resolvePoll([order(1)]);
    });
    expect(statusSteps(1)).toEqual(["Preparing", "Courier picked up", "Delivered"]);
    expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
  });

  it("applies polls that start after the change", async () => {
    mocks.fetchOrders.mockResolvedValueOnce([order(1)]);
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    mocks.fetchOrders.mockResolvedValueOnce([
      order(1, { status: "preparing", status_display: "Preparing" }),
    ]);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(statusSteps(1)).toEqual(["Courier picked up", "Delivered"]));
  });

  it("shows a failed status change on that order", async () => {
    mocks.fetchOrders.mockResolvedValue([order(1), order(2)]);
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

  it("assigns a courier from the order row", async () => {
    mocks.fetchOrders.mockResolvedValue([order(1)]);
    mocks.assignCourier.mockResolvedValue(
      order(1, { assigned_courier_id: 9, assigned_courier_name: "Dilshod" }),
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
    mocks.fetchOrders.mockResolvedValue([
      order(1, { status: "delivered", status_display: "Delivered", payment_status: "paid" }),
      order(2, { status: "cancelled", status_display: "Cancelled" }),
    ]);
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
    mocks.fetchOrders.mockResolvedValue([
      order(1, { status: "courier_picked_up", status_display: "Courier picked up" }),
      order(2, { status: "shipped", status_display: "Shipped" }),
      order(3, { status: "processing", status_display: "Processing" }),
    ]);
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    expect(statusSteps(1)).toEqual(["Delivered"]);
    // Legacy stages map onto the current ones.
    expect(statusSteps(2)).toEqual(["Delivered"]);
    expect(statusSteps(3)).toEqual(["Courier picked up", "Delivered"]);
  });

  it("holds card orders at confirmation until the payment is confirmed", async () => {
    mocks.fetchOrders.mockResolvedValue([
      order(1, { payment_method: "card", payment_status: "pending", payment_provider: "payme" }),
      order(2, {
        status: "confirmed",
        status_display: "Confirmed",
        payment_method: "card",
        payment_status: "unpaid",
      }),
      order(3, { payment_method: "card", payment_status: "paid" }),
    ]);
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
    mocks.fetchOrders.mockResolvedValue([
      order(1, { status: "courier_picked_up", status_display: "Courier picked up" }),
    ]);
    mocks.updateOrderStatus.mockResolvedValue(
      order(1, { status: "delivered", status_display: "Delivered" }),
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
    mocks.fetchOrders.mockResolvedValue([refunded, order(8)]);
    mocks.cancelOrder.mockResolvedValue({
      ...refunded,
      status: "cancelled",
      status_display: "Cancelled",
    });
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #7" });

    const row = orderArticle(7);
    expect(within(row).getByText("Needs a decision.")).toBeInTheDocument();
    expect(row).toHaveTextContent("The payment was refunded, so this order can't move forward.");
    expect(statusSteps(7)).toEqual([]);
    expect(
      screen.getByText(
        "1 order was refunded or not paid after it was started and needs a decision.",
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
    mocks.fetchOrders.mockResolvedValue([
      order(4, {
        status: "courier_picked_up",
        status_display: "Courier picked up",
        payment_status: "failed",
        payment_status_display: "Failed",
      }),
    ]);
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
    mocks.fetchOrders.mockResolvedValue([order(5)]);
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

  it("filters to the orders that need a decision", async () => {
    mocks.fetchOrders.mockResolvedValue([
      order(1, { status: "preparing", status_display: "Preparing", payment_status: "refunded" }),
      order(2, { status: "delivered", status_display: "Delivered", payment_status: "refunded" }),
      order(3),
    ]);
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Order #1" });

    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    expect(screen.getByRole("checkbox", { name: "Needs a decision" })).toBeChecked();
    expect(orderHeadings().map((heading) => heading.textContent)).toEqual(["Order #1"]);
  });
});

describe("dashboard labels", () => {
  it("counts every active order, not just the queue the API sends", async () => {
    const queue = orders(10, { status: "confirmed", status_display: "Confirmed" });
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
    try {
      mocks.fetchAdminMessagesPage.mockRejectedValue(forbidden());
      mocks.fetchAdminUnreadCount.mockRejectedValue(forbidden());
      render(<StaffWorkspace />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(
        screen.getByText("Your staff account can't view support messages."),
      ).toBeInTheDocument();
      expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(STAFF_SUPPORT_POLL_MS * 3);
      });
      expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(1);
      expect(mocks.fetchAdminUnreadCount).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps polling through a temporary failure", async () => {
    vi.useFakeTimers();
    try {
      mocks.fetchAdminMessagesPage.mockRejectedValueOnce(new ApiError(503, {}));
      render(<StaffWorkspace />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STAFF_SUPPORT_POLL_MS);
      });
      expect(mocks.fetchAdminMessagesPage).toHaveBeenCalledTimes(2);
      expect(screen.getByText("No customer messages yet.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
