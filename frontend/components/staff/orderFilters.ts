import type {
  ApiDeliveryZone,
  ApiOrder,
  ApiOrderStatus,
  ApiPaymentMethod,
  ApiPaymentStatus,
  StaffOrderQuery,
} from "@/lib/api";

/**
 * The staff order filters. Each one is a query parameter of the order list
 * (backend apps/orders/filters.py), so the server filters, pages and counts.
 */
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
  /**
   * Only orders waiting on a staff decision, by the server's rule (the admin's
   * ?attention=refund): refunded, or a failed payment once fulfilment started.
   * Unticked lists every order.
   */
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

/** Orders per page staff can choose from; the first is the default. */
export const STAFF_ORDER_PAGE_SIZES = [25, 50] as const;
export type StaffOrderPageSize = (typeof STAFF_ORDER_PAGE_SIZES)[number];

export function isStaffOrderPageSize(value: number): value is StaffOrderPageSize {
  return (STAFF_ORDER_PAGE_SIZES as readonly number[]).includes(value);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A positive id, "none", or undefined for "all" (and anything the server would refuse). */
function idOrNone(value: string): number | "none" | undefined {
  if (value === "none") return "none";
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** The order list query parameters for these filters, without the page. */
export function staffOrderFilterQuery(filters: StaffOrderFilters): StaffOrderQuery {
  const query: StaffOrderQuery = {};
  if (filters.status !== "all") query.status = filters.status;
  if (filters.paymentMethod !== "all") query.payment_method = filters.paymentMethod;
  if (filters.paymentStatus !== "all") query.payment_status = filters.paymentStatus;
  const zone = idOrNone(filters.zone);
  if (zone !== undefined) query.delivery_zone = zone;
  if (filters.city && filters.city !== "all") query.city = filters.city;
  const courier = idOrNone(filters.courier);
  if (courier !== undefined) query.assigned_courier = courier;
  if (ISO_DATE.test(filters.date)) query.delivery_date = filters.date;
  // Unticked sends nothing: needs_decision=false would hide these orders instead.
  if (filters.needsDecision) query.needs_decision = true;
  return query;
}

export function sameStaffOrderFilters(a: StaffOrderFilters, b: StaffOrderFilters) {
  return (Object.keys(defaultStaffOrderFilters) as Array<keyof StaffOrderFilters>).every(
    (key) => a[key] === b[key],
  );
}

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
  return !sameStaffOrderFilters(filters, defaultStaffOrderFilters);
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

/** A refunded order, or a started order whose payment failed: it can only be cancelled. */
export function needsStaffDecision(order: ApiOrder) {
  // Mirrors needing_staff_decision() in backend/apps/orders/fulfillment.py, which
  // the server's needs_decision filter and the admin's ?attention=refund use.
  if (order.status === "delivered" || order.status === "cancelled") return false;
  return (
    order.payment_status === "refunded" ||
    (order.payment_status === "failed" && IN_FULFILLMENT.includes(order.status))
  );
}

/** A filter menu entry: the query value and its label. */
export type FilterOption = [value: string, label: string];

export interface StaffOrderFilterOptions {
  zones: FilterOption[];
  cities: FilterOption[];
  couriers: FilterOption[];
}

export const emptyFilterOptions: StaffOrderFilterOptions = { zones: [], cities: [], couriers: [] };

/** Zone names repeat across cities, so the menu names the city too. */
export function zoneLabel(zone: Pick<ApiDeliveryZone, "name" | "city">) {
  return zone.city ? `${zone.name} (${zone.city})` : zone.name;
}

/** Joins option lists by value (the first list to name a value labels it), sorted by label. */
export function mergeFilterOptions(...lists: FilterOption[][]): FilterOption[] {
  const merged = new Map<string, string>();
  for (const list of lists) {
    for (const [value, label] of list) if (!merged.has(value)) merged.set(value, label);
  }
  return [...merged].sort(([, a], [, b]) => a.localeCompare(b));
}

/** Zones, cities and couriers named on these orders, for the filter menus. */
export function optionsFromOrders(orders: ApiOrder[]): StaffOrderFilterOptions {
  const zones: FilterOption[] = [];
  const cities: FilterOption[] = [];
  const couriers: FilterOption[] = [];
  for (const order of orders) {
    if (order.delivery_zone) {
      zones.push([String(order.delivery_zone.id), zoneLabel(order.delivery_zone)]);
    }
    if (order.city_slug) cities.push([order.city_slug, order.city_name || order.city_slug]);
    if (order.assigned_courier_id != null) {
      couriers.push([
        String(order.assigned_courier_id),
        order.assigned_courier_name || `Courier ${order.assigned_courier_id}`,
      ]);
    }
  }
  return {
    zones: mergeFilterOptions(zones),
    cities: mergeFilterOptions(cities),
    couriers: mergeFilterOptions(couriers),
  };
}
