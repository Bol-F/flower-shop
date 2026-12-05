"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ApiAdminDashboard } from "@/lib/api";
import type { Currency } from "@/lib/types";
import { formatDeliveryDate, orderStatusTagClass } from "../account/orderDisplay";
import { headingClass, panelClass } from "../account/ui";

type FormatPrice = (amount: number, currency: Currency) => string;

const money = (value: string | undefined) => Number.parseFloat(value ?? "0") || 0;

/** The backend's ACTIVE_FULFILLMENT_STATUSES: the statuses the delivery queue lists. */
const ACTIVE_STATUSES = new Set(["pending", "confirmed", "preparing", "courier_picked_up"]);

/** Queue cards shown here; the full list is in the orders panel. */
export const DELIVERY_QUEUE_PREVIEW = 4;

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
  // Without the dashboard the figures are unknown, never a guess from the order list.
  const value = (figure: (data: ApiAdminDashboard) => ReactNode) =>
    dashboard ? figure(dashboard) : dashboardError ? "—" : "…";
  const cards = [
    { label: "Orders today", value: value((data) => data.today_orders) },
    { label: "Waiting for confirmation", value: value((data) => data.pending_orders) },
    { label: "Being arranged", value: value((data) => data.preparing_orders) },
    {
      // Sum of orders paid today (Tashkent day), whenever they were placed.
      label: "Payments received today",
      value: value((data) => formatPrice(money(data.total_revenue_today), currency)),
      detail: "Paid orders only. Unpaid cash orders and refunds are not included.",
    },
  ];

  return (
    <section aria-label="Today at a glance">
      {dashboardError && (
        <p role="status" className="mb-3 text-sm text-stone">
          {dashboardError}
        </p>
      )}
      <dl className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="bg-card p-5">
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
          Delivery queue
        </h2>
        <p className="text-sm text-stone">{total} active</p>
      </div>
      <p className="mt-1 text-sm text-stone">
        Pending, confirmed, preparing and out-for-delivery orders.
        {total > shown.length && ` Showing the ${shown.length} newest.`}
      </p>
      {shown.length === 0 ? (
        <p className="mt-4 text-sm text-stone">No active deliveries right now.</p>
      ) : (
        <ul className="mt-4 grid gap-3 lg:grid-cols-2">
          {shown.map((order) => (
            <li key={order.id} className="rounded-sm border border-line bg-paper p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-lg text-ink">Order #{order.id}</p>
                  <p className="text-sm text-stone">
                    {order.recipient_name || "Recipient"}, {formatDeliveryDate(order.delivery_date)}
                  </p>
                </div>
                <span className={orderStatusTagClass(order.status)}>{order.status_display}</span>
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
  const lowStock = (dashboard.low_stock_products ?? []).slice(0, 5);
  const outOfStock = (dashboard.out_of_stock_products ?? []).slice(0, 5);
  const bestSellers = (dashboard.best_selling_products ?? []).slice(0, 5);
  const revenueByDay = (dashboard.revenue_by_day ?? []).slice(0, 5);
  const paymentSummary = dashboard.payment_status_summary ?? [];
  const citySummary = dashboard.city_order_summary ?? [];
  const topCustomers = (dashboard.top_customers ?? []).slice(0, 5);

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-3">
        <ListPanel title="Low stock" empty="No products are running low." count={lowStock.length}>
          {lowStock.map((product) => (
            <li key={product.id}>
              <Link
                href={`/product/${product.slug}`}
                className={`${rowClass} min-h-11 hover:text-pine`}
              >
                <span className="min-w-0 truncate text-ink">{product.name}</span>
                <span className="shrink-0 text-stone">{product.stock} left</span>
              </Link>
            </li>
          ))}
        </ListPanel>
        <ListPanel
          title="Out of stock"
          empty="Every product is in stock."
          count={outOfStock.length}
        >
          {outOfStock.map((product) => (
            <li key={product.id}>
              <Link
                href={`/product/${product.slug}`}
                className={`${rowClass} min-h-11 hover:text-pine`}
              >
                <span className="min-w-0 truncate text-ink">{product.name}</span>
                <span className="shrink-0 text-stone">Restock</span>
              </Link>
            </li>
          ))}
        </ListPanel>
        <ListPanel title="Best sellers" empty="No sales yet." count={bestSellers.length}>
          {bestSellers.map((product) => (
            <li key={product.product_name} className={rowClass}>
              <span className="min-w-0 truncate text-ink">{product.product_name}</span>
              <span className="shrink-0 text-stone">{product.quantity_sold} sold</span>
            </li>
          ))}
        </ListPanel>
      </div>

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <ListPanel title="Payments by day" empty="No payments yet." count={revenueByDay.length}>
          {revenueByDay.map((item) => (
            <li key={item.date ?? "unknown"} className={rowClass}>
              <span className="text-stone">{item.date ?? "Unknown date"}</span>
              <span className="text-ink">{formatPrice(money(item.revenue), currency)}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel title="Payment status" empty="No orders yet." count={paymentSummary.length}>
          {paymentSummary.map((item) => (
            <li key={item.payment_status} className={rowClass}>
              <span className="capitalize text-stone">
                {(item.payment_status ?? "").replace(/_/g, " ")}
              </span>
              <span className="text-ink">{item.count}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel title="Cities" empty="No orders yet." count={citySummary.length}>
          {citySummary.map((item) => (
            <li key={item.city ?? "none"} className={rowClass}>
              <span className="text-stone">{item.city || "No city"}</span>
              <span className="text-ink">{item.count}</span>
            </li>
          ))}
        </ListPanel>
        <ListPanel title="Top customers" empty="No customers yet." count={topCustomers.length}>
          {topCustomers.map((item) => (
            <li key={item.email} className="py-2 text-sm">
              <p className="truncate text-ink">{item.username || item.email}</p>
              <p className="text-stone">
                {item.orders} {item.orders === 1 ? "order" : "orders"},{" "}
                {formatPrice(money(item.revenue), currency)}
              </p>
            </li>
          ))}
        </ListPanel>
      </div>
    </>
  );
}
