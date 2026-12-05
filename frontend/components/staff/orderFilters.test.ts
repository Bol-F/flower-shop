import { describe, expect, it } from "vitest";
import type { ApiOrder } from "@/lib/api";
import {
  defaultStaffOrderFilters,
  hasActiveFilters,
  isStaffOrderPageSize,
  mergeFilterOptions,
  needsStaffDecision,
  staffOrderFilterQuery,
  type StaffOrderFilters,
} from "./orderFilters";

const filters = (overrides: Partial<StaffOrderFilters>): StaffOrderFilters => ({
  ...defaultStaffOrderFilters,
  ...overrides,
});

describe("staffOrderFilterQuery", () => {
  it("sends nothing for the default filters", () => {
    expect(staffOrderFilterQuery(defaultStaffOrderFilters)).toEqual({});
    expect(hasActiveFilters(defaultStaffOrderFilters)).toBe(false);
  });

  it("maps every filter onto the order list's query parameters", () => {
    expect(
      staffOrderFilterQuery({
        status: "courier_picked_up",
        paymentMethod: "online",
        paymentStatus: "failed",
        zone: "12",
        city: "tashkent",
        courier: "9",
        date: "2026-12-31",
        needsDecision: true,
      }),
    ).toEqual({
      status: "courier_picked_up",
      payment_method: "online",
      payment_status: "failed",
      delivery_zone: 12,
      city: "tashkent",
      assigned_courier: 9,
      delivery_date: "2026-12-31",
      needs_decision: true,
    });
  });

  it("asks for orders needing a decision only while that box is ticked", () => {
    const ticked = filters({ needsDecision: true });
    expect(staffOrderFilterQuery(ticked)).toEqual({ needs_decision: true });
    expect(hasActiveFilters(ticked)).toBe(true);

    // Unticked sends nothing at all: needs_decision=false would hide those orders.
    const unticked = staffOrderFilterQuery(filters({ needsDecision: false, status: "preparing" }));
    expect(unticked).toEqual({ status: "preparing" });
    expect(unticked).not.toHaveProperty("needs_decision");
  });

  it("passes 'none' for orders without a zone, city or courier", () => {
    expect(staffOrderFilterQuery(filters({ zone: "none", city: "none", courier: "none" }))).toEqual(
      { delivery_zone: "none", city: "none", assigned_courier: "none" },
    );
  });

  it("drops values the server would refuse instead of sending them", () => {
    expect(
      staffOrderFilterQuery(filters({ zone: "0", courier: "4.5", date: "24/12/2026", city: "" })),
    ).toEqual({});
    expect(staffOrderFilterQuery(filters({ courier: "99999999999999999999" }))).toEqual({});
  });
});

describe("filter options", () => {
  it("joins lists by value, keeping the first label, sorted by label", () => {
    expect(
      mergeFilterOptions(
        [["samarkand", "Samarkand"]],
        [
          ["tashkent", "Tashkent"],
          ["samarkand", "samarkand (from an order)"],
          ["andijan", "Andijan"],
        ],
      ),
    ).toEqual([
      ["andijan", "Andijan"],
      ["samarkand", "Samarkand"],
      ["tashkent", "Tashkent"],
    ]);
  });

  it("allows only the offered page sizes", () => {
    expect(isStaffOrderPageSize(25)).toBe(true);
    expect(isStaffOrderPageSize(50)).toBe(true);
    expect(isStaffOrderPageSize(100)).toBe(false);
    expect(isStaffOrderPageSize(20)).toBe(false);
  });
});

describe("needsStaffDecision", () => {
  // The server's rule, needing_staff_decision() in backend/apps/orders/fulfillment.py:
  // not delivered or cancelled, and refunded, or failed once fulfilment started.
  const STATUSES = [
    "pending",
    "confirmed",
    "preparing",
    "courier_picked_up",
    "processing",
    "shipped",
    "delivered",
    "cancelled",
  ] as const;
  const METHODS = ["cash", "card", "online"] as const;
  const PAYMENTS = ["unpaid", "pending", "paid", "failed", "refunded", "not_required"] as const;
  const STARTED = new Set(["preparing", "courier_picked_up", "processing", "shipped"]);
  const FINAL = new Set(["delivered", "cancelled"]);

  it("flags exactly the orders the server's needs_decision filter returns", () => {
    for (const status of STATUSES) {
      for (const payment_method of METHODS) {
        for (const payment_status of PAYMENTS) {
          const order = { status, payment_method, payment_status } as unknown as ApiOrder;
          const server =
            !FINAL.has(status) &&
            (payment_status === "refunded" || (payment_status === "failed" && STARTED.has(status)));
          expect(
            needsStaffDecision(order),
            `${status} / ${payment_method} / ${payment_status}`,
          ).toBe(server);
        }
      }
    }
  });
});
