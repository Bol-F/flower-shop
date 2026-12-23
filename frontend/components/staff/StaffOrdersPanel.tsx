"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { API_BASE, type ApiCourier, type ApiOrder, type ApiOrderStatus } from "@/lib/api";
import { fill } from "@/lib/i18n";
import type { Currency } from "@/lib/types";
import {
  EmptyPanel,
  FormError,
  LoadingRows,
  headingClass,
  inputClass,
  labelClass,
  panelClass,
  secondaryButtonClass,
  selectClass,
  textButtonClass,
} from "../account/ui";
import {
  STAFF_ORDER_PAGE_SIZES,
  defaultStaffOrderFilters,
  hasActiveFilters,
  isStaffOrderPageSize,
  needsStaffDecision,
  paymentMethodOptions,
  paymentStatusOptions,
  staffOrderStatuses,
  type FilterOption,
  type StaffOrderFilterOptions,
  type StaffOrderFilters,
  type StaffOrderPageSize,
} from "./orderFilters";
import StaffOrderRow, { type StaffCancelOptions } from "./StaffOrderRow";
import { plural, useStaffText } from "./staffCopy";

/** Unavailable but still focusable, so focus is not lost when a control turns off. */
const unavailableButtonClass = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

/** The admin list of refunded orders, and started orders whose payment failed. */
const NEEDS_DECISION_URL = `${API_BASE}/admin/orders/order/?attention=refund`;

/** A link or button inside a sentence. */
const inlineActionClass = "font-semibold text-pine underline-offset-4 hover:underline";

/**
 * Keeps the chosen value in its menu even when no loaded list names it. Without
 * a `label` the menu names it by its id.
 */
function withSelected(options: FilterOption[], value: string, label = ""): FilterOption[] {
  if (value === "all" || value === "none" || options.some(([id]) => id === value)) return options;
  return [...options, [value, label]];
}

export default function StaffOrdersPanel({
  orders,
  ordersLoaded,
  ordersCount,
  ordersError,
  filters,
  page,
  pageSize,
  filterOptions,
  onFiltersChange,
  onPageChange,
  onPageSizeChange,
  couriers,
  couriersError,
  currency,
  formatPrice,
  onStatusChange,
  onCourierChange,
  onCancel,
}: {
  /** The page on screen; empty until it loads. */
  orders: ApiOrder[];
  ordersLoaded: boolean;
  /** The server's count for the current filters, or null while unknown. */
  ordersCount: number | null;
  ordersError: string;
  filters: StaffOrderFilters;
  page: number;
  pageSize: StaffOrderPageSize;
  filterOptions: StaffOrderFilterOptions;
  onFiltersChange: (filters: StaffOrderFilters) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: StaffOrderPageSize) => void;
  couriers: ApiCourier[] | null;
  couriersError: string;
  currency: Currency;
  formatPrice: (amount: number, currency: Currency) => string;
  onStatusChange: (orderId: number, status: ApiOrderStatus) => Promise<ApiOrder>;
  onCourierChange: (orderId: number, courierId: number | null) => Promise<ApiOrder>;
  onCancel: (orderId: number, options: StaffCancelOptions) => Promise<ApiOrder>;
}) {
  const ids = useId();
  const { language, t } = useStaffText();
  const text = t.orders;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const pagerRef = useRef<HTMLElement>(null);
  const needsDecisionRef = useRef<HTMLInputElement>(null);
  /** The page staff turned to, so focus can follow them there once it loads. */
  const focusNewPage = useRef<number | null>(null);
  /** Set when the notice turns the needs-decision filter on, so focus can move to it. */
  const focusNeedsDecision = useRef(false);
  /** The ids of the orders on screen, in order, as last rendered. */
  const shownIds = useRef<number[]>([]);
  /** Where an order that left the page while it held focus was listed. */
  const removedWithFocusAt = useRef<number | null>(null);

  const onRowRemovedWithFocus = useCallback((orderId: number) => {
    removedWithFocusAt.current = Math.max(0, shownIds.current.indexOf(orderId));
  }, []);

  // An order holding focus left the page (a refresh found it no longer matches
  // the filters, say): focus moves to the order now in its place, or to the
  // panel title when none is left, instead of falling back to the page.
  useLayoutEffect(() => {
    const removedAt = removedWithFocusAt.current;
    removedWithFocusAt.current = null;
    shownIds.current = orders.map((order) => order.id);
    if (removedAt === null) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const headings = listRef.current?.querySelectorAll<HTMLElement>("h3[tabindex='-1']");
    const next = headings?.length ? headings[Math.min(removedAt, headings.length - 1)] : null;
    (next ?? titleRef.current)?.focus();
  });

  const filtersActive = hasActiveFilters(filters);
  const totalPages = ordersCount === null ? null : Math.max(1, Math.ceil(ordersCount / pageSize));
  const firstShown = (page - 1) * pageSize + 1;
  const lastShown = firstShown + orders.length - 1;
  const showPager = ordersCount !== null && (ordersCount > STAFF_ORDER_PAGE_SIZES[0] || page > 1);
  const atFirstPage = page <= 1;
  const atLastPage = totalPages === null || page >= totalPages;
  // Refunded orders, and started orders whose payment failed, wait for staff to cancel them.
  const decisionCount = orders.filter(needsStaffDecision).length;

  const zoneOptions = withSelected(filterOptions.zones, filters.zone);
  const cityOptions = withSelected(filterOptions.cities, filters.city, filters.city);
  const courierOptions = withSelected(filterOptions.couriers, filters.courier);

  let summary = "";
  if (ordersLoaded && ordersCount !== null && orders.length > 0) {
    summary =
      orders.length >= ordersCount
        ? plural(language, ordersCount, filtersActive ? text.summaryMatching : text.summaryAll)
        : plural(
            language,
            ordersCount,
            filtersActive ? text.summaryRangeMatching : text.summaryRange,
            { first: firstShown, last: lastShown },
          );
  }

  useEffect(() => {
    // Only for the page staff turned to. An effect still pending from the page
    // on screen when they clicked runs with that old page, and must neither move
    // focus into a list about to be replaced nor use up the request.
    if (focusNewPage.current === null || focusNewPage.current !== page) return;
    if (ordersError) {
      focusNewPage.current = null;
      return;
    }
    if (!ordersLoaded) return;
    focusNewPage.current = null;
    // Move to the first order of the new page, unless focus has gone somewhere else meanwhile.
    if (!pagerRef.current?.contains(document.activeElement)) return;
    listRef.current?.querySelector<HTMLElement>("h3[tabindex='-1']")?.focus();
  }, [ordersLoaded, ordersError, orders, page]);

  // The notice's button leaves the page with the list it belongs to: focus goes
  // to the checkbox it ticked, once it shows as ticked.
  useLayoutEffect(() => {
    if (!focusNeedsDecision.current || !filters.needsDecision) return;
    focusNeedsDecision.current = false;
    needsDecisionRef.current?.focus();
  }, [filters.needsDecision]);

  function changeFilters(next: StaffOrderFilters) {
    // New filters start again from the first page: a page turn still loading is dropped.
    focusNewPage.current = null;
    onFiltersChange(next);
  }

  function updateFilter<K extends keyof StaffOrderFilters>(key: K, value: StaffOrderFilters[K]) {
    changeFilters({ ...filters, [key]: value });
  }

  function showOrdersNeedingDecision() {
    focusNeedsDecision.current = true;
    updateFilter("needsDecision", true);
  }

  function clearFilters() {
    if (filtersActive) changeFilters(defaultStaffOrderFilters);
  }

  function clearFiltersFromEmptyPanel() {
    clearFilters();
    // The empty panel, and this button with it, leaves while the unfiltered list
    // loads; keep keyboard focus in the orders panel instead of the page body.
    titleRef.current?.focus();
  }

  function goToPage(next: number) {
    if (next === page || next < 1 || totalPages === null || next > totalPages) return;
    focusNewPage.current = next;
    onPageChange(next);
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
    <section
      id="staff-orders"
      tabIndex={-1}
      aria-labelledby={`${ids}-title`}
      className={`${panelClass} scroll-mt-24`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2
            ref={titleRef}
            id={`${ids}-title`}
            tabIndex={-1}
            className={`${headingClass} focus:outline-none`}
          >
            {text.title}
          </h2>
          <p className="mt-1 text-sm text-stone">{text.intro}</p>
        </div>
        <div className="flex flex-wrap gap-x-6">
          <a href={NEEDS_DECISION_URL} target="_blank" rel="noreferrer" className={textButtonClass}>
            {text.needsDecisionLink} <span className="sr-only">{t.common.newTab}</span>
          </a>
          <a
            href={`${API_BASE}/admin/orders/order/delivery-map/`}
            target="_blank"
            rel="noreferrer"
            className={textButtonClass}
          >
            {text.deliveryMap} <span className="sr-only">{t.common.newTab}</span>
          </a>
        </div>
      </div>

      <fieldset className="mt-5 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">{text.filterLegend}</legend>
        <div className="sm:col-span-2 lg:col-span-4">
          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-ink">
            <input
              ref={needsDecisionRef}
              type="checkbox"
              checked={filters.needsDecision}
              onChange={(event) => updateFilter("needsDecision", event.target.checked)}
              className="size-5 shrink-0 accent-pine"
            />
            {text.needsDecisionOnly}
          </label>
        </div>
        {filterField(
          "status",
          text.status,
          <select
            id={`${ids}-status`}
            value={filters.status}
            onChange={(event) =>
              updateFilter("status", event.target.value as StaffOrderFilters["status"])
            }
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allStatuses}</option>
            {staffOrderStatuses.map((status) => (
              <option key={status} value={status}>
                {t.orderStatus[status]}
              </option>
            ))}
            <option value="cancelled">{t.orderStatus.cancelled}</option>
          </select>,
        )}
        {filterField(
          "payment-method",
          text.paymentMethod,
          <select
            id={`${ids}-payment-method`}
            value={filters.paymentMethod}
            onChange={(event) =>
              updateFilter(
                "paymentMethod",
                event.target.value as StaffOrderFilters["paymentMethod"],
              )
            }
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allMethods}</option>
            {paymentMethodOptions.map((method) => (
              <option key={method} value={method}>
                {t.paymentMethod[method]}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "payment-status",
          text.paymentStatus,
          <select
            id={`${ids}-payment-status`}
            value={filters.paymentStatus}
            onChange={(event) =>
              updateFilter(
                "paymentStatus",
                event.target.value as StaffOrderFilters["paymentStatus"],
              )
            }
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allPaymentStatuses}</option>
            {paymentStatusOptions.map((status) => (
              <option key={status} value={status}>
                {t.paymentStatus[status]}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "date",
          text.deliveryDate,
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
          text.zone,
          <select
            id={`${ids}-zone`}
            value={filters.zone}
            onChange={(event) => updateFilter("zone", event.target.value)}
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allZones}</option>
            <option value="none">{t.common.noZone}</option>
            {zoneOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name || fill(t.common.zoneNumber, { id })}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "city",
          text.city,
          <select
            id={`${ids}-city`}
            value={filters.city}
            onChange={(event) => updateFilter("city", event.target.value)}
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allCities}</option>
            <option value="none">{t.common.noCity}</option>
            {cityOptions.map(([slug, name]) => (
              <option key={slug} value={slug}>
                {name}
              </option>
            ))}
          </select>,
        )}
        {filterField(
          "courier",
          text.courier,
          <select
            id={`${ids}-courier`}
            value={filters.courier}
            onChange={(event) => updateFilter("courier", event.target.value)}
            className={`form-picker ${selectClass}`}
          >
            <option value="all">{text.allCouriers}</option>
            <option value="none">{t.common.noCourier}</option>
            {courierOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name || fill(t.common.courierNumber, { id })}
              </option>
            ))}
          </select>,
        )}
        <div className="flex items-end">
          <button
            type="button"
            onClick={clearFilters}
            aria-disabled={!filtersActive || undefined}
            className={`${secondaryButtonClass} ${unavailableButtonClass} w-full`}
          >
            {text.clearFilters}
          </button>
        </div>
      </fieldset>

      {decisionCount > 0 && (
        <p className="mt-4 rounded-sm border border-line bg-paper px-4 py-3 text-sm text-ink">
          {plural(language, decisionCount, text.decisionNotice)}{" "}
          {filters.needsDecision ? null : (
            <>
              <button
                type="button"
                onClick={showOrdersNeedingDecision}
                className={inlineActionClass}
              >
                {text.showDecisions}
              </button>{" "}
              {text.or}{" "}
            </>
          )}
          <a
            href={NEEDS_DECISION_URL}
            target="_blank"
            rel="noreferrer"
            className={inlineActionClass}
          >
            {filters.needsDecision ? text.openInAdmin : text.openInAdminInline}{" "}
            <span className="sr-only">{t.common.newTab}</span>
          </a>
        </p>
      )}

      <FormError message={ordersError} className="mt-4" />
      {couriersError && (
        <p className="mt-3 text-sm text-stone" role="status">
          {couriersError}
        </p>
      )}

      <p className="mt-5 text-sm text-stone" aria-live="polite">
        {summary}
      </p>

      {!ordersLoaded && !ordersError && <LoadingRows label={text.loading} />}

      {ordersLoaded && orders.length === 0 && (
        <EmptyPanel
          title={filtersActive ? text.emptyFilteredTitle : text.emptyTitle}
          text={filtersActive ? text.emptyFilteredText : text.emptyText}
          action={
            filtersActive ? (
              <button
                type="button"
                onClick={clearFiltersFromEmptyPanel}
                className={secondaryButtonClass}
              >
                {text.clearFilters}
              </button>
            ) : undefined
          }
        />
      )}

      {ordersLoaded && orders.length > 0 && (
        <ol ref={listRef} className="mt-3 divide-y divide-line border-t border-line">
          {orders.map((order) => (
            <StaffOrderRow
              key={order.id}
              order={order}
              couriers={couriers}
              currency={currency}
              formatPrice={formatPrice}
              onStatusChange={onStatusChange}
              onCourierChange={onCourierChange}
              onCancel={onCancel}
              onRemovedWithFocus={onRowRemovedWithFocus}
            />
          ))}
        </ol>
      )}

      {showPager && totalPages !== null && (
        <nav
          ref={pagerRef}
          aria-label={text.pagesLabel}
          className="mt-4 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => goToPage(page - 1)}
              aria-disabled={atFirstPage || undefined}
              className={`${secondaryButtonClass} ${unavailableButtonClass}`}
            >
              {text.previousPage}
            </button>
            <p className="px-2 text-sm text-ink">
              {fill(text.pageOf, { page, total: totalPages })}
            </p>
            <button
              type="button"
              onClick={() => goToPage(page + 1)}
              aria-disabled={atLastPage || undefined}
              className={`${secondaryButtonClass} ${unavailableButtonClass}`}
            >
              {text.nextPage}
            </button>
          </div>
          <div className="w-full sm:w-44">
            <label htmlFor={`${ids}-page-size`} className={labelClass}>
              {text.perPage}
            </label>
            <select
              id={`${ids}-page-size`}
              value={pageSize}
              onChange={(event) => {
                const size = Number(event.target.value);
                if (!isStaffOrderPageSize(size)) return;
                // Focus stays on this menu, even if a page turn is still loading.
                focusNewPage.current = null;
                onPageSizeChange(size);
              }}
              className={`form-picker ${selectClass}`}
            >
              {STAFF_ORDER_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div>
        </nav>
      )}
    </section>
  );
}
