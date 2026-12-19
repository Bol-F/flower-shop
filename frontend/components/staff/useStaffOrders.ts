"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  fetchAdminDashboard,
  fetchCities,
  fetchCouriers,
  fetchDeliveryZones,
  fetchStaffOrders,
  type ApiAdminDashboard,
  type ApiCourier,
  type ApiOrder,
  type Paged,
} from "@/lib/api";
import type { Language } from "@/lib/types";
import {
  STAFF_ORDER_PAGE_SIZES,
  defaultStaffOrderFilters,
  emptyFilterOptions,
  mergeFilterOptions,
  optionsFromOrders,
  sameStaffOrderFilters,
  staffOrderFilterQuery,
  zoneLabel,
  type FilterOption,
  type StaffOrderFilterOptions,
  type StaffOrderFilters,
  type StaffOrderPageSize,
} from "./orderFilters";
import {
  staffErrorMessage,
  staffMessageText,
  type StaffMessage,
  type StaffMessageKey,
} from "./staffCopy";

export const STAFF_ORDERS_POLL_MS = 15000;

/**
 * How long an orders request may stay unanswered before a poll gives up on it
 * and asks again: room for a slow answer, but a request that never settles
 * cannot hold back the refreshes after it.
 */
export const STAFF_ORDERS_STALLED_MS = 2 * STAFF_ORDERS_POLL_MS;

const ORDERS_RETRY_MESSAGE: StaffMessage = { key: "ordersRetry" };

function panelError(
  error: unknown,
  forbidden: StaffMessageKey,
  fallback: StaffMessageKey,
): StaffMessage {
  if (error instanceof ApiError && error.status === 403) return { key: forbidden };
  return staffErrorMessage(error, { key: fallback });
}

/** Which orders the panel asks the server for. */
export interface StaffOrderView {
  filters: StaffOrderFilters;
  page: number;
  pageSize: StaffOrderPageSize;
}

const initialView: StaffOrderView = {
  filters: defaultStaffOrderFilters,
  page: 1,
  pageSize: STAFF_ORDER_PAGE_SIZES[0],
};

/** Identifies the filters alone, and the exact page, so answers can be matched to them. */
function viewKeys(view: StaffOrderView) {
  const filtersKey = JSON.stringify(staffOrderFilterQuery(view.filters));
  return { filtersKey, key: `${filtersKey}|${view.page}|${view.pageSize}` };
}

/** One page of orders and the server's count, tagged with the query it answers. */
interface OrdersPage {
  key: string;
  filtersKey: string;
  results: ApiOrder[];
  count: number;
}

interface PanelsState {
  dashboard: ApiAdminDashboard | null;
  dashboardError: StaffMessage | null;
  /** null until loaded, or when this account may not list couriers. */
  couriers: ApiCourier[] | null;
  couriersError: StaffMessage | null;
}

const initialPanels: PanelsState = {
  dashboard: null,
  dashboardError: null,
  couriers: null,
  couriersError: null,
};

/**
 * Runs `tick` straight away, then every STAFF_ORDERS_POLL_MS while the tab is
 * visible. Polling stops while the tab is hidden and catches up when it is
 * shown again. Returns the cleanup.
 */
function pollWhileVisible(tick: () => void) {
  let timer: number | undefined;
  const stop = () => {
    window.clearInterval(timer);
    timer = undefined;
  };
  const start = () => {
    stop();
    timer = window.setInterval(tick, STAFF_ORDERS_POLL_MS);
  };
  const first = window.setTimeout(tick, 0);
  if (document.visibilityState !== "hidden") start();
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      stop();
    } else {
      tick();
      start();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    window.clearTimeout(first);
    stop();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

/**
 * Orders, dashboard and couriers for the staff workspace. Each is loaded and
 * reported on its own, so a permission gap in one panel never hides the
 * others.
 *
 * Orders are filtered, paged and counted on the server. Only the newest
 * request's answer is shown, so a slow answer for an earlier page or filter
 * never replaces a later one. Polling refreshes the page on screen; it does not
 * race a request that is still loading, unless that request has gone
 * unanswered for STAFF_ORDERS_STALLED_MS. An answer that overlapped an order
 * change may predate it: it is not applied over the same page, and the page is
 * fetched again once the change has finished.
 *
 * Messages are kept by key and returned as text in `language`, so one already
 * on screen follows a language switch.
 */
export function useStaffOrders(enabled: boolean, language: Language) {
  const [view, setView] = useState<StaffOrderView>(initialView);
  const [ordersPage, setOrdersPage] = useState<OrdersPage | null>(null);
  const [ordersError, setOrdersError] = useState<{ key: string; message: StaffMessage } | null>(
    null,
  );
  const [panels, setPanels] = useState<PanelsState>(initialPanels);
  const [listedOptions, setListedOptions] = useState<{
    zones: FilterOption[];
    cities: FilterOption[];
  }>({ zones: [], cities: [] });
  const [seenOptions, setSeenOptions] = useState<StaffOrderFilterOptions>(emptyFilterOptions);

  const { key, filtersKey } = useMemo(() => viewKeys(view), [view]);
  const query = useMemo(
    () => ({ ...staffOrderFilterQuery(view.filters), page: view.page, page_size: view.pageSize }),
    [view],
  );

  const ordersRequest = useRef(0);
  /** The query of the newest orders request, and when it started, while it is in flight. */
  const ordersInFlight = useRef<{ key: string; startedAt: number } | null>(null);
  const refreshOrders = useRef<(() => void) | null>(null);
  const refreshPanels = useRef<(() => void) | null>(null);
  const refreshAfterChanges = useRef(false);
  const mutationVersion = useRef(0);
  const mutationsInFlight = useRef(0);
  const panelsRequest = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const load = async () => {
      const inFlight = ordersInFlight.current;
      if (inFlight?.key === key) {
        // Wall-clock time, so a request left open while the computer slept counts as stalled.
        const age = Date.now() - inFlight.startedAt;
        // A poll while this page is still loading would only race the request already out.
        if (age >= 0 && age < STAFF_ORDERS_STALLED_MS) return;
        // That request has stalled: it counts as failed, and its late answer is ignored.
        if (age >= STAFF_ORDERS_STALLED_MS) setOrdersError({ key, message: ORDERS_RETRY_MESSAGE });
      }
      const requestId = ++ordersRequest.current;
      ordersInFlight.current = { key, startedAt: Date.now() };
      const mutationAtStart = mutationVersion.current;
      let page: Paged<ApiOrder>;
      try {
        page = await fetchStaffOrders(query);
      } catch (error) {
        if (requestId !== ordersRequest.current) return;
        ordersInFlight.current = null;
        if (error instanceof ApiError && error.status === 404 && query.page > 1) {
          // The page no longer exists (orders left these filters): step back a page.
          setView((current) =>
            viewKeys(current).key === key ? { ...current, page: current.page - 1 } : current,
          );
          return;
        }
        setOrdersError({
          key,
          message: panelError(error, "ordersForbidden", "ordersRetry"),
        });
        return;
      }
      // An answer for an earlier page or filters, or a superseded poll.
      if (requestId !== ordersRequest.current) return;
      ordersInFlight.current = null;

      // An order changed while this request was in flight: its copy may predate the change.
      const overlapped = mutationVersion.current !== mutationAtStart;
      if (overlapped) {
        if (mutationsInFlight.current > 0) refreshAfterChanges.current = true;
        else refreshOrders.current?.();
      }
      setOrdersPage((current) =>
        overlapped && current?.key === key
          ? current
          : { key, filtersKey, results: page.results, count: page.count },
      );
      setOrdersError(null);
      const seen = optionsFromOrders(page.results);
      setSeenOptions((current) => ({
        zones: mergeFilterOptions(current.zones, seen.zones),
        cities: mergeFilterOptions(current.cities, seen.cities),
        couriers: mergeFilterOptions(current.couriers, seen.couriers),
      }));
    };

    refreshOrders.current = () => void load();
    const stopPolling = pollWhileVisible(() => void load());
    return () => {
      stopPolling();
      refreshOrders.current = null;
      // Whatever is still in flight answers a query that is no longer on screen.
      ordersRequest.current += 1;
      ordersInFlight.current = null;
    };
  }, [enabled, key, filtersKey, query]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;

    const loadPanels = async () => {
      const requestId = ++panelsRequest.current;
      const mutationAtStart = mutationVersion.current;
      const [dashboard, couriers] = await Promise.allSettled([
        fetchAdminDashboard(),
        fetchCouriers(),
      ]);
      if (!active || requestId !== panelsRequest.current) return;
      // Figures from before an order change are not applied over newer ones.
      const overlapped = mutationVersion.current !== mutationAtStart;

      setPanels((current) => {
        const next = { ...current };
        if (dashboard.status === "fulfilled") {
          if (!overlapped || !current.dashboard) next.dashboard = dashboard.value;
          next.dashboardError = null;
        } else {
          next.dashboardError = panelError(
            dashboard.reason,
            "dashboardForbidden",
            "dashboardRetry",
          );
        }
        if (couriers.status === "fulfilled") {
          next.couriers = couriers.value;
          next.couriersError = null;
        } else {
          const forbidden = couriers.reason instanceof ApiError && couriers.reason.status === 403;
          // Keep a list loaded earlier through a temporary outage, but not past a 403.
          if (forbidden) next.couriers = null;
          next.couriersError = panelError(couriers.reason, "couriersForbidden", "couriersRetry");
        }
        return next;
      });
    };

    // Every active city and zone for the filter menus, not only those on the page shown.
    const lists = {
      cities: { loaded: false, loading: false },
      zones: { loaded: false, loading: false },
    };
    const loadList = async (name: keyof typeof lists) => {
      const list = lists[name];
      if (list.loaded || list.loading) return;
      list.loading = true;
      try {
        const options: FilterOption[] =
          name === "cities"
            ? (await fetchCities()).map((city) => [city.slug, city.name])
            : (await fetchDeliveryZones()).map((zone) => [String(zone.id), zoneLabel(zone)]);
        if (!active) return;
        list.loaded = true;
        setListedOptions((current) => ({ ...current, [name]: options }));
      } catch {
        // Tried again on the next poll; meanwhile the menus offer what the orders name.
      } finally {
        list.loading = false;
      }
    };

    refreshPanels.current = () => void loadPanels();
    const stopPolling = pollWhileVisible(() => {
      void loadPanels();
      void loadList("cities");
      void loadList("zones");
    });
    return () => {
      active = false;
      refreshPanels.current = null;
      stopPolling();
    };
  }, [enabled]);

  // Time slots and the status timeline come worded by the server in the
  // language of the request. After a language switch, fetch the page and the
  // panels again instead of showing the old wording until the next poll. The
  // store sends the new language from a layout effect, before this one runs.
  const languageShown = useRef(language);
  useEffect(() => {
    if (languageShown.current === language) return;
    languageShown.current = language;
    // Supersede a request for this page in the previous language. The new
    // request gets its own id, so a late response cannot replace its result.
    ordersInFlight.current = null;
    refreshOrders.current?.();
    refreshPanels.current?.();
  }, [language]);

  /**
   * Runs an order change and applies the server's copy of the order at once.
   * Once no change is left in flight, the page is fetched again, so the
   * server's filters and count apply to the changed order too.
   */
  const mutateOrder = useCallback(async (change: () => Promise<ApiOrder>) => {
    mutationVersion.current += 1;
    mutationsInFlight.current += 1;
    try {
      const updated = await change();
      refreshAfterChanges.current = true;
      setOrdersPage(
        (current) =>
          current && {
            ...current,
            results: current.results.map((order) => (order.id === updated.id ? updated : order)),
          },
      );
      return updated;
    } finally {
      mutationVersion.current += 1;
      mutationsInFlight.current -= 1;
      if (mutationsInFlight.current === 0 && refreshAfterChanges.current) {
        refreshAfterChanges.current = false;
        refreshOrders.current?.();
      }
    }
  }, []);

  /** New filters always start again from the first page. */
  const setFilters = useCallback((filters: StaffOrderFilters) => {
    setView((current) =>
      current.page === 1 && sameStaffOrderFilters(current.filters, filters)
        ? current
        : { ...current, filters, page: 1 },
    );
  }, []);

  const setPage = useCallback((page: number) => {
    if (!Number.isInteger(page) || page < 1) return;
    setView((current) => (current.page === page ? current : { ...current, page }));
  }, []);

  /** Keeps the first order on screen in view when the page size changes. */
  const setPageSize = useCallback((pageSize: StaffOrderPageSize) => {
    setView((current) =>
      current.pageSize === pageSize
        ? current
        : {
            ...current,
            pageSize,
            page: Math.floor(((current.page - 1) * current.pageSize) / pageSize) + 1,
          },
    );
  }, []);

  const filterOptions = useMemo<StaffOrderFilterOptions>(
    () => ({
      zones: mergeFilterOptions(listedOptions.zones, seenOptions.zones),
      cities: mergeFilterOptions(listedOptions.cities, seenOptions.cities),
      couriers: mergeFilterOptions(
        (panels.couriers ?? []).map((courier) => [
          String(courier.id),
          courier.user_username || courier.user_email,
        ]),
        seenOptions.couriers,
      ),
    }),
    [listedOptions, seenOptions, panels.couriers],
  );

  const shown = ordersPage?.key === key ? ordersPage : null;
  return {
    ...panels,
    dashboardError: staffMessageText(panels.dashboardError, language),
    couriersError: staffMessageText(panels.couriersError, language),
    view,
    /** The page on screen, once it has loaded. */
    orders: shown?.results ?? [],
    ordersLoaded: shown !== null,
    /** The server's count for these filters, kept while another page of them loads. */
    ordersCount: ordersPage?.filtersKey === filtersKey ? ordersPage.count : null,
    ordersError: ordersError?.key === key ? staffMessageText(ordersError.message, language) : "",
    filterOptions,
    setFilters,
    setPage,
    setPageSize,
    mutateOrder,
  };
}
