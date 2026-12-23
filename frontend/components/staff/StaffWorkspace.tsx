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
import { DATE_LOCALES, fill } from "@/lib/i18n";
import { usePriceFormatter, useStore } from "@/lib/store";
import AccountProfileForm from "../account/AccountProfileForm";
import SecurityPanel from "../account/SecurityPanel";
import { primaryButtonClass, secondaryButtonClass, textButtonClass } from "../account/ui";
import { StaffDeliveryQueue, StaffInsightPanels, StaffStatCards } from "./StaffDashboardPanels";
import type { StaffCancelOptions } from "./StaffOrderRow";
import StaffOrdersPanel from "./StaffOrdersPanel";
import StaffSupportQueue from "./StaffSupportQueue";
import { StaffLanguageContext, staffCopy } from "./staffCopy";
import { useStaffOrders } from "./useStaffOrders";

/**
 * Staff operations console on /profile. Loaded on demand for staff accounts
 * only, so shoppers never download it. It follows the interface language.
 */
export default function StaffWorkspace() {
  const formatPrice = usePriceFormatter();
  const { user, name, language, signOut, showToast } = useStore();
  const t = staffCopy[language];
  const isStaff = Boolean(user?.is_staff);
  const staffOrders = useStaffOrders(isStaff, language);
  const { mutateOrder } = staffOrders;

  const onStatusChange = useCallback(
    async (orderId: number, status: ApiOrderStatus) => {
      const updated = await mutateOrder(() => updateOrderStatus(orderId, status));
      const text = staffCopy[language].workspace;
      showToast(
        fill(text.toastStatus, {
          id: updated.id,
          status: staffCopy[language].orderStatus[updated.status].toLocaleLowerCase(
            DATE_LOCALES[language],
          ),
        }),
        { tone: "success" },
      );
      return updated;
    },
    [language, mutateOrder, showToast],
  );

  const onCancel = useCallback(
    async (orderId: number, options: StaffCancelOptions) => {
      const updated = await mutateOrder(() => cancelOrder(orderId, options));
      showToast(fill(staffCopy[language].workspace.toastCancelled, { id: updated.id }), {
        tone: "success",
      });
      return updated;
    },
    [language, mutateOrder, showToast],
  );

  const onCourierChange = useCallback(
    async (orderId: number, courierId: number | null) => {
      const updated = await mutateOrder(() => assignCourier(orderId, courierId));
      const text = staffCopy[language].workspace;
      showToast(
        fill(courierId ? text.toastCourierAssigned : text.toastCourierRemoved, { id: updated.id }),
        { tone: "success" },
      );
      return updated;
    },
    [language, mutateOrder, showToast],
  );

  if (!user?.is_staff) return null;

  const displayName = name || user.username || t.workspace.staffFallback;

  return (
    <StaffLanguageContext value={language}>
      <main className="min-h-[calc(100vh-66px)] bg-paper px-4 py-8 sm:px-8">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-4 [overflow-wrap:anywhere] sm:gap-6">
          <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
            <div className="min-w-0">
              <h1 className="font-display text-3xl leading-tight text-pinedeep sm:text-4xl">
                {t.workspace.title}
              </h1>
              <p className="mt-2 text-sm text-stone">
                {displayName} · {user.email}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/admin" className={primaryButtonClass}>
                {t.workspace.supportInbox}
              </Link>
              <button type="button" onClick={signOut} className={secondaryButtonClass}>
                {t.workspace.signOut}
              </button>
            </div>
          </header>

          <nav
            aria-label={t.workspace.toolsLabel}
            className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line pb-2 text-sm"
          >
            <a href="#staff-orders" className={textButtonClass}>
              {t.orders.title}
            </a>
            <a href="#staff-queue" className={textButtonClass}>
              {t.support.title}
            </a>
            <a
              href={`${API_BASE}/admin/`}
              target="_blank"
              rel="noreferrer"
              className={textButtonClass}
            >
              {t.workspace.adminSite} <span className="sr-only">{t.common.newTab}</span>
            </a>
            <Link href="/#catalog" className={textButtonClass}>
              {t.workspace.storefront}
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

          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
            <AccountProfileForm user={user} variant="staff" />
            <SecurityPanel user={user} />
          </div>
        </div>
      </main>
    </StaffLanguageContext>
  );
}
