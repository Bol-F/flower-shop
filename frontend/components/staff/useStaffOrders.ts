"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  apiErrorMessage,
  fetchAdminDashboard,
  fetchCouriers,
  fetchOrders,
  type ApiAdminDashboard,
  type ApiCourier,
  type ApiOrder,
} from "@/lib/api";

export const STAFF_ORDERS_POLL_MS = 15000;

/** The newest-orders page size the order list endpoint returns at most. */
export const STAFF_ORDERS_FETCH_LIMIT = 100;

function panelError(error: unknown, forbidden: string, fallback: string) {
  if (error instanceof ApiError && error.status === 403) return forbidden;
  return apiErrorMessage(error, fallback);
}

export interface StaffOrdersState {
  orders: ApiOrder[];
  ordersLoaded: boolean;
  ordersError: string;
  dashboard: ApiAdminDashboard | null;
  dashboardError: string;
  /** null until loaded, or when this account may not list couriers. */
  couriers: ApiCourier[] | null;
  couriersError: string;
  loading: boolean;
}

const initialState: StaffOrdersState = {
  orders: [],
  ordersLoaded: false,
  ordersError: "",
  dashboard: null,
  dashboardError: "",
  couriers: null,
  couriersError: "",
  loading: true,
};

/**
 * Orders, dashboard and couriers for the staff workspace. Each is loaded and
 * reported on its own, so a permission gap in one panel never hides the
 * others. Poll results that overlap an order change are dropped, so a slow
 * poll cannot undo a status the staff member just set.
 */
export function useStaffOrders(enabled: boolean) {
  const [state, setState] = useState<StaffOrdersState>(initialState);
  const activeRef = useRef(false);
  const loadVersion = useRef(0);
  const mutationVersion = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadVersion.current;
    const mutationAtStart = mutationVersion.current;
    const [orders, dashboard, couriers] = await Promise.allSettled([
      fetchOrders(),
      fetchAdminDashboard(),
      fetchCouriers(),
    ]);
    if (!activeRef.current || requestId !== loadVersion.current) return;
    // An order changed while this request was in flight: its snapshot may predate the change.
    const overlapped = mutationVersion.current !== mutationAtStart;

    setState((current) => {
      const next = { ...current, loading: false };
      if (orders.status === "fulfilled") {
        if (!overlapped || !current.ordersLoaded) next.orders = orders.value;
        next.ordersLoaded = true;
        next.ordersError = "";
      } else {
        next.ordersError = panelError(
          orders.reason,
          "Your staff account can't view orders.",
          "We couldn't load orders. We'll keep trying.",
        );
      }
      if (dashboard.status === "fulfilled") {
        if (!overlapped || !current.dashboard) next.dashboard = dashboard.value;
        next.dashboardError = "";
      } else {
        next.dashboardError = panelError(
          dashboard.reason,
          "Your staff account doesn't include the sales dashboard.",
          "We couldn't load dashboard figures. We'll keep trying.",
        );
      }
      if (couriers.status === "fulfilled") {
        next.couriers = couriers.value;
        next.couriersError = "";
      } else {
        const forbidden = couriers.reason instanceof ApiError && couriers.reason.status === 403;
        // Keep a list loaded earlier through a temporary outage, but not past a 403.
        if (forbidden) next.couriers = null;
        next.couriersError = panelError(
          couriers.reason,
          "Your staff account can't view couriers, so couriers can't be assigned here.",
          "We couldn't load couriers. We'll keep trying.",
        );
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    activeRef.current = true;
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, STAFF_ORDERS_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      activeRef.current = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, load]);

  /** Runs an order change and applies the server's copy of the order. */
  const mutateOrder = useCallback(async (change: () => Promise<ApiOrder>) => {
    mutationVersion.current += 1;
    try {
      const updated = await change();
      if (activeRef.current) {
        setState((current) => ({
          ...current,
          orders: current.orders.map((order) => (order.id === updated.id ? updated : order)),
        }));
      }
      return updated;
    } finally {
      mutationVersion.current += 1;
    }
  }, []);

  return { ...state, reload: load, mutateOrder };
}
