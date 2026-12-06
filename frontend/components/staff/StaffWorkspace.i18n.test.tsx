// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  type ApiAdminDashboard,
  type ApiCourier,
  type ApiOrder,
  type ApiOrderStatusStep,
  type Paged,
} from "@/lib/api";
import { copy } from "@/lib/i18n";
import StaffWorkspace from "./StaffWorkspace";
import { staffEnglishLeftovers } from "./staffCopyLeftovers";
import { staffOrder } from "./staffOrderFixture";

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
// The profile and security panels are shared with shoppers and translated on their own.
vi.mock("../account/AccountProfileForm", () => ({ default: () => null }));
vi.mock("../account/SecurityPanel", () => ({ default: () => null }));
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

/** What the API sends for a pending cash order once Django answers in `language`. */
const SERVER_LABELS: Record<"RU" | "UZ", Partial<ApiOrder>> = {
  RU: {
    status_display: "В ожидании",
    payment_method_display: "Наличные",
    payment_status_display: "Не оплачен",
    recipient_name: "Азиза",
    city_name: "Ташкент",
  },
  UZ: {
    status_display: "Kutilmoqda",
    payment_method_display: "Naqd pul",
    payment_status_display: "To‘lanmagan",
    recipient_name: "Aziza",
    city_name: "Toshkent",
  },
};

let language: "RU" | "UZ" = "RU";

const order = (id: number, overrides: Partial<ApiOrder> = {}) =>
  staffOrder(id, { ...SERVER_LABELS[language], ...overrides });

function run(first: number, length: number) {
  return Array.from({ length }, (_, index) => order(first - index));
}

function paged(results: ApiOrder[], count = results.length): Paged<ApiOrder> {
  return { results, next: null, count };
}

const dashboard: ApiAdminDashboard = {
  today_orders: 7,
  pending_orders: 3,
  confirmed_orders: 1,
  preparing_orders: 2,
  delivered_orders: 1,
  total_revenue_today: "120.00",
  total_revenue_month: "900.00",
  low_stock_products: [
    {
      id: 1,
      name: "Peonies",
      slug: "peonies",
      stock: 2,
      low_stock_threshold: 5,
      is_available: true,
      stock_status: "low_stock",
    },
  ],
  out_of_stock_products: [],
  unavailable_products: [],
  best_selling_products: [{ product_name: "Tulips", quantity_sold: 12, revenue: "240.00" }],
  revenue_by_day: [{ date: "2026-12-04", revenue: "300.00", orders: 3 }],
  orders_by_status: [
    { status: "pending", count: 8 },
    { status: "confirmed", count: 10 },
    { status: "preparing", count: 5 },
    { status: "courier_picked_up", count: 2 },
    { status: "delivered", count: 40 },
  ],
  payment_status_summary: [{ payment_status: "not_required", count: 2 }],
  city_order_summary: [{ city: "Samarkand", count: 4 }],
  top_customers: [
    { email: "dilnoza@example.test", username: "Dilnoza", orders: 3, revenue: "300.00" },
  ],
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

function useLanguage(next: "RU" | "UZ") {
  language = next;
  mocks.store = {
    ...mocks.store,
    language: next,
    user: { ...(mocks.store.user as object), language: next },
  };
}

/** The order filters, found through their legend. */
function filterGroup(legend: string) {
  const group = screen.getByText(legend, { selector: "legend" }).closest("fieldset");
  if (!group) throw new Error("The order filters are not on the page.");
  return group;
}

function orderArticle(heading: string) {
  return screen.getByRole("heading", { level: 3, name: heading }).closest("article")!;
}

/** The fulfilment steps an order row offers, by the name of its status group. */
function statusSteps(heading: string, group: string, cancel: string) {
  return within(within(orderArticle(heading)).getByRole("group", { name: group }))
    .queryAllByRole("button")
    .filter((button) => !(button as HTMLButtonElement).disabled)
    .filter((button) => button.textContent !== cancel)
    .map((button) => button.textContent);
}

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  language = "RU";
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
      language: "RU",
      phone: "",
      address: "",
      bio: "",
      date_joined: "2026-10-19",
      has_password: true,
    },
    name: "Staffer",
    city: "Tashkent",
    currency: "USD",
    language: "RU",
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
});

it("notices English staff text left in text, labels and placeholders", () => {
  const { container } = render(
    <div>
      <p>Staffer</p>
      <p>Заказы</p>
      <button type="button" aria-label="Clear filters" />
      <input placeholder="Message alice" />
    </div>,
  );
  expect(staffEnglishLeftovers("RU", container)).toEqual(["Clear filters", "Message"]);
});

describe("staff workspace in Russian", () => {
  beforeEach(() => useLanguage("RU"));

  it("shows the dashboard, queue and insight panels in Russian", async () => {
    mocks.fetchAdminDashboard.mockResolvedValue({ ...dashboard, delivery_queue: run(10, 10) });
    render(<StaffWorkspace />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Кабинет сотрудника" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Инструменты сотрудника" })).toHaveTextContent(
      "Панель управления (откроется в новой вкладке)",
    );
    const paid = (await screen.findByText("Оплачено сегодня")).closest("div")!;
    expect(await within(paid).findByText("USD 120")).toBeInTheDocument();
    expect(paid).toHaveTextContent("Неоплаченные заказы за наличные и возвраты не учитываются.");
    expect(screen.getByText("Заказов сегодня")).toBeInTheDocument();

    const queue = screen.getByRole("heading", { name: "Очередь доставки" }).closest("section")!;
    expect(within(queue).getByText("В работе: 25")).toBeInTheDocument();
    expect(queue).toHaveTextContent("Показаны 4 самых новых заказа.");
    expect(within(queue).getByText("Заказ №10")).toBeInTheDocument();
    // The delivery day, with a Russian month name.
    expect(within(queue).getAllByText(/^Азиза, 6 дек/)).toHaveLength(4);

    const lowStock = screen.getByRole("region", { name: "Мало в наличии" });
    expect(within(lowStock).getByText("Осталось: 2")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Хиты продаж" })).getByText("Продано: 12"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Оплаты по дням" })).getByText(/^4 дек/),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Статус оплаты" })).getByText(
        "Оплата не требуется",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Лучшие покупатели" })).getByText(
        "3 заказа, USD 300",
      ),
    ).toBeInTheDocument();
    expect(staffEnglishLeftovers("RU")).toEqual([]);
  });

  it("shows the filters, an order row and the pager in Russian", async () => {
    const timeline: ApiOrderStatusStep[] = [
      { id: "pending", label: "В ожидании", active: true, completed: true },
      { id: "confirmed", label: "Подтверждён", active: false, completed: false },
    ];
    mocks.fetchStaffOrders.mockResolvedValue(
      paged([order(60, { status_timeline: timeline }), ...run(59, 24)], 60),
    );
    render(<StaffWorkspace />);

    const summary = await screen.findByText("Показаны 1–25 из 60 заказов.");
    expect(summary).toHaveAttribute("aria-live", "polite");
    const pager = screen.getByRole("navigation", { name: "Страницы заказов" });
    expect(within(pager).getByText("Страница 1 из 3")).toBeInTheDocument();
    expect(within(pager).getByRole("button", { name: "Предыдущая страница" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(within(pager).getByRole("button", { name: "Следующая страница" })).toBeInTheDocument();
    expect(within(pager).getByLabelText("Заказов на странице")).toBeInTheDocument();

    const filters = within(filterGroup("Фильтры заказов"));
    expect(filters.getByRole("checkbox", { name: "Только ждущие решения" })).not.toBeChecked();
    const status = within(filters.getByLabelText("Статус"));
    expect(status.getByRole("option", { name: "Все статусы" })).toBeInTheDocument();
    expect(status.getByRole("option", { name: "Передан курьеру" })).toBeInTheDocument();
    expect(status.getByRole("option", { name: "Отменён" })).toBeInTheDocument();
    expect(
      within(filters.getByLabelText("Способ оплаты")).getByRole("option", { name: "Наличные" }),
    ).toBeInTheDocument();
    expect(
      within(filters.getByLabelText("Статус оплаты")).getByRole("option", {
        name: "Оплата не требуется",
      }),
    ).toBeInTheDocument();
    expect(
      within(filters.getByLabelText("Зона доставки")).getByRole("option", { name: "Без зоны" }),
    ).toBeInTheDocument();
    expect(
      within(filters.getByLabelText("Курьер")).getByRole("option", { name: "Dilshod" }),
    ).toBeInTheDocument();
    expect(filters.getByLabelText("Дата доставки")).toBeInTheDocument();
    expect(filters.getByRole("button", { name: "Очистить фильтры" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    const row = orderArticle("Заказ №60");
    expect(statusSteps("Заказ №60", "Статус заказа №60", "Отменить заказ")).toEqual([
      "Подтверждён",
      "Готовится",
      "Передан курьеру",
      "Доставлен",
    ]);
    expect(within(row).getByRole("button", { name: "Отменить заказ" })).toBeInTheDocument();
    expect(within(row).getByLabelText("Курьер для заказа №60")).toBeInTheDocument();
    expect(within(row).getByText(/^6 дек/)).toBeInTheDocument();
    expect(within(row).getByText("Курьер: не назначен")).toBeInTheDocument();
    expect(within(row).getByText("Доставка: бесплатно")).toBeInTheDocument();
    expect(within(row).getByText("Платёжный сервис: cash")).toBeInTheDocument();
    // The progress steps are named in the shopper copy the order history shares.
    expect(within(row).getByRole("list", { name: copy.RU.orders.progress })).toHaveTextContent(
      "В ожиданииПодтверждён",
    );

    // Marking it delivered asks first.
    fireEvent.click(within(row).getByRole("button", { name: "Доставлен" }));
    expect(
      within(row).getByText("Отметить заказ №60 как доставленный? Это действие нельзя отменить."),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "Отметить как доставленный" }),
    ).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Пока нет" }));
    expect(staffEnglishLeftovers("RU")).toEqual([]);
  });

  it("counts filtered orders with the Russian plural forms and says when none match", async () => {
    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    render(<StaffWorkspace />);
    expect(await screen.findByText("Показан 1 заказ.")).toBeInTheDocument();
    const status = within(filterGroup("Фильтры заказов")).getByLabelText("Статус");

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(3), order(2), order(1)]));
    fireEvent.change(status, { target: { value: "pending" } });
    expect(await screen.findByText("Показано 3 подходящих заказа.")).toBeInTheDocument();

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([order(1)]));
    fireEvent.change(status, { target: { value: "confirmed" } });
    expect(await screen.findByText("Показан 1 подходящий заказ.")).toBeInTheDocument();

    mocks.fetchStaffOrders.mockResolvedValueOnce(paged([], 0));
    fireEvent.change(status, { target: { value: "cancelled" } });
    expect(await screen.findByText("Нет заказов по этим фильтрам")).toBeInTheDocument();
    expect(screen.getByText("Попробуйте другой статус, дату или курьера.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Очистить фильтры" })).toHaveLength(2);
  });

  it("says there are no orders yet", async () => {
    render(<StaffWorkspace />);
    expect(await screen.findByText("Заказов пока нет")).toBeInTheDocument();
    expect(
      screen.getByText("Новые заказы появятся здесь, когда покупатели их оформят."),
    ).toBeInTheDocument();
  });

  it("walks a refunded order through cancellation in Russian", async () => {
    const refunded = order(7, {
      status: "preparing",
      status_display: "Готовится",
      payment_method: "card",
      payment_method_display: "Карта",
      payment_status: "refunded",
      payment_status_display: "Возвращён",
    });
    mocks.fetchStaffOrders.mockResolvedValue(paged([refunded, order(8)]));
    mocks.cancelOrder.mockResolvedValue({
      ...refunded,
      status: "cancelled",
      status_display: "Отменён",
    });
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Заказ №7" });

    const row = orderArticle("Заказ №7");
    expect(within(row).getByText("Нужно решение.")).toBeInTheDocument();
    expect(row).toHaveTextContent(
      "Оплата возвращена, поэтому заказ нельзя перевести на следующий этап. Отмените его и решите, что делать с цветами.",
    );
    const notice = screen.getByText(/^На этой странице 1 заказ ждёт решения/);
    expect(
      within(notice).getByRole("button", { name: "Показать все такие заказы" }),
    ).toBeInTheDocument();
    expect(notice).toHaveTextContent(
      "или открыть их в панели управления (откроется в новой вкладке)",
    );

    fireEvent.click(within(row).getByRole("button", { name: "Отменить заказ" }));
    expect(within(row).getByText("Отмена заказа №7")).toBeInTheDocument();
    expect(within(row).getByRole("group", { name: "Что делать с цветами?" })).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Отменить заказ №7" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent(
      "Укажите причину отмены заказа.",
    );

    fireEvent.change(within(row).getByLabelText("Причина"), {
      target: { value: "Возврат оплаты" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Отменить заказ №7" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent(
      "Выберите, вернуть цветы на склад или списать их.",
    );

    fireEvent.click(within(row).getByRole("radio", { name: "Вернуть на склад" }));
    fireEvent.click(within(row).getByRole("button", { name: "Отменить заказ №7" }));
    await waitFor(() =>
      expect(mocks.cancelOrder).toHaveBeenCalledWith(7, {
        reason: "Возврат оплаты",
        restock: true,
      }),
    );
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Заказ №7 отменён", { tone: "success" }),
    );
  });

  it("reports a status change and a failed one in Russian", async () => {
    mocks.fetchStaffOrders.mockResolvedValue(paged([order(1), order(2)]));
    mocks.updateOrderStatus.mockResolvedValueOnce(
      order(1, { status: "confirmed", status_display: "Подтверждён" }),
    );
    render(<StaffWorkspace />);
    await screen.findByRole("heading", { name: "Заказ №1" });

    fireEvent.click(within(orderArticle("Заказ №1")).getByRole("button", { name: "Подтверждён" }));
    await waitFor(() =>
      expect(mocks.store.showToast).toHaveBeenCalledWith("Заказ №1: подтверждён", {
        tone: "success",
      }),
    );

    // Without an explanation from the server, the workspace's own message.
    mocks.updateOrderStatus.mockRejectedValueOnce(new ApiError(500, {}));
    fireEvent.click(within(orderArticle("Заказ №2")).getByRole("button", { name: "Подтверждён" }));
    expect(await within(orderArticle("Заказ №2")).findByRole("alert")).toHaveTextContent(
      "Не удалось обновить заказ №2. Попробуйте ещё раз.",
    );
  });

  it("explains permission gaps in Russian and follows a switch to Uzbek", async () => {
    mocks.fetchStaffOrders.mockRejectedValue(forbidden());
    mocks.fetchAdminDashboard.mockRejectedValue(new ApiError(503, {}));
    mocks.fetchCouriers.mockRejectedValue(forbidden());
    mocks.fetchAdminMessagesPage.mockRejectedValue(forbidden());
    const { rerender } = render(<StaffWorkspace />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "У вашего аккаунта сотрудника нет доступа к заказам.",
    );
    expect(
      await screen.findByText("Не удалось загрузить показатели. Попробуем ещё раз автоматически."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "У вашего аккаунта сотрудника нет доступа к списку курьеров, поэтому назначать курьеров здесь нельзя.",
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("У вашего аккаунта сотрудника нет доступа к сообщениям поддержки."),
    ).toBeInTheDocument();

    // The messages on screen follow the interface language.
    useLanguage("UZ");
    rerender(<StaffWorkspace />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Xodim akkauntingizda buyurtmalarni ko‘rishga ruxsat yo‘q.",
    );
    expect(
      screen.getByText("Ko‘rsatkichlarni yuklab bo‘lmadi. Qayta urinishda davom etamiz."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Xodim akkauntingizda yordam xabarlarini ko‘rishga ruxsat yo‘q."),
    ).toBeInTheDocument();
  });

  it("shows customer messages in Russian", async () => {
    mocks.fetchAdminMessagesPage.mockResolvedValue({
      results: [
        {
          id: 2,
          subject: "",
          body: "Где мой заказ?",
          is_from_admin: false,
          admin_reply: null,
          replied_at: null,
          created_at: "2026-12-05T10:02:00Z",
          user_email: "buyer2@example.test",
          user_username: "Buyer 2",
          is_read: false,
        },
      ],
      next: null,
      count: 1,
    });
    mocks.fetchAdminUnreadCount.mockResolvedValue(137);
    render(<StaffWorkspace />);

    const section = (await screen.findByRole("heading", { name: "Сообщения покупателей" })).closest(
      "section",
    )!;
    expect(await within(section).findByText("137 непрочитанных сообщений")).toBeInTheDocument();
    expect(within(section).getByText("Ждёт ответа")).toBeInTheDocument();
    expect(within(section).getByText("Не прочитано")).toBeInTheDocument();
    expect(within(section).getByText(/^5 дек/)).toBeInTheDocument();
    expect(
      within(section).getByRole("link", { name: "Открыть чаты поддержки" }),
    ).toBeInTheDocument();
  });
});

describe("staff workspace in Uzbek", () => {
  beforeEach(() => useLanguage("UZ"));

  it("shows the dashboard, filters, an order row and the pager in Uzbek", async () => {
    mocks.fetchAdminDashboard.mockResolvedValue({ ...dashboard, delivery_queue: run(10, 10) });
    mocks.fetchStaffOrders.mockResolvedValue(paged(run(60, 25), 60));
    mocks.fetchAdminUnreadCount.mockResolvedValue(3);
    render(<StaffWorkspace />);

    expect(screen.getByRole("heading", { level: 1, name: "Xodim kabineti" })).toBeInTheDocument();
    expect(await screen.findByText("60 ta buyurtmadan 1–25 ko‘rsatilmoqda.")).toBeInTheDocument();
    expect(screen.getByText("Bugungi buyurtmalar")).toBeInTheDocument();
    const queue = screen.getByRole("heading", { name: "Yetkazish navbati" }).closest("section")!;
    expect(within(queue).getByText("25 ta faol")).toBeInTheDocument();
    expect(queue).toHaveTextContent("Eng yangi 4 tasi ko‘rsatilgan.");
    expect(within(queue).getAllByText(/^Aziza, 6-dek/)).toHaveLength(4);

    const pager = screen.getByRole("navigation", { name: "Buyurtmalar sahifalari" });
    expect(within(pager).getByText("3 sahifadan 1-sahifa")).toBeInTheDocument();
    expect(within(pager).getByRole("button", { name: "Keyingi sahifa" })).toBeInTheDocument();

    const filters = within(filterGroup("Buyurtmalar filtrlari"));
    expect(
      within(filters.getByLabelText("Holat")).getByRole("option", {
        name: "Kuryerga topshirilgan",
      }),
    ).toBeInTheDocument();
    expect(
      within(filters.getByLabelText("To‘lov usuli")).getByRole("option", { name: "Naqd pul" }),
    ).toBeInTheDocument();
    expect(filters.getByRole("button", { name: "Filtrlarni tozalash" })).toBeInTheDocument();

    const row = orderArticle("№60 buyurtma");
    expect(statusSteps("№60 buyurtma", "№60 buyurtma holati", "Buyurtmani bekor qilish")).toEqual([
      "Tasdiqlangan",
      "Tayyorlanmoqda",
      "Kuryerga topshirilgan",
      "Yetkazilgan",
    ]);
    expect(within(row).getByText(/^6-dek/)).toBeInTheDocument();
    expect(within(row).getByText("Kuryer: tayinlanmagan")).toBeInTheDocument();

    const support = screen
      .getByRole("heading", { name: "Xaridorlar xabarlari" })
      .closest("section")!;
    expect(await within(support).findByText("3 ta o‘qilmagan xabar")).toBeInTheDocument();
    expect(staffEnglishLeftovers("UZ")).toEqual([]);
  });

  it("says there are no orders yet and explains a refused list in Uzbek", async () => {
    const { unmount } = render(<StaffWorkspace />);
    expect(await screen.findByText("Hozircha buyurtmalar yo‘q")).toBeInTheDocument();
    expect(await screen.findByText("Hozircha xaridorlardan xabar yo‘q.")).toBeInTheDocument();
    unmount();

    mocks.fetchStaffOrders.mockRejectedValue(forbidden());
    render(<StaffWorkspace />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Xodim akkauntingizda buyurtmalarni ko‘rishga ruxsat yo‘q.",
    );
  });
});
