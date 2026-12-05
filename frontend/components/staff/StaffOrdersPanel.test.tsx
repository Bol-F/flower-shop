// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ApiOrder } from "@/lib/api";
import StaffOrdersPanel from "./StaffOrdersPanel";
import { defaultStaffOrderFilters, emptyFilterOptions } from "./orderFilters";
import { staffOrder } from "./staffOrderFixture";

type PanelProps = ComponentProps<typeof StaffOrdersPanel>;

function run(first: number, length: number): ApiOrder[] {
  return Array.from({ length }, (_, index) => staffOrder(first - index));
}

function props(overrides: Partial<PanelProps>): PanelProps {
  return {
    orders: [],
    ordersLoaded: false,
    ordersCount: 60,
    ordersError: "",
    filters: defaultStaffOrderFilters,
    page: 1,
    pageSize: 25,
    filterOptions: emptyFilterOptions,
    onFiltersChange: vi.fn(),
    onPageChange: vi.fn(),
    onPageSizeChange: vi.fn(),
    couriers: [],
    couriersError: "",
    currency: "USD",
    formatPrice: (amount) => `USD ${amount}`,
    onStatusChange: vi.fn(),
    onCourierChange: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

it("moves focus only into the page staff turned to, never the page still on screen", () => {
  const onPageChange = vi.fn();
  const firstPage = run(60, 25);
  const { rerender } = render(
    <StaffOrdersPanel {...props({ orders: firstPage, ordersLoaded: true, onPageChange })} />,
  );
  const pager = screen.getByRole("navigation", { name: "Order pages" });
  const next = within(pager).getByRole("button", { name: "Next page" });
  next.focus();
  fireEvent.click(next);
  expect(onPageChange).toHaveBeenCalledWith(2);

  // On a busy device the effect of the commit that showed page 1 can still be
  // pending when the click lands, and then runs with page 1's values. It must
  // not send focus into that page, which is about to be replaced: focus would
  // fall to the panel title when it goes, and the new page would not get it.
  rerender(
    <StaffOrdersPanel {...props({ orders: [...firstPage], ordersLoaded: true, onPageChange })} />,
  );
  expect(next).toHaveFocus();

  rerender(<StaffOrdersPanel {...props({ page: 2, onPageChange })} />);
  expect(next).toHaveFocus();

  rerender(
    <StaffOrdersPanel
      {...props({ page: 2, orders: run(35, 25), ordersLoaded: true, onPageChange })}
    />,
  );
  expect(screen.getByRole("heading", { level: 3, name: "Order #35" })).toHaveFocus();
});

it("keeps focus on the page size menu when it changes during a page turn", () => {
  const onPageSizeChange = vi.fn();
  const { rerender } = render(
    <StaffOrdersPanel {...props({ orders: run(60, 25), ordersLoaded: true, onPageSizeChange })} />,
  );
  const pager = screen.getByRole("navigation", { name: "Order pages" });
  fireEvent.click(within(pager).getByRole("button", { name: "Next page" }));

  const size = within(pager).getByRole("combobox", { name: "Orders per page" });
  size.focus();
  fireEvent.change(size, { target: { value: "50" } });
  expect(onPageSizeChange).toHaveBeenCalledWith(50);

  // Page 2 of 50 orders each happens to be the page asked for a moment ago.
  rerender(
    <StaffOrdersPanel
      {...props({ page: 2, pageSize: 50, orders: run(10, 10), ordersLoaded: true })}
    />,
  );
  expect(size).toHaveFocus();
});
