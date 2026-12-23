"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ApiAdminDashboard } from "@/lib/api";
import { fill } from "@/lib/i18n";
import type { Currency } from "@/lib/types";
import { orderStatusTagClass } from "../account/orderDisplay";
import { headingClass, panelClass } from "../account/ui";
import { formatStaffDate, plural, useStaffText } from "./staffCopy";

type FormatPrice = (amount: number, currency: Currency) => string;

const money = (value: string | undefined) => Number.parseFloat(value ?? "0") || 0;

/** The backend's ACTIVE_FULFILLMENT_STATUSES: the statuses the delivery queue lists. */
const ACTIVE_STATUSES = new Set(["pending", "confirmed", "preparing", "courier_picked_up"]);

/** Queue cards shown here; the full list is in the orders panel. */
export const DELIVERY_QUEUE_PREVIEW = 4;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function StaffStatCards({
  dashboard,
  dashboardError,
  currency,
  formatPrice,
}: {
  dashboard: ApiAdminDashboard | null;
  dashboardError: string;
  currency: Currency;
  formatPrice: FormatPrice;
}) {
  const { t } = useStaffText();
  // Without the dashboard the figures are unknown, never a guess from the order list.
  const value = (figure: (data: ApiAdminDashboard) => ReactNode) =>
    dashboard ? figure(dashboard) : dashboardError ? "—" : "…";
  const cards = [
    { id: "today", label: t.dashboard.ordersToday, value: value((data) => data.today_orders) },
    {
      id: "pending",
      label: t.dashboard.awaitingConfirmation,
      value: value((data) => data.pending_orders),
    },
    {
      id: "preparing",
      label: t.dashboard.beingArranged,
      value: value((data) => data.preparing_orders),
    },
    {
      // Sum of orders paid today (Tashkent day), whenever they were placed.
      id: "paid",
      label: t.dashboard.paymentsToday,
      value: value((data) => formatPrice(money(data.total_revenue_today), currency)),
      detail: t.dashboard.paymentsTodayDetail,
    },
  ];

  return (
    <section aria-label={t.dashboard.glance}>
      {dashboardError && (
        <p role="status" className="mb-3 text-sm text-stone">
          {dashboardError}
        </p>
      )}
      <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div key={card.id} className="bg-card p-5">
            <dt className="text-sm text-stone">{card.label}</dt>
            <dd className="mt-2 font-display text-3xl text-ink">{card.value}</dd>
            {card.detail && <dd className="mt-1 text-xs text-stone">{card.detail}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

export function StaffDeliveryQueue({ dashboard }: { dashboard: ApiAdminDashboard }) {
  const { language, t } = useStaffText();
  // The API sends only the newest active orders (at most 10); the status counts give the total.
  const queue = dashboard.delivery_queue ?? [];
  const counted = (dashboard.orders_by_status ?? [])
    .filter((item) => ACTIVE_STATUSES.has(item.status ?? ""))
    .reduce((sum, item) => sum + item.count, 0);
  const total = Math.max(counted, queue.length);
  const shown = queue.slice(0, DELIVERY_QUEUE_PREVIEW);
  return (
    <section aria-labelledby="staff-delivery-queue" className={panelClass}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="staff-delivery-queue" className={headingClass}>
          {t.dashboard.queueTitle}
        </h2>
        <p className="text-sm text-stone">{fill(t.dashboard.queueActive, { count: total })}</p>
      </div>
      <p className="mt-1 text-sm text-stone">
        {t.dashboard.queueText}
        {total > shown.length && ` ${plural(language, shown.length, t.dashboard.queueNewest)}`}
      </p>
      {shown.length === 0 ? (
        <p className="mt-4 text-sm text-stone">{t.dashboard.queueEmpty}</p>
      ) : (
        <ul className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {shown.map((order) => (
            <li key={order.id} className="rounded-sm border border-line bg-paper p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-lg text-ink">
                    {fill(t.common.order, { id: order.id })}
                  </p>
                  <p className="text-sm text-stone">
                    {order.recipient_name || t.common.recipient},{" "}
                    {formatStaffDate(order.delivery_date, language)}
                  </p>
                </div>
                <span className={orderStatusTagClass(order.status)}>
                  {t.orderStatus[order.status]}
                </span>
              </div>
              <p className="mt-2 text-sm text-ink">
                {order.delivery_time_slot_display || order.delivery_time_slot}
              </p>
              <p className="mt-1 line-clamp-2 break-words text-sm text-stone">
                {order.delivery_address || order.shipping_address}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ListPanel({
  title,
  empty,
  children,
  count,
}: {
  title: string;
  empty: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className={panelClass} aria-label={title}>
      <h2 className="font-display text-xl text-ink">{title}</h2>
      {count === 0 ? (
        <p className="mt-3 text-sm text-stone">{empty}</p>
      ) : (
        <ul className="mt-3 divide-y divide-line">{children}</ul>
      )}
    </section>
  );
}

const rowClass = "flex items-center justify-between gap-3 py-2 text-sm";

export function StaffInsightPanels({
  dashboard,
  currency,
  formatPrice,
}: {
  dashboard: ApiAdminDashboard;
  currency: Currency;
  formatPrice: FormatPrice;
}) {
  const { language, t } = useStaffText();
  const lowStock = (dashboard.low_stock_products ?? []).slice(0, 5);
  const outOfStock = (dashboard.out_of_stock_products ?? []).slice(0, 5);
  const bestSellers = (dashboard.best_selling_products ?? []).slice(0, 5);
  const revenueByDay = (dashboard.revenue_by_day ?? []).slice(0, 5);
  const paymentSummary = dashboard.payment_status_summary ?? [];
  const citySummary = dashboard.city_order_summary ?? [];
  const topCustomers = (dashboard.top_customers ?? []).slice(0, 5);

  /** A payment status by name; one the workspace does not know yet keeps the server's value. */
  const paymentStatusNames: Partial<Record<string, string>> = t.paymentStatus;
  const paymentStatusName = (status: string | undefined) =>
    paymentStatusNames[status ?? ""] ?? (status ?? "").replace(/_/g, " ");

  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <ListPanel
          title={t.dashboard.lowStock}
          empty={t.dashboard.lowStockEmpty}
          count={lowStock.length}
        >
          {lowStock.map((product) => (
            <li key={product.id}>
              <Link
                href={`/product/${product.slug}`}
                className={`${rowClass} min-h-11 hover:text-pine`}
              >
                <span className="min-w-0 text-ink">{product.name}</span>
                <span className="shrink-0 text-stone">
                  {fill(t.dashboard.stockLeft, { count: product.stock })}
                </span>
              </Link>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title={t.dashboard.outOfStock}
          empty={t.dashboard.outOfStockEmpty}
          count={outOfStock.length}
        >
          {outOfStock.map((product) => (
            <li key={product.id}>
              <Link
                href={`/product/${product.slug}`}
                className={`${rowClass} min-h-11 hover:text-pine`}
              >
                <span className="min-w-0 text-ink">{product.name}</span>
                <span className="shrink-0 text-stone">{t.dashboard.restock}</span>
              </Link>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title={t.dashboard.bestSellers}
          empty={t.dashboard.bestSellersEmpty}
          count={bestSellers.length}
        >
          {bestSellers.map((product) => (
            <li key={product.product_name} className={rowClass}>
              <span className="min-w-0 text-ink">{product.product_name}</span>
              <span className="shrink-0 text-stone">
                {fill(t.dashboard.sold, { count: product.quantity_sold })}
              </span>
            </li>
          ))}
        </ListPanel>
      </div>

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <ListPanel
          title={t.dashboard.paymentsByDay}
          empty={t.dashboard.paymentsByDayEmpty}
          count={revenueByDay.length}
        >
          {revenueByDay.map((item) => (
            <li key={item.date ?? "unknown"} className={rowClass}>
              <span className="text-stone">
                {!item.date
                  ? t.dashboard.unknownDate
                  : ISO_DATE.test(item.date)
                    ? formatStaffDate(item.date, language)
                    : item.date}
              </span>
              <span className="text-ink">{formatPrice(money(item.revenue), currency)}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title={t.dashboard.paymentStatus}
          empty={t.dashboard.noOrders}
          count={paymentSummary.length}
        >
          {paymentSummary.map((item) => (
            <li key={item.payment_status} className={rowClass}>
              <span className="text-stone">{paymentStatusName(item.payment_status)}</span>
              <span className="text-ink">{item.count}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title={t.dashboard.cities}
          empty={t.dashboard.noOrders}
          count={citySummary.length}
        >
          {citySummary.map((item) => (
            <li key={item.city ?? "none"} className={rowClass}>
              <span className="text-stone">{item.city || t.common.noCity}</span>
              <span className="text-ink">{item.count}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title={t.dashboard.topCustomers}
          empty={t.dashboard.topCustomersEmpty}
          count={topCustomers.length}
        >
          {topCustomers.map((item) => (
            <li key={item.email} className="py-2 text-sm">
              <p className="truncate text-ink">{item.username || item.email}</p>
              <p className="text-stone">
                {plural(language, item.orders, t.dashboard.customerOrders, {
                  total: formatPrice(money(item.revenue), currency),
                })}
              </p>
            </li>
          ))}
        </ListPanel>
      </div>
    </>
  );
}
