// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineError } from "@/lib/api";
import type { Language } from "@/lib/types";
import PaymentReturnClient from "./PaymentReturnClient";

const mocks = vi.hoisted(() => ({ fetchPayment: vi.fn(), language: "EN" as Language }));
vi.mock("@/lib/store", () => ({ useStore: () => ({ language: mocks.language }) }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchPayment: mocks.fetchPayment,
}));

const payment = {
  id: "payment-1",
  order_id: 12,
  provider: "payme",
  amount: "100000.00",
  currency: "UZS",
  status: "paid",
};

describe("payment confirmation", () => {
  beforeEach(() => {
    mocks.fetchPayment.mockReset();
    mocks.language = "EN";
  });
  afterEach(() => {
    cleanup();
  });

  it("confirms payment only from the backend response", async () => {
    mocks.fetchPayment.mockResolvedValue({ ...payment, status: "pending" });
    window.history.replaceState(null, "", "/payment/return?status=success");
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    expect(await screen.findByRole("heading", { name: "Payment is processing" })).toBeVisible();
    expect(screen.queryByText("Payment confirmed")).not.toBeInTheDocument();
  });

  it("lets the customer retry a failed status check without creating a payment", async () => {
    mocks.fetchPayment.mockRejectedValueOnce(new OfflineError()).mockResolvedValueOnce(payment);
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("heading", { name: "Payment confirmed" })).toBeVisible();
    expect(mocks.fetchPayment).toHaveBeenCalledTimes(2);
    expect(mocks.fetchPayment).toHaveBeenLastCalledWith(12, "payment-1");
  });

  it("offers sign-in when the order cannot be checked without authentication", async () => {
    mocks.fetchPayment.mockRejectedValue(new ApiError(401, { detail: "Authentication required." }));
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    expect(await screen.findByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/profile?mode=login",
    );
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  });

  it("does not request a payment for invalid order identifiers", async () => {
    render(<PaymentReturnClient orderId={-1} paymentId="payment-1" />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("incomplete"));
    expect(mocks.fetchPayment).not.toHaveBeenCalled();
  });

  it("shows the attempt's details in English", async () => {
    mocks.fetchPayment.mockResolvedValue(payment);
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    expect(await screen.findByRole("heading", { name: "Payment confirmed" })).toBeVisible();
    expect(screen.getByText("Order #12")).toBeVisible();
    expect(screen.getByText("Status").nextElementSibling).toHaveTextContent("Paid");
  });

  it.each([
    [
      "RU",
      {
        heading: "Оплата подтверждена",
        order: "Заказ №12",
        text: "Заказ обновлён. Подробности доставки смотрите в своих заказах.",
        status: "Статус",
        paid: "Оплачен",
        orders: "Мои заказы",
        shop: "Продолжить покупки",
      },
    ],
    [
      "UZ",
      {
        heading: "To‘lov tasdiqlandi",
        order: "№12 buyurtma",
        text: "Buyurtmangiz yangilandi. Yetkazib berish tafsilotlarini buyurtmalaringizda ko‘ring.",
        status: "Holat",
        paid: "To‘langan",
        orders: "Buyurtmalarim",
        shop: "Xaridni davom ettirish",
      },
    ],
  ] as const)("confirms a payment in %s", async (language, words) => {
    mocks.language = language;
    mocks.fetchPayment.mockResolvedValue(payment);
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);

    expect(await screen.findByRole("heading", { name: words.heading })).toBeVisible();
    expect(screen.getByText(words.order)).toBeVisible();
    expect(screen.getByText(words.text)).toBeVisible();
    expect(screen.getByText(words.status).nextElementSibling).toHaveTextContent(words.paid);
    expect(screen.getByRole("link", { name: words.orders })).toHaveAttribute("href", "/profile");
    expect(screen.getByRole("link", { name: words.shop })).toHaveAttribute("href", "/");
  });

  it.each([
    ["RU", "Войдите, чтобы увидеть статус оплаты этого заказа.", "Войти"],
    ["UZ", "Bu buyurtmaning to‘lov holatini ko‘rish uchun tizimga kiring.", "Kirish"],
  ] as const)("asks for sign-in in %s", async (language, message, signIn) => {
    mocks.language = language;
    mocks.fetchPayment.mockRejectedValue(new ApiError(401, { detail: "Authentication required." }));
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("link", { name: signIn })).toHaveAttribute(
      "href",
      "/profile?mode=login",
    );
  });

  it.each([
    [
      "RU",
      "Не удалось проверить оплату. Попробуйте ещё раз.",
      "Проверить снова",
      "Платёж обрабатывается",
    ],
    [
      "UZ",
      "To‘lovingizni tekshirib bo‘lmadi. Qayta urinib ko‘ring.",
      "Qayta tekshirish",
      "To‘lov amalga oshirilmoqda",
    ],
  ] as const)("offers a new check in %s", async (language, message, check, processing) => {
    mocks.language = language;
    mocks.fetchPayment
      .mockRejectedValueOnce(new OfflineError())
      .mockResolvedValueOnce({ ...payment, status: "processing" })
      .mockReturnValue(new Promise(() => {}));
    render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    fireEvent.click(screen.getByRole("button", { name: check }));
    expect(await screen.findByRole("heading", { name: processing })).toBeVisible();
  });

  it("rewords the failure when the language changes", async () => {
    mocks.fetchPayment.mockRejectedValue(new OfflineError());
    const { rerender } = render(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t check your payment.");

    mocks.language = "UZ";
    rerender(<PaymentReturnClient orderId={12} paymentId="payment-1" />);
    expect(screen.getByRole("alert")).toHaveTextContent("To‘lovingizni tekshirib bo‘lmadi.");
    expect(screen.getByRole("heading", { name: "To‘lovingiz tasdiqlanmoqda" })).toBeVisible();
  });

  it.each([
    ["RU", "Ссылка на оплату недоступна", "Ссылка для возврата после оплаты неполная."],
    ["UZ", "To‘lov havolasi mavjud emas", "Qaytish havolasi to‘liq emas."],
  ] as const)("explains an incomplete link in %s", (language, heading, message) => {
    mocks.language = language;
    render(<PaymentReturnClient orderId={0} paymentId="" />);
    expect(screen.getByRole("heading", { name: heading })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });
});
