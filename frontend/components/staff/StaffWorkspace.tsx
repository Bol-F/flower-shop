"use client";

import Link from "next/link";
import { useCallback } from "react";
import {
  API_BASE,
  assignCourier,
  cancelOrder,
  updateOrderStatus,
  type ApiOrderStatus,
} from "@/lib/api";
import { usePriceFormatter, useStore } from "@/lib/store";
import AccountProfileForm from "../account/AccountProfileForm";
import SecurityPanel from "../account/SecurityPanel";
import { primaryButtonClass, secondaryButtonClass, textButtonClass } from "../account/ui";
import { StaffDeliveryQueue, StaffInsightPanels, StaffStatCards } from "./StaffDashboardPanels";
import type { StaffCancelOptions } from "./StaffOrderRow";
import StaffOrdersPanel from "./StaffOrdersPanel";
import StaffSupportQueue from "./StaffSupportQueue";
import { useStaffOrders } from "./useStaffOrders";

/**
 * Staff operations console on /profile. Loaded on demand for staff accounts
 * only, so shoppers never download it.
 */
export default function StaffWorkspace() {
  const formatPrice = usePriceFormatter();
  const { user, name, signOut, showToast } = useStore();
  const isStaff = Boolean(user?.is_staff);
  const staffOrders = useStaffOrders(isStaff);
  const { mutateOrder } = staffOrders;

  const onStatusChange = useCallback(
    async (orderId: number, status: ApiOrderStatus) => {
      const updated = await mutateOrder(() => updateOrderStatus(orderId, status));
      showToast(`Order #${updated.id} marked ${updated.status_display.toLowerCase()}`, {
        tone: "success",
      });
      return updated;
    },
    [mutateOrder, showToast],
  );

  const onCancel = useCallback(
    async (orderId: number, options: StaffCancelOptions) => {
      const updated = await mutateOrder(() => cancelOrder(orderId, options));
      showToast(`Order #${updated.id} cancelled`, { tone: "success" });
      return updated;
    },
    [mutateOrder, showToast],
  );

  const onCourierChange = useCallback(
    async (orderId: number, courierId: number | null) => {
      const updated = await mutateOrder(() => assignCourier(orderId, courierId));
      showToast(
        courierId
          ? `Courier assigned to order #${updated.id}`
          : `Courier removed from order #${updated.id}`,
        { tone: "success" },
      );
      return updated;
    },
    [mutateOrder, showToast],
  );

  if (!user?.is_staff) return null;

  const displayName = name || user.username || "Staff";

  return (
    <main className="min-h-[calc(100vh-66px)] bg-paper px-4 py-8 sm:px-8">
      <div className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
          <div className="min-w-0">
            <h1 className="font-display text-3xl leading-tight text-pinedeep sm:text-4xl">
              Staff workspace
            </h1>
            <p className="mt-2 break-all text-sm text-stone">
              {displayName} · {user.email}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/admin" className={primaryButtonClass}>
              Support inbox
            </Link>
            <button type="button" onClick={signOut} className={secondaryButtonClass}>
              Sign out
            </button>
          </div>
        </header>

        <nav aria-label="Staff tools" className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <a
            href={`${API_BASE}/admin/`}
            target="_blank"
            rel="noreferrer"
            className={textButtonClass}
          >
            Admin site <span className="sr-only">(opens in a new tab)</span>
          </a>
          <Link href="/#catalog" className={textButtonClass}>
            Storefront catalog
          </Link>
        </nav>

        <StaffStatCards
          dashboard={staffOrders.dashboard}
          dashboardError={staffOrders.dashboardError}
          currency={user.currency}
          formatPrice={formatPrice}
        />

        {staffOrders.dashboard && <StaffDeliveryQueue dashboard={staffOrders.dashboard} />}

        <StaffOrdersPanel
          orders={staffOrders.orders}
          ordersLoaded={staffOrders.ordersLoaded}
          ordersCount={staffOrders.ordersCount}
          ordersError={staffOrders.ordersError}
          filters={staffOrders.view.filters}
          page={staffOrders.view.page}
          pageSize={staffOrders.view.pageSize}
          filterOptions={staffOrders.filterOptions}
          onFiltersChange={staffOrders.setFilters}
          onPageChange={staffOrders.setPage}
          onPageSizeChange={staffOrders.setPageSize}
          couriers={staffOrders.couriers}
          couriersError={staffOrders.couriersError}
          currency={user.currency}
          formatPrice={formatPrice}
          onStatusChange={onStatusChange}
          onCourierChange={onCourierChange}
          onCancel={onCancel}
        />

        {staffOrders.dashboard && (
          <StaffInsightPanels
            dashboard={staffOrders.dashboard}
            currency={user.currency}
            formatPrice={formatPrice}
          />
        )}

        <StaffSupportQueue />

        <div className="grid items-start gap-5 lg:grid-cols-2">
          <AccountProfileForm user={user} variant="staff" />
          <SecurityPanel user={user} />
        </div>
      </div>
    </main>
  );
}
