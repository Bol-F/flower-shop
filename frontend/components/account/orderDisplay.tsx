import type { ApiOrder, ApiOrderStatus, ApiOrderStatusStep, ApiPaymentStatus } from "@/lib/api";
import { copy, DATE_LOCALES } from "@/lib/i18n";
import type { Language } from "@/lib/types";

/* Order presentation shared by the customer history and the staff workspace. */

export function formatDateTime(value: string, language: Language = "EN") {
  return new Intl.DateTimeFormat(DATE_LOCALES[language], {
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

export function formatDeliveryDate(value: string | null, language: Language = "EN") {
  if (!value) return copy[language].orders.dateNotChosen;
  return new Intl.DateTimeFormat(DATE_LOCALES[language], {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${value}T00:00:00`));
}

export function deliveryMapUrl(order: ApiOrder) {
  if (!order.delivery_lat || !order.delivery_lng) return null;
  return `https://www.openstreetmap.org/?mlat=${order.delivery_lat}&mlon=${order.delivery_lng}#map=16/${order.delivery_lat}/${order.delivery_lng}`;
}

export function OrderStatusTimeline({
  steps,
  language = "EN",
}: {
  steps: ApiOrderStatusStep[];
  language?: Language;
}) {
  if (steps.length === 0) return null;
  const t = copy[language].orders;

  return (
    <ol className="mt-4 grid gap-x-3 gap-y-2 sm:grid-cols-5" aria-label={t.progress}>
      {steps.map((step) => (
        <li
          key={step.id}
          aria-current={step.active ? "step" : undefined}
          className={`border-t-2 pt-1.5 text-xs ${
            step.active
              ? "border-pine font-semibold text-ink"
              : step.completed
                ? "border-pine/40 text-stone"
                : "border-line text-stone"
          }`}
        >
          {step.label}
          {step.completed && !step.active && <span className="sr-only">{t.stepDone}</span>}
        </li>
      ))}
    </ol>
  );
}

const tagBase = "inline-flex items-center rounded-sm border px-2 py-0.5 text-xs font-medium";

export function orderStatusTagClass(status: ApiOrderStatus) {
  if (status === "delivered") return `${tagBase} border-pine/30 bg-mint text-pine`;
  if (status === "cancelled") return `${tagBase} border-line bg-field text-stone`;
  if (status === "pending") return `${tagBase} border-bronze/50 bg-paper text-ink`;
  return `${tagBase} border-line bg-card text-ink`;
}

export function paymentStatusTagClass(status: ApiPaymentStatus) {
  if (status === "paid" || status === "not_required") {
    return `${tagBase} border-pine/30 bg-mint text-pine`;
  }
  if (status === "failed") return `${tagBase} border-berry/30 bg-berrysoft text-berrydeep`;
  return `${tagBase} border-line bg-card text-stone`;
}

export const neutralTagClass = `${tagBase} border-line bg-card text-stone`;
