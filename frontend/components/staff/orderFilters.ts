import type { ApiOrder, ApiOrderStatus, ApiPaymentMethod, ApiPaymentStatus } from "@/lib/api";

export interface StaffOrderFilters {
  status: ApiOrderStatus | "all";
  paymentMethod: ApiPaymentMethod | "all";
  paymentStatus: ApiPaymentStatus | "all";
  /** Zone id, "none" for orders without a zone, or "all". */
  zone: string;
  /** City slug, "none" for orders without a city, or "all". */
  city: string;
  /** Courier id, "none" for unassigned orders, or "all". */
  courier: string;
  /** Delivery date as YYYY-MM-DD, or empty for any date. */
  date: string;
  /** Only orders that are stuck until staff cancel them (see needsStaffDecision). */
  needsDecision: boolean;
}

export const defaultStaffOrderFilters: StaffOrderFilters = {
  status: "all",
  paymentMethod: "all",
  paymentStatus: "all",
  zone: "all",
  city: "all",
  courier: "all",
  date: "",
  needsDecision: false,
};

export const staffOrderStatuses: Array<{ id: ApiOrderStatus; label: string }> = [
  { id: "pending", label: "Pending" },
  { id: "confirmed", label: "Confirmed" },
  { id: "preparing", label: "Preparing" },
  { id: "courier_picked_up", label: "Courier picked up" },
  { id: "delivered", label: "Delivered" },
];

export const paymentMethodOptions: Array<{ id: ApiPaymentMethod; label: string }> = [
  { id: "cash", label: "Cash" },
  { id: "card", label: "Card" },
  { id: "online", label: "Online" },
];

export const paymentStatusOptions: Array<{ id: ApiPaymentStatus; label: string }> = [
  { id: "unpaid", label: "Unpaid" },
  { id: "pending", label: "Pending" },
  { id: "paid", label: "Paid" },
  { id: "failed", label: "Failed" },
  { id: "refunded", label: "Refunded" },
  { id: "not_required", label: "No payment needed" },
];

export function hasActiveFilters(filters: StaffOrderFilters) {
  return (Object.keys(defaultStaffOrderFilters) as Array<keyof StaffOrderFilters>).some(
    (key) => filters[key] !== defaultStaffOrderFilters[key],
  );
}

export function filterOrders(orders: ApiOrder[], filters: StaffOrderFilters) {
  return orders.filter(
    (order) =>
      (filters.status === "all" || order.status === filters.status) &&
      (filters.paymentMethod === "all" || order.payment_method === filters.paymentMethod) &&
      (filters.paymentStatus === "all" || order.payment_status === filters.paymentStatus) &&
      (filters.zone === "all" || String(order.delivery_zone?.id ?? "none") === filters.zone) &&
      (!filters.date || order.delivery_date === filters.date) &&
      (filters.city === "all" || (order.city_slug ?? "none") === filters.city) &&
      (filters.courier === "all" ||
        String(order.assigned_courier_id ?? "none") === filters.courier) &&
      (!filters.needsDecision || needsStaffDecision(order)),
  );
}

/*
 * Order lifecycle, mirroring the backend's fulfillment.ORDER_TRANSITIONS and
 * change_order_status. Stages move forward only (skips allowed); delivered and
 * cancelled are final. Preparing and later stages need a settled payment.
 */
const STAGES: ApiOrderStatus[] = [
  "pending",
  "confirmed",
  "preparing",
  "courier_picked_up",
  "delivered",
];
const LEGACY_STAGES: Partial<Record<ApiOrderStatus, ApiOrderStatus>> = {
  processing: "preparing",
  shipped: "courier_picked_up",
};
const BEFORE_FULFILLMENT: ApiOrderStatus[] = ["pending", "confirmed"];
const IN_FULFILLMENT: ApiOrderStatus[] = [
  "preparing",
  "courier_picked_up",
  "processing",
  "shipped",
];

/** Why preparing and later stages are refused for this payment, or null when they are allowed. */
export function fulfillmentBlock(order: ApiOrder): "refunded" | "failed" | "unpaid" | null {
  if (order.payment_status === "refunded") return "refunded";
  if (order.payment_status === "failed") return "failed";
  if (order.payment_method === "cash") return null;
  return order.payment_status === "paid" || order.payment_status === "not_required"
    ? null
    : "unpaid";
}

/** The stages staff can move this order to now, in order. */
export function nextOrderStatuses(order: ApiOrder): ApiOrderStatus[] {
  const index = STAGES.indexOf(LEGACY_STAGES[order.status] ?? order.status);
  if (index < 0) return [];
  const blocked = fulfillmentBlock(order) !== null;
  return STAGES.slice(index + 1).filter((status) => status === "confirmed" || !blocked);
}

/**
 * How staff may cancel this order: before fulfilment the items always return
 * to stock; once it is being prepared or delivered staff give a reason and
 * choose. Paid orders need a refund first, and final orders cannot change.
 */
export function staffCancelKind(order: ApiOrder): "before" | "during" | null {
  if (order.payment_status === "paid") return null;
  if (BEFORE_FULFILLMENT.includes(order.status)) return "before";
  if (IN_FULFILLMENT.includes(order.status)) return "during";
  return null;
}

/** A started order whose payment was refunded or failed: it can only be cancelled. */
export function needsStaffDecision(order: ApiOrder) {
  return IN_FULFILLMENT.includes(order.status) && fulfillmentBlock(order) !== null;
}

/** Distinct values present in the loaded orders, for the filter menus. */
export function optionsFromOrders(orders: ApiOrder[]) {
  const zones = new Map<string, string>();
  const cities = new Map<string, string>();
  const couriers = new Map<string, string>();
  for (const order of orders) {
    if (order.delivery_zone) zones.set(String(order.delivery_zone.id), order.delivery_zone.name);
    if (order.city_slug) cities.set(order.city_slug, order.city_name || order.city_slug);
    if (order.assigned_courier_id !== null) {
      couriers.set(
        String(order.assigned_courier_id),
        order.assigned_courier_name || `Courier ${order.assigned_courier_id}`,
      );
    }
  }
  return { zones: [...zones], cities: [...cities], couriers: [...couriers] };
}
