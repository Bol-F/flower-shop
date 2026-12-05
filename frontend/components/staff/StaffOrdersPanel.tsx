"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { API_BASE, type ApiCourier, type ApiOrder, type ApiOrderStatus } from "@/lib/api";
import type { Currency } from "@/lib/types";
import {
  EmptyPanel,
  FormError,
  LoadingRows,
  headingClass,
  labelClass,
  panelClass,
  secondaryButtonClass,
  selectClass,
  inputClass,
  textButtonClass,
} from "../account/ui";
import {
  defaultStaffOrderFilters,
  filterOrders,
  hasActiveFilters,
  needsStaffDecision,
  optionsFromOrders,
  paymentMethodOptions,
  paymentStatusOptions,
  staffOrderStatuses,
  type StaffOrderFilters,
} from "./orderFilters";
import StaffOrderRow, { type StaffCancelOptions } from "./StaffOrderRow";
import { STAFF_ORDERS_FETCH_LIMIT } from "./useStaffOrders";

export const STAFF_ORDERS_PAGE_SIZE = 20;

export default function StaffOrdersPanel({
  orders,
  ordersLoaded,
  ordersError,
  couriers,
  couriersError,
  currency,
  formatPrice,
  onStatusChange,
  onCourierChange,
  onCancel,
}: {
  orders: ApiOrder[];
  ordersLoaded: boolean;
  ordersError: string;
  couriers: ApiCourier[] | null;
  couriersError: string;
  currency: Currency;
  formatPrice: (amount: number, currency: Currency) => string;
  onStatusChange: (orderId: number, status: ApiOrderStatus) => Promise<ApiOrder>;
  onCourierChange: (orderId: number, courierId: number | null) => Promise<ApiOrder>;
  onCancel: (orderId: number, options: StaffCancelOptions) => Promise<ApiOrder>;
}) {
  const ids = useId();
  const [filters, setFilters] = useState<StaffOrderFilters>(defaultStaffOrderFilters);
  const [visibleCount, setVisibleCount] = useState(STAFF_ORDERS_PAGE_SIZE);

  const filtered = useMemo(() => filterOrders(orders, filters), [orders, filters]);
  const options = useMemo(() => optionsFromOrders(orders), [orders]);
  const courierOptions: Array<[string, string]> = couriers
    ? couriers.map((courier) => [String(courier.id), courier.user_username || courier.user_email])
    : options.couriers;
  const visible = filtered.slice(0, visibleCount);
  const remaining = filtered.length - visible.length;
  const filtersActive = hasActiveFilters(filters);
  // Started orders whose payment was refunded or failed cannot move on until staff cancel them.
  const decisionCount = useMemo(() => orders.filter(needsStaffDecision).length, [orders]);

  function updateFilter<K extends keyof StaffOrderFilters>(key: K, value: StaffOrderFilters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
    setVisibleCount(STAFF_ORDERS_PAGE_SIZE);
  }

  function clearFilters() {
    setFilters(defaultStaffOrderFilters);
    setVisibleCount(STAFF_ORDERS_PAGE_SIZE);
  }

  const filterField = (key: string, label: string, control: ReactNode) => (
    <div key={key} className="min-w-0">
      <label htmlFor={`${ids}-${key}`} className={labelClass}>
        {label}
      </label>
      {control}
    </div>
  );

  return (
    <section aria-labelledby={`${ids}-title`} className={panelClass}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 id={`${ids}-title`} className={headingClass}>
            Delivery orders
          </h2>
          <p className="mt-1 text-sm text-stone">
            Card and online payments update on their own once the payment provider confirms them.
          </p>
        </div>
        <a
          href={`${API_BASE}/admin/orders/order/delivery-map/`}
          target="_blank"
          rel="noreferrer"
          className={textButtonClass}
        >
          Delivery map <span className="sr-only">(opens in a new tab)</span>
        </a>
      </div>

      <fieldset className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">Filter orders</legend>
        {filterField(
          "status",
          "Status",
          <select
            id={`${ids}-status`}
            value={filters.status}
            onChange={(event) =>
              updateFilter("status", event.target.value as StaffOrderFilters["status"])
            }
            className={selectClass}
          >
            <option value="all">All statuses</option>
            {staffOrderStatuses.map((status) => (
              <option key={status.id} value={status.id}>
                {status.label}
              </option>
            ))}
            <option value="cancelled">Cancelled</option>
          </select>,
        )}
        {filterField(
          "payment-method",
          "Payment method",
          <select
            id={`${ids}-payment-method`}
            value={filters.paymentMethod}
            onChange={(event) =>
              updateFilter(
                "paymentMethod",
                event.target.value as StaffOrderFilters["paymentMethod"],
              )
            }
            className={selectClass}
          >
            <option value="all">All methods</option>
            {paymentMethodOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "payment-status",
          "Payment status",
          <select
            id={`${ids}-payment-status`}
            value={filters.paymentStatus}
            onChange={(event) =>
              updateFilter(
                "paymentStatus",
                event.target.value as StaffOrderFilters["paymentStatus"],
              )
            }
            className={selectClass}
          >
            <option value="all">All payment statuses</option>
            {paymentStatusOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "date",
          "Delivery date",
          <input
            id={`${ids}-date`}
            type="date"
            value={filters.date}
            onChange={(event) => updateFilter("date", event.target.value)}
            className={inputClass}
          />,
        )}
        {filterField(
          "zone",
          "Delivery zone",
          <select
            id={`${ids}-zone`}
            value={filters.zone}
            onChange={(event) => updateFilter("zone", event.target.value)}
            className={selectClass}
          >
            <option value="all">All zones</option>
            <option value="none">No zone</option>
            {options.zones.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "city",
          "City",
          <select
            id={`${ids}-city`}
            value={filters.city}
            onChange={(event) => updateFilter("city", event.target.value)}
            className={selectClass}
          >
            <option value="all">All cities</option>
            <option value="none">No city</option>
            {options.cities.map(([slug, name]) => (
              <option key={slug} value={slug}>
                {name}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "courier",
          "Courier",
          <select
            id={`${ids}-courier`}
            value={filters.courier}
            onChange={(event) => updateFilter("courier", event.target.value)}
            className={selectClass}
          >
            <option value="all">All couriers</option>
            <option value="none">No courier</option>
            {courierOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>,
        )}
        <label className="flex min-h-11 items-center gap-2 self-end text-sm text-ink">
          <input
            type="checkbox"
            checked={filters.needsDecision}
            onChange={(event) => updateFilter("needsDecision", event.target.checked)}
            className="size-4 accent-pine"
          />
          Needs a decision
        </label>
        <div className="flex items-end">
          <button
            type="button"
            onClick={clearFilters}
            disabled={!filtersActive}
            className={`${secondaryButtonClass} w-full`}
          >
            Clear filters
          </button>
        </div>
      </fieldset>

      {decisionCount > 0 && !filters.needsDecision && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line bg-paper px-4 py-3">
          <p className="text-sm text-ink">
            {decisionCount === 1
              ? "1 order was refunded or not paid after it was started and needs a decision."
              : `${decisionCount} orders were refunded or not paid after they were started and need a decision.`}
          </p>
          <button
            type="button"
            onClick={() => updateFilter("needsDecision", true)}
            className={secondaryButtonClass}
          >
            Show {decisionCount === 1 ? "it" : "them"}
          </button>
        </div>
      )}

      <FormError message={ordersError} className="mt-4" />
      {couriersError && (
        <p className="mt-3 text-sm text-stone" role="status">
          {couriersError}
        </p>
      )}

      <p className="mt-5 text-sm text-stone" aria-live="polite">
        {ordersLoaded && filtered.length > 0
          ? `Showing ${visible.length} of ${filtered.length} ${filtersActive ? "matching " : ""}${
              filtered.length === 1 ? "order" : "orders"
            }.`
          : ""}
      </p>

      {!ordersLoaded && !ordersError && <LoadingRows label="Loading delivery orders" />}

      {ordersLoaded && filtered.length === 0 && (
        <EmptyPanel
          title={filtersActive ? "No orders match these filters" : "No orders yet"}
          text={
            filtersActive
              ? "Try a different status, date or courier."
              : "New orders appear here as customers check out."
          }
          action={
            filtersActive ? (
              <button type="button" onClick={clearFilters} className={secondaryButtonClass}>
                Clear filters
              </button>
            ) : undefined
          }
        />
      )}

      {visible.length > 0 && (
        <ol className="mt-3 divide-y divide-line border-t border-line">
          {visible.map((order) => (
            <StaffOrderRow
              key={order.id}
              order={order}
              couriers={couriers}
              currency={currency}
              formatPrice={formatPrice}
              onStatusChange={onStatusChange}
              onCourierChange={onCourierChange}
              onCancel={onCancel}
            />
          ))}
        </ol>
      )}

      {remaining > 0 && (
        <div className="mt-4 border-t border-line pt-4">
          <button
            type="button"
            onClick={() => setVisibleCount((count) => count + STAFF_ORDERS_PAGE_SIZE)}
            className={secondaryButtonClass}
          >
            Show {Math.min(remaining, STAFF_ORDERS_PAGE_SIZE)} more{" "}
            {Math.min(remaining, STAFF_ORDERS_PAGE_SIZE) === 1 ? "order" : "orders"}
          </button>
        </div>
      )}

      {orders.length >= STAFF_ORDERS_FETCH_LIMIT && (
        <p className="mt-4 text-sm text-stone">
          Only the {STAFF_ORDERS_FETCH_LIMIT} most recent orders load here. Find older orders on the{" "}
          <a
            href={`${API_BASE}/admin/orders/order/`}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-pine underline-offset-4 hover:underline"
          >
            admin site <span className="sr-only">(opens in a new tab)</span>
          </a>
          .
        </p>
      )}
    </section>
  );
}
