"use client";

/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { calculateDeliveryFee, type DeliveryTimeSlot } from "@/lib/delivery";
import {
  availableDeliverySlots,
  defaultDeliverySelection,
  deliveryDateFromNow,
  preferredDeliverySlot,
} from "@/lib/delivery-slots";
import { copy, languages } from "@/lib/i18n";
import {
  ApiError,
  OfflineError,
  createOrder,
  fetchAdminSupportMessages,
  fetchCities,
  fetchDeliveryZones,
  fetchPaymentConfiguration,
  initializePayment,
  payTestOrder,
  validatePromoCode,
  type ApiOrder,
  type ApiCity,
  type ApiDeliveryZone,
  type ApiPaymentMethod,
  type ApiPaymentAttempt,
  type ApiPaymentOption,
} from "@/lib/api";
import { usePriceFormatter, useStore } from "@/lib/store";
import BouquetArt from "./BouquetArt";
import DeliveryMapPicker, { type DeliveryMapValue } from "./DeliveryMapPicker";
import {
  CardIcon,
  CartIcon,
  CashIcon,
  ChevronIcon,
  CloseIcon,
  MenuIcon,
  MinusIcon,
  PinIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
  UserIcon,
} from "./icons";

type DeliveryDayMode = "today" | "tomorrow" | "custom";
type DeliveryPricing =
  { city: string; config: ApiCity; zones: ApiDeliveryZone[] } | { city: string; error: string };

function relativeDeliveryDate(mode: Exclude<DeliveryDayMode, "custom">, now = new Date()): string {
  return deliveryDateFromNow(mode === "tomorrow" ? 1 : 0, now);
}

function cityToSlug(city: string) {
  return city
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const fallbackPaymentOptions: ApiPaymentOption[] = [
  {
    id: "cash",
    payment_method: "cash",
    provider: "cash",
    label: "Cash on delivery",
    detail: "Pay the courier when your flowers arrive",
    enabled: true,
    test_mode: false,
  },
];

function firstApiMessage(error: unknown, fallback: string) {
  if (error instanceof OfflineError) return fallback;
  if (error instanceof ApiError) {
    const first = Object.values(error.details)[0];
    if (Array.isArray(first) && typeof first[0] === "string") return first[0];
    if (typeof first === "string") return first;
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

function CartDropdown({ onClose }: { onClose: () => void }) {
  const formatPrice = usePriceFormatter();
  const {
    cartLines,
    currency,
    syncPaymentRate,
    language,
    setCartQty,
    removeFromCart,
    user,
    city,
    clearCart,
    cartLoading,
    cartSyncBlocked,
    cartError,
    reloadCart,
    showToast,
  } = useStore();
  const t = copy[language].cart;
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [deliveryLocation, setDeliveryLocation] = useState<DeliveryMapValue>({
    address: user?.address ?? "",
    lat: null,
    lng: null,
  });
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [paymentOptions, setPaymentOptions] = useState<ApiPaymentOption[]>(fallbackPaymentOptions);
  const [selectedPaymentOptionId, setSelectedPaymentOptionId] =
    useState<ApiPaymentOption["id"]>("cash");
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(false);
  const [paymentMethodsError, setPaymentMethodsError] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [promoDiscount, setPromoDiscount] = useState(0);
  const [promoLoading, setPromoLoading] = useState(false);
  const [deliveryPricing, setDeliveryPricing] = useState<DeliveryPricing | null>(null);
  const [selectedDeliveryZoneId, setSelectedDeliveryZoneId] = useState<number | null>(null);
  const [initialDelivery] = useState(defaultDeliverySelection);
  const [deliveryNow, setDeliveryNow] = useState(() => new Date());
  const [deliveryDayMode, setDeliveryDayMode] = useState<DeliveryDayMode>(initialDelivery.day);
  const [selectedDeliveryDate, setSelectedDeliveryDate] = useState(initialDelivery.date);
  const [deliveryTimeSlot, setDeliveryTimeSlot] = useState<DeliveryTimeSlot>(initialDelivery.slot);
  const [recipientName, setRecipientName] = useState(user?.username ?? "");
  const [recipientPhone, setRecipientPhone] = useState(user?.phone ?? "");
  const [giftNote, setGiftNote] = useState("");
  const [callRecipientBeforeDelivery, setCallRecipientBeforeDelivery] = useState(true);
  const [notes, setNotes] = useState("");
  const [sendAsGift, setSendAsGift] = useState(false);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [showExtraDetails, setShowExtraDetails] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<ApiOrder | null>(null);
  const [createdPayment, setCreatedPayment] = useState<ApiPaymentAttempt | null>(null);
  const [paymentPreparing, setPaymentPreparing] = useState(false);
  const [testPaying, setTestPaying] = useState(false);
  const [testPayError, setTestPayError] = useState("");
  const [error, setError] = useState("");
  const total = cartLines.reduce((sum, item) => sum + item.subtotal, 0);
  const selectedPaymentOption =
    paymentOptions.find((method) => method.id === selectedPaymentOptionId && method.enabled) ??
    paymentOptions.find((method) => method.enabled);
  const paymentMethod: ApiPaymentMethod = selectedPaymentOption?.payment_method ?? "cash";
  const currentPricing = deliveryPricing?.city === city ? deliveryPricing : null;
  const deliveryError = currentPricing && "error" in currentPricing ? currentPricing.error : "";
  const deliveryConfig = currentPricing && "config" in currentPricing ? currentPricing : null;
  const deliveryZones = deliveryConfig?.zones ?? [];
  const selectedDeliveryZone =
    deliveryZones.find((zone) => zone.id === selectedDeliveryZoneId) ?? deliveryZones[0] ?? null;
  const deliveryFee = deliveryConfig
    ? calculateDeliveryFee(total, {
        fee: Number(selectedDeliveryZone?.fee ?? deliveryConfig.config.default_delivery_fee),
        freeDeliveryThreshold: Number(deliveryConfig.config.free_delivery_threshold),
      })
    : null;
  const formattedTotal =
    deliveryFee === null
      ? "—"
      : formatPrice(Math.max(total + deliveryFee - promoDiscount, 0), currency);
  const minDeliveryDate = defaultDeliverySelection(deliveryNow).date;
  const availableTimeSlots = availableDeliverySlots(selectedDeliveryDate, deliveryNow);
  const hasSelectedTimeSlot = availableTimeSlots.includes(deliveryTimeSlot);
  const todayDeliveryAvailable =
    availableDeliverySlots(relativeDeliveryDate("today", deliveryNow), deliveryNow).length > 0;

  useEffect(() => {
    if (!checkoutOpen) return;
    const refreshClock = () => setDeliveryNow(new Date());
    const timer = window.setInterval(refreshClock, 30_000);
    window.addEventListener("focus", refreshClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshClock);
    };
  }, [checkoutOpen]);

  useEffect(() => {
    const isMobile = window.matchMedia("(max-width: 639px)").matches;
    if (!isMobile) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (!checkoutOpen) return;
    let active = true;

    async function loadDeliveryPricing() {
      try {
        const cities = await fetchCities();
        if (!active) return;
        const config =
          cities.find((item) => item.name === city) ??
          cities.find((item) => item.slug === cityToSlug(city));
        if (!config) {
          setDeliveryPricing({ city, error: "Choose an available delivery city." });
          return;
        }
        const zones = await fetchDeliveryZones(config.slug);
        if (active) setDeliveryPricing({ city, config, zones });
      } catch {
        if (active) {
          setDeliveryPricing({
            city,
            error: "Could not load delivery pricing. Go back and retry.",
          });
        }
      }
    }

    void loadDeliveryPricing();

    return () => {
      active = false;
    };
  }, [checkoutOpen, city]);

  useEffect(() => {
    if (!checkoutOpen) return;
    let active = true;
    void fetchPaymentConfiguration()
      .then((configuration) => {
        syncPaymentRate(configuration.uzs_per_price_unit);
        const methods = configuration.methods.filter((method) => method.enabled);
        if (!active || methods.length === 0) return;
        setPaymentOptions(methods);
        setSelectedPaymentOptionId((current) =>
          methods.some((method) => method.id === current && method.enabled)
            ? current
            : (methods.find((method) => method.enabled)?.id ?? "cash"),
        );
      })
      .catch(() => {
        if (active) {
          setPaymentOptions(fallbackPaymentOptions);
          setSelectedPaymentOptionId("cash");
          setPaymentMethodsError("Card payment is temporarily unavailable. Cash is still ready.");
        }
      })
      .finally(() => {
        if (active) setPaymentMethodsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [checkoutOpen, syncPaymentRate]);

  function openCheckout() {
    if (cartLoading || cartSyncBlocked) return;
    const now = new Date();
    const date = selectedDeliveryDate;
    const slots = availableDeliverySlots(date, now);
    if (slots.length === 0) {
      const next = defaultDeliverySelection(now);
      setDeliveryDayMode(next.day);
      setSelectedDeliveryDate(next.date);
      setDeliveryTimeSlot(next.slot);
    } else if (!slots.includes(deliveryTimeSlot)) {
      setDeliveryTimeSlot(preferredDeliverySlot(date, now)!);
    }
    setDeliveryNow(now);
    setDeliveryPricing(null);
    setPaymentMethodsLoading(true);
    setPaymentMethodsError("");
    setCheckoutOpen(true);
  }

  function changeDeliveryDate(mode: DeliveryDayMode, customDate = selectedDeliveryDate) {
    const now = new Date();
    const date = mode === "custom" ? customDate : relativeDeliveryDate(mode, now);
    const slots = availableDeliverySlots(date, now);
    setDeliveryNow(now);
    setDeliveryDayMode(mode);
    setSelectedDeliveryDate(date);
    if (!slots.includes(deliveryTimeSlot) && slots.length > 0) {
      setDeliveryTimeSlot(preferredDeliverySlot(date, now)!);
    }
  }

  async function preparePayment(order: ApiOrder) {
    if (!selectedPaymentOption || selectedPaymentOption.provider === "cash") return;
    setTestPayError("");
    if (
      order.latest_payment?.provider === selectedPaymentOption.provider &&
      ["created", "pending", "processing"].includes(order.latest_payment.status)
    ) {
      setCreatedPayment(order.latest_payment);
      return;
    }
    try {
      setPaymentPreparing(true);
      const payment = await initializePayment(
        order.id,
        selectedPaymentOption.provider,
        `checkout-${order.id}-${selectedPaymentOption.provider}`,
      );
      setCreatedPayment(payment);
    } catch (err) {
      setTestPayError(
        firstApiMessage(err, "Could not prepare payment. Your order is safe; please retry."),
      );
    } finally {
      setPaymentPreparing(false);
    }
  }

  async function onApplyPromo() {
    const code = promoCode.trim();
    setError("");
    if (!code) {
      setPromoDiscount(0);
      return;
    }

    try {
      setPromoLoading(true);
      const result = await validatePromoCode({
        code,
        subtotal: total.toFixed(2),
      });
      setPromoCode(result.code);
      setPromoDiscount(Number.parseFloat(result.discount_amount) || 0);
    } catch (err) {
      setPromoDiscount(0);
      setError(err instanceof Error ? err.message : "Promo code is not valid.");
    } finally {
      setPromoLoading(false);
    }
  }

  async function onCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!user) {
      setError("Sign in before checkout.");
      return;
    }
    if (cartLoading || cartSyncBlocked) {
      setError("Sync your cart before checkout so the order matches your selection.");
      return;
    }
    if (!deliveryConfig) {
      setError(deliveryError || "Wait for delivery pricing before placing your order.");
      return;
    }
    if (!deliveryLocation.address.trim() || !phone.trim()) {
      setError("Delivery address and your phone are required.");
      return;
    }
    if (sendAsGift && (!recipientName.trim() || !recipientPhone.trim())) {
      setError("Recipient name and phone are required.");
      return;
    }
    if (!selectedDeliveryDate || !deliveryTimeSlot) {
      setError("Choose a delivery date and time slot.");
      return;
    }
    const now = new Date();
    if (!availableDeliverySlots(selectedDeliveryDate, now).includes(deliveryTimeSlot)) {
      setDeliveryNow(now);
      setError("Choose a delivery date and time slot.");
      return;
    }
    if (!selectedPaymentOption?.enabled) {
      setError("Choose an available payment method.");
      return;
    }

    try {
      setSubmitting(true);
      const resolvedRecipientName = sendAsGift
        ? recipientName.trim()
        : user.username || "Recipient";
      const resolvedRecipientPhone = sendAsGift ? recipientPhone.trim() : phone.trim();
      const order = await createOrder({
        shipping_address: deliveryLocation.address.trim(),
        phone: phone.trim(),
        payment_method: paymentMethod,
        delivery_address: deliveryLocation.address.trim(),
        delivery_lat: deliveryLocation.lat,
        delivery_lng: deliveryLocation.lng,
        delivery_date: selectedDeliveryDate,
        delivery_time_slot: deliveryTimeSlot,
        delivery_zone_id: selectedDeliveryZone?.id ?? null,
        city_slug: deliveryConfig.config.slug,
        promo_code: promoCode.trim(),
        recipient_name: resolvedRecipientName,
        recipient_phone: resolvedRecipientPhone,
        gift_note: giftNote.trim(),
        call_recipient_before_delivery: sendAsGift && callRecipientBeforeDelivery,
        notes: notes.trim(),
      });
      // Order creation already clears the server cart atomically.  Only clear
      // the local snapshot here so a delayed DELETE cannot erase newer items
      // added from another tab.
      clearCart({ remote: false });
      setCreatedOrder(order);
      setCreatedPayment(null);
      setTestPayError("");
      setCheckoutOpen(false);
      showToast(`Order #${order.id} created`);
      if (order.payment_method !== "cash") await preparePayment(order);
    } catch (err) {
      setError(firstApiMessage(err, "Could not create order."));
    } finally {
      setSubmitting(false);
    }
  }

  async function onPayTestOrder() {
    if (!createdOrder) return;
    setTestPayError("");
    try {
      setTestPaying(true);
      const updated = await payTestOrder(createdOrder.id);
      setCreatedOrder(updated);
      setCreatedPayment(updated.latest_payment);
      showToast(`Order #${updated.id} paid`);
    } catch (err) {
      setTestPayError(
        firstApiMessage(err, "Could not complete this test payment. Please try again."),
      );
    } finally {
      setTestPaying(false);
    }
  }

  const createdOrderNeedsTestPayment =
    createdOrder &&
    createdPayment?.provider === "test" &&
    (createdOrder.payment_method === "card" || createdOrder.payment_method === "online") &&
    createdPayment.status === "pending";

  return (
    <>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 top-[66px] z-[60] bg-ink/25 backdrop-blur-[2px] sm:hidden"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-title"
        className={`fixed inset-x-3 bottom-3 top-[78px] z-[70] animate-fade-up overflow-y-auto rounded-[1.5rem] border border-line bg-card p-3 shadow-lift sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-[calc(100%+14px)] sm:z-50 sm:max-h-[calc(100vh-6rem)] sm:rounded-[1.75rem] sm:p-4 ${
          checkoutOpen
            ? showMapPicker
              ? "sm:w-[min(58rem,calc(100vw-2rem))]"
              : "sm:w-[min(54rem,calc(100vw-2rem))]"
            : createdOrder
              ? "sm:w-[min(30rem,calc(100vw-2rem))]"
              : "sm:w-[min(20rem,calc(100vw-2rem))]"
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <p id="cart-title" className="font-display text-lg font-bold">
            {t.title}
          </p>
          <button
            type="button"
            aria-label="Close cart"
            onClick={onClose}
            className="grid size-9 place-items-center rounded-full bg-blush text-blossomdeep transition hover:bg-blushdeep active:scale-95"
          >
            <CloseIcon className="size-4.5" />
          </button>
        </div>

        {createdOrder ? (
          <div className="mt-4 rounded-2xl bg-paper p-4" role="status" aria-live="polite">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-display text-xl font-bold">Order #{createdOrder.id}</p>
                <p className="mt-1 text-sm font-semibold text-stone">
                  {createdOrder.payment_method_display} · {createdOrder.payment_status_display}
                </p>
              </div>
              <span
                className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                  createdOrder.payment_status === "paid"
                    ? "bg-mint text-leaf"
                    : "bg-[#fff3d8] text-[#9a6410]"
                }`}
              >
                {createdOrder.payment_status_display}
              </span>
            </div>

            {(createdPayment?.provider_reference || createdOrder.payment_reference) && (
              <p className="mt-3 rounded-xl bg-card px-3 py-2 text-xs font-bold text-stone">
                Payment ref {createdPayment?.provider_reference || createdOrder.payment_reference}
              </p>
            )}

            {createdOrder.payment_method === "cash" ? (
              <div className="mt-3 flex gap-3 rounded-2xl border border-[#bfe6cc] bg-mint p-3 text-leaf">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-card">
                  <CashIcon className="size-5" />
                </span>
                <div>
                  <p className="text-sm font-extrabold">Cash on delivery confirmed</p>
                  <p className="mt-1 text-xs font-semibold leading-relaxed">
                    Pay the courier when your flowers arrive. No card payment is required now.
                  </p>
                </div>
              </div>
            ) : createdPayment?.provider === "test" ? (
              <div className="mt-3 rounded-2xl border border-line bg-card p-3">
                <p className="text-sm font-bold text-ink">
                  This is a test payment. No real money will be charged.
                </p>
                <p className="mt-1 text-xs font-semibold text-stone">
                  No card details are needed or saved.
                </p>
                {createdOrderNeedsTestPayment ? (
                  <button
                    type="button"
                    disabled={testPaying}
                    onClick={() => void onPayTestOrder()}
                    className="mt-3 w-full rounded-full bg-ink py-2.5 text-sm font-extrabold text-white transition hover:bg-raspberry disabled:cursor-wait disabled:opacity-70"
                  >
                    {testPaying ? "Paying..." : "Pay test order"}
                  </button>
                ) : createdOrder.payment_status === "paid" ? (
                  <p className="mt-3 rounded-xl bg-mint px-3 py-2 text-sm font-bold text-leaf">
                    Test payment complete.
                  </p>
                ) : (
                  <p className="mt-3 rounded-xl bg-berrysoft px-3 py-2 text-sm font-bold text-berry">
                    Payment is {createdOrder.payment_status_display.toLowerCase()}.
                  </p>
                )}
              </div>
            ) : createdPayment?.checkout_url ? (
              <div className="mt-3 rounded-2xl border border-line bg-card p-3">
                <p className="text-sm font-bold text-ink">
                  Continue to <span className="capitalize">{createdPayment.provider}</span> to pay
                  securely.
                </p>
                <p className="mt-1 text-xs font-semibold text-stone">
                  Card details are entered on the provider page and never touch Bloom &amp; Petal.
                </p>
                <button
                  type="button"
                  onClick={() => window.location.assign(createdPayment.checkout_url)}
                  className="mt-3 w-full rounded-full bg-blossomdeep py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
                >
                  Continue to <span className="capitalize">{createdPayment.provider}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={paymentPreparing}
                onClick={() => void preparePayment(createdOrder)}
                className="mt-3 w-full rounded-full border border-blossomdeep py-2.5 text-sm font-extrabold text-blossomdeep disabled:cursor-wait disabled:opacity-60"
              >
                {paymentPreparing ? "Preparing secure checkout…" : "Retry secure checkout"}
              </button>
            )}

            {testPayError && (
              <p className="mt-3 rounded-2xl bg-berrysoft px-3 py-2 text-xs font-bold text-berry">
                {testPayError}
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <Link
                href="/profile"
                onClick={onClose}
                className="rounded-full border border-line py-2.5 text-center text-sm font-bold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
              >
                Order history
              </Link>
              <button
                type="button"
                onClick={onClose}
                className="rounded-full bg-blossomdeep py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
              >
                Done
              </button>
            </div>
          </div>
        ) : cartLines.length === 0 ? (
          <div className="py-8 text-center">
            <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-blush text-blossomdeep">
              <CartIcon className="size-6" />
            </span>
            <p className="mt-3 font-display text-xl font-bold text-ink">
              {cartLoading ? "Syncing cart" : "Your cart is empty"}
            </p>
            <p className="mt-1 text-sm text-stone">{cartLoading ? "Syncing cart..." : t.empty}</p>
            {cartError && (
              <p role="alert" className="mt-3 text-sm text-berry">
                {cartError}
              </p>
            )}
            {cartError && user && (
              <button
                type="button"
                disabled={cartLoading}
                onClick={() => void reloadCart()}
                className="mt-3 rounded-full border border-line px-5 py-2 font-bold disabled:opacity-50"
              >
                Retry cart sync
              </button>
            )}
            {!cartLoading && (
              <a
                href="#catalog"
                onClick={onClose}
                className="mt-5 inline-flex rounded-full bg-blossomdeep px-5 py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
              >
                Browse flowers
              </a>
            )}
          </div>
        ) : (
          <>
            <ul className="mt-3 flex max-h-72 flex-col gap-3 overflow-y-auto pr-1">
              {cartLines.map(({ product, qty }) => (
                <li key={product.id} className="flex items-center gap-3">
                  <Link
                    href={`/product/${product.slug ?? product.id}`}
                    onClick={onClose}
                    className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-2xl"
                    style={{ background: product.palette.backdrop }}
                  >
                    {product.image ? (
                      <img
                        src={product.image}
                        alt={product.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <BouquetArt palette={product.palette} className="h-12" />
                    )}
                  </Link>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{product.name}</p>
                    <p className="text-sm font-bold text-blossomdeep">
                      {formatPrice(product.price * qty, currency)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label={`Decrease ${product.name} quantity`}
                      onClick={() => setCartQty(product.id, qty - 1)}
                      className="grid size-7 place-items-center rounded-full bg-blush text-raspberry transition hover:bg-blushdeep active:scale-90"
                    >
                      <MinusIcon className="size-3.5" />
                    </button>
                    <span className="w-5 text-center text-sm font-bold">{qty}</span>
                    <button
                      type="button"
                      aria-label={`Increase ${product.name} quantity`}
                      onClick={() => setCartQty(product.id, qty + 1)}
                      className="grid size-7 place-items-center rounded-full bg-blush text-raspberry transition hover:bg-blushdeep active:scale-90"
                    >
                      <PlusIcon className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${product.name} from cart`}
                      onClick={() => removeFromCart(product.id)}
                      className="ml-1 grid size-7 place-items-center rounded-full text-stone transition hover:bg-berrysoft hover:text-berry active:scale-90"
                    >
                      <TrashIcon className="size-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
              <span className="text-sm text-stone">{t.total}</span>
              <span className="font-display text-lg font-bold">{formatPrice(total, currency)}</span>
            </div>
            {(cartError || error) && (
              <p className="mt-3 rounded-2xl bg-berrysoft px-3 py-2 text-xs font-bold text-berry">
                {error || cartError}
              </p>
            )}
            {cartError && user && (
              <button
                type="button"
                disabled={cartLoading}
                onClick={() => void reloadCart()}
                className="mt-3 rounded-full border border-line px-4 py-2 text-sm font-bold disabled:opacity-50"
              >
                Retry cart sync
              </button>
            )}

            {!checkoutOpen ? (
              user ? (
                <button
                  type="button"
                  onClick={openCheckout}
                  disabled={cartLoading || cartSyncBlocked}
                  className="mt-3 w-full rounded-full bg-blossomdeep py-3 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry active:scale-95 disabled:opacity-50"
                >
                  {t.checkout}
                </button>
              ) : (
                <Link
                  href="/profile?mode=login"
                  onClick={onClose}
                  className="mt-3 block w-full rounded-full bg-blossomdeep py-3 text-center text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry"
                >
                  Sign in to checkout
                </Link>
              )
            ) : (
              <form
                onSubmit={onCheckout}
                className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(18rem,.75fr)]"
              >
                <div className="rounded-2xl bg-ink px-4 py-3 text-white lg:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs font-extrabold uppercase tracking-[0.16em] text-white/60">
                      Secure checkout
                    </p>
                    <ol
                      className="flex items-center gap-2 text-xs font-extrabold"
                      aria-label="Checkout steps"
                    >
                      <li className="rounded-full bg-card px-3 py-1 text-ink">1 · Delivery</li>
                      <li className="rounded-full border border-white/25 px-3 py-1 text-white/80">
                        2 · Payment
                      </li>
                    </ol>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <span className="text-sm font-bold">
                      {cartLines.length} item{cartLines.length === 1 ? "" : "s"}
                    </span>
                    <span className="font-display text-lg font-extrabold">{formattedTotal}</span>
                  </div>
                  <p className="mt-1 text-xs font-semibold text-white/70">
                    {selectedPaymentOption?.provider === "test"
                      ? "Card test mode — no real money is charged."
                      : selectedPaymentOption?.provider === "cash"
                        ? "Pay the courier when your flowers arrive."
                        : `Secure card payment continues with ${selectedPaymentOption?.provider === "payme" ? "Payme" : "Click"}.`}
                  </p>
                </div>

                <div className="grid content-start gap-3">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <label
                        htmlFor="checkout-address"
                        className="text-xs font-extrabold uppercase tracking-wider text-stone"
                      >
                        Delivery address
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowMapPicker((open) => !open)}
                        className="text-xs font-extrabold text-blossomdeep transition hover:text-raspberry"
                      >
                        {showMapPicker ? "Use simple address" : "Choose on map"}
                      </button>
                    </div>
                    {showMapPicker ? (
                      <DeliveryMapPicker value={deliveryLocation} onChange={setDeliveryLocation} />
                    ) : (
                      <input
                        id="checkout-address"
                        required
                        value={deliveryLocation.address}
                        onChange={(event) =>
                          setDeliveryLocation({
                            address: event.target.value,
                            lat: null,
                            lng: null,
                          })
                        }
                        placeholder="Street, building, apartment"
                        className="w-full min-w-0 rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                      />
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="checkout-phone"
                      className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-stone"
                    >
                      Contact phone
                    </label>
                    <input
                      id="checkout-phone"
                      type="tel"
                      autoComplete="tel"
                      required
                      value={phone}
                      onChange={(event) => setPhone(event.target.value)}
                      placeholder="+998 90 123 45 67"
                      className="w-full rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                    />
                  </div>

                  <div>
                    <p className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-stone">
                      Delivery date and time
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-stone">
                          Day
                        </span>
                        <select
                          aria-label="Delivery day"
                          value={deliveryDayMode}
                          onChange={(event) =>
                            changeDeliveryDate(event.target.value as DeliveryDayMode)
                          }
                          className="w-full rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm font-bold outline-none transition focus:border-blossomdeep"
                        >
                          <option value="today" disabled={!todayDeliveryAvailable}>
                            Today
                          </option>
                          <option value="tomorrow">Tomorrow</option>
                          <option value="custom">Choose date</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-stone">
                          Zone
                        </span>
                        <select
                          aria-label="Delivery zone"
                          value={selectedDeliveryZone?.id ?? ""}
                          disabled={deliveryZones.length === 0}
                          onChange={(event) =>
                            setSelectedDeliveryZoneId(Number(event.target.value))
                          }
                          className="w-full rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm font-bold outline-none transition focus:border-blossomdeep"
                        >
                          {deliveryZones.length === 0 && (
                            <option value="">
                              {deliveryConfig ? "Standard delivery" : "Delivery zone unavailable"}
                            </option>
                          )}
                          {deliveryZones.map((zone) => (
                            <option key={zone.id} value={zone.id}>
                              {zone.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-stone">
                          Time (Tashkent)
                        </span>
                        <select
                          aria-label="Delivery time"
                          value={hasSelectedTimeSlot ? deliveryTimeSlot : ""}
                          onChange={(event) =>
                            setDeliveryTimeSlot(event.target.value as DeliveryTimeSlot)
                          }
                          className="w-full rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm font-bold outline-none transition focus:border-blossomdeep"
                        >
                          {!hasSelectedTimeSlot && (
                            <option value="" disabled>
                              Choose a delivery date and time slot.
                            </option>
                          )}
                          {availableTimeSlots.map((slot) => (
                            <option key={slot} value={slot}>
                              {slot}
                            </option>
                          ))}
                        </select>
                      </label>
                      {selectedDeliveryZone?.requires_manual_confirmation && (
                        <p className="rounded-2xl bg-[#fff3d8] px-3 py-2 text-xs font-bold text-[#9a6410] sm:col-span-2">
                          Staff will confirm delivery availability and final fee for this zone.
                        </p>
                      )}
                      {deliveryDayMode === "custom" && (
                        <input
                          aria-label="Delivery date"
                          required
                          type="date"
                          min={minDeliveryDate}
                          value={selectedDeliveryDate}
                          onChange={(event) => changeDeliveryDate("custom", event.target.value)}
                          className="w-full rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-sm outline-none transition focus:border-blossomdeep sm:col-span-2"
                        />
                      )}
                    </div>
                  </div>

                  <div className="grid gap-2 rounded-2xl bg-paper p-3">
                    <div>
                      <p className="text-xs font-extrabold uppercase tracking-wider text-stone">
                        Recipient details
                      </p>
                      <p className="mt-1 text-xs font-semibold text-stone">
                        Use gift details when the flowers are going to someone else.
                      </p>
                    </div>
                    <label className="flex items-center gap-2 rounded-2xl bg-paper px-3.5 py-2.5 text-sm font-bold text-ink">
                      <input
                        type="checkbox"
                        checked={sendAsGift}
                        onChange={(event) => setSendAsGift(event.target.checked)}
                        className="size-4 accent-blossomdeep"
                      />
                      Send to someone else
                    </label>

                    {sendAsGift && (
                      <div className="grid gap-2">
                        <input
                          aria-label="Recipient name"
                          required={sendAsGift}
                          value={recipientName}
                          onChange={(event) => setRecipientName(event.target.value)}
                          placeholder="Recipient name"
                          className="w-full rounded-2xl border border-line bg-card px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                        />
                        <input
                          aria-label="Recipient phone"
                          type="tel"
                          required={sendAsGift}
                          value={recipientPhone}
                          onChange={(event) => setRecipientPhone(event.target.value)}
                          placeholder="Recipient phone"
                          className="w-full rounded-2xl border border-line bg-card px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                        />
                        <textarea
                          aria-label="Gift note"
                          value={giftNote}
                          onChange={(event) => setGiftNote(event.target.value)}
                          rows={2}
                          placeholder="Gift note"
                          className="w-full resize-none rounded-2xl border border-line bg-card px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                        />
                        <label className="flex items-center gap-2 px-1 text-sm font-bold text-ink">
                          <input
                            type="checkbox"
                            checked={callRecipientBeforeDelivery}
                            onChange={(event) =>
                              setCallRecipientBeforeDelivery(event.target.checked)
                            }
                            className="size-4 accent-blossomdeep"
                          />
                          Call recipient before delivery
                        </label>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowExtraDetails((open) => !open)}
                      className="rounded-2xl border border-line bg-card px-3.5 py-2.5 text-left text-sm font-extrabold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
                    >
                      {showExtraDetails ? "Hide courier note" : "Add courier note"}
                    </button>
                    {showExtraDetails && (
                      <textarea
                        aria-label="Courier note"
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                        rows={2}
                        placeholder="Entrance, floor, landmark..."
                        className="w-full resize-none rounded-2xl border border-line bg-card px-3.5 py-2.5 text-sm outline-none transition placeholder:text-stone focus:border-blossomdeep"
                      />
                    )}
                  </div>
                </div>

                <div className="grid content-start gap-3 lg:sticky lg:top-0 lg:self-start">
                  <fieldset className="rounded-2xl bg-paper p-2">
                    <legend className="px-1 text-xs font-extrabold uppercase tracking-wider text-stone">
                      Payment method
                    </legend>
                    <div className="mt-1 grid gap-2 sm:grid-cols-2">
                      {paymentOptions.map((method) => {
                        const active = selectedPaymentOptionId === method.id;
                        const PaymentIcon = method.provider === "cash" ? CashIcon : CardIcon;
                        return (
                          <button
                            key={method.id}
                            type="button"
                            aria-pressed={active}
                            disabled={!method.enabled}
                            onClick={() => setSelectedPaymentOptionId(method.id)}
                            className={`min-h-28 rounded-xl border px-3 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                              active
                                ? "border-blossomdeep bg-card text-ink shadow-glow"
                                : "border-line bg-card text-stone hover:border-blossomdeep hover:text-ink"
                            }`}
                          >
                            <span
                              className={`mb-3 grid size-9 place-items-center rounded-xl ${
                                active ? "bg-blossomdeep text-white" : "bg-blush text-blossomdeep"
                              }`}
                            >
                              <PaymentIcon className="size-5" />
                            </span>
                            <span className="flex items-center justify-between gap-2 text-sm font-extrabold">
                              {method.label}
                              <span
                                aria-hidden="true"
                                className={`size-4 rounded-full border-2 ${
                                  active ? "border-[5px] border-blossomdeep" : "border-line bg-card"
                                }`}
                              />
                            </span>
                            <span className="mt-1 block text-xs font-bold leading-snug text-stone">
                              {method.detail}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {paymentMethodsLoading && (
                      <p className="mt-2 px-1 text-xs font-bold text-stone" role="status">
                        Checking card availability…
                      </p>
                    )}
                    {paymentMethodsError && (
                      <p className="mt-2 rounded-xl bg-[#fff3d8] px-3 py-2 text-xs font-bold text-[#825615]">
                        {paymentMethodsError}
                      </p>
                    )}
                  </fieldset>

                  <div className="flex gap-2 rounded-2xl bg-paper p-2">
                    <input
                      value={promoCode}
                      onChange={(event) => {
                        setPromoCode(event.target.value);
                        setPromoDiscount(0);
                      }}
                      placeholder="Promo code"
                      className="min-w-0 flex-1 rounded-xl border border-line bg-card px-3 py-2 text-sm font-bold uppercase outline-none transition placeholder:normal-case placeholder:text-stone focus:border-blossomdeep"
                    />
                    <button
                      type="button"
                      disabled={promoLoading}
                      onClick={() => void onApplyPromo()}
                      className="rounded-xl bg-ink px-4 py-2 text-sm font-extrabold text-white transition hover:bg-raspberry disabled:cursor-wait disabled:opacity-70"
                    >
                      {promoLoading ? "..." : "Apply"}
                    </button>
                  </div>

                  <div className="rounded-2xl border border-line bg-paper p-3 text-sm">
                    <p className="mb-2 text-xs font-extrabold uppercase tracking-wider text-stone">
                      Order summary
                    </p>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-stone">Flowers</span>
                      <span className="font-bold">{formatPrice(total, currency)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="text-stone">Payment</span>
                      <span className="font-bold">{selectedPaymentOption?.label}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="text-stone">
                        Delivery
                        {selectedDeliveryZone ? ` (${selectedDeliveryZone.name})` : ""}
                      </span>
                      <span className="font-bold">
                        {deliveryFee === null
                          ? deliveryError
                            ? "Unavailable"
                            : "Loading…"
                          : deliveryFee === 0
                            ? "Free"
                            : formatPrice(deliveryFee, currency)}
                      </span>
                    </div>
                    {promoDiscount > 0 && (
                      <div className="mt-1 flex items-center justify-between gap-3">
                        <span className="text-stone">Promo</span>
                        <span className="font-bold text-leaf">
                          -{formatPrice(promoDiscount, currency)}
                        </span>
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-3 border-t border-line pt-2">
                      <span className="font-extrabold">Total</span>
                      <span className="font-display text-lg font-bold">{formattedTotal}</span>
                    </div>
                  </div>

                  {deliveryError && <p role="alert">{deliveryError}</p>}

                  <div className="flex gap-3 rounded-2xl border border-[#bfe6cc] bg-mint p-3 text-leaf">
                    <ShieldIcon className="mt-0.5 size-5 shrink-0" />
                    <div>
                      <p className="text-xs font-extrabold">Your payment details stay secure</p>
                      <p className="mt-0.5 text-xs font-semibold leading-relaxed">
                        Card details are entered on the payment provider page and never stored here.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setCheckoutOpen(false)}
                      className="rounded-full border border-line py-2.5 text-sm font-bold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={
                        submitting ||
                        cartLoading ||
                        cartSyncBlocked ||
                        !deliveryConfig ||
                        paymentMethodsLoading ||
                        !selectedPaymentOption?.enabled
                      }
                      className="rounded-full bg-blossomdeep py-2.5 text-sm font-extrabold text-white shadow-glow transition hover:bg-raspberry disabled:cursor-wait disabled:opacity-70"
                    >
                      {submitting
                        ? "Placing order…"
                        : selectedPaymentOption?.provider === "cash"
                          ? "Place cash order"
                          : "Continue to card payment"}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </>
  );
}

function LanguageSwitch() {
  const { language, setLanguage } = useStore();

  return (
    <div className="relative inline-flex items-center rounded-full bg-blush text-sm font-extrabold text-raspberry transition focus-within:ring-2 focus-within:ring-blossomdeep/30 hover:bg-blushdeep">
      <select
        value={language}
        onChange={(event) => setLanguage(event.target.value as typeof language)}
        aria-label="Interface language"
        className="h-10 cursor-pointer appearance-none bg-transparent py-2 pl-3.5 pr-8 outline-none"
      >
        {languages.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-3.5" />
    </div>
  );
}

function CitySwitch({ className = "" }: { className?: string }) {
  const { city, setCity } = useStore();
  const [cities, setCities] = useState<ApiCity[]>([]);

  useEffect(() => {
    let active = true;
    async function loadCities() {
      try {
        const data = await fetchCities();
        if (active) setCities(data);
      } catch {
        if (active) setCities([]);
      }
    }
    void loadCities();
    return () => {
      active = false;
    };
  }, []);

  const options = cities.length
    ? cities.map((item) => item.name)
    : ["Tashkent", "Samarkand", "Bukhara"];

  return (
    <div
      className={`relative inline-flex items-center rounded-full border border-line bg-card text-sm font-bold text-ink/75 transition focus-within:border-blossomdeep focus-within:ring-2 focus-within:ring-blossomdeep/20 hover:border-blossomdeep/50 ${className}`}
    >
      <PinIcon className="pointer-events-none absolute left-3 size-4 text-blossomdeep" />
      <select
        value={city}
        onChange={(event) => setCity(event.target.value)}
        aria-label="Delivery city"
        className="h-10 w-full cursor-pointer appearance-none bg-transparent py-2 pl-9 pr-8 outline-none"
      >
        {options.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-3.5 text-stone" />
    </div>
  );
}

interface AccountMenuProps {
  displayName: string;
  isStaff: boolean;
  unreadCount: number;
  onSignOut: () => void;
}

function AccountMenu({ displayName, isStaff, unreadCount, onSignOut }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const initial = displayName.trim().charAt(0).toUpperCase();

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        aria-label={`Open account menu for ${displayName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={`flex h-10 items-center gap-2 rounded-full px-2 pr-3 text-sm font-bold transition ${
          open ? "bg-blushdeep text-ink" : "bg-blush text-ink hover:bg-blushdeep"
        }`}
      >
        <span className="grid size-7 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white shadow-glow">
          {initial || <UserIcon className="size-4" />}
        </span>
        <span className="max-w-28 truncate">{displayName}</span>
        <ChevronIcon className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 top-[calc(100%+10px)] z-50 w-56 overflow-hidden rounded-2xl border border-line bg-card p-2 text-sm font-bold text-ink shadow-soft"
        >
          <Link
            href="/profile"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition hover:bg-blush"
          >
            <UserIcon className="size-4.5 text-blossomdeep" />
            Profile &amp; orders
          </Link>
          {!isStaff ? (
            <Link
              href="/profile#favorites"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="block rounded-xl px-3 py-2.5 transition hover:bg-blush"
            >
              Saved flowers
            </Link>
          ) : null}
          {isStaff ? (
            <Link
              href="/admin"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between rounded-xl px-3 py-2.5 transition hover:bg-blush"
            >
              <span>Messages</span>
              {unreadCount > 0 ? (
                <span className="grid min-w-5 place-items-center rounded-full bg-blossomdeep px-1.5 text-[11px] leading-5 text-white">
                  {unreadCount}
                </span>
              ) : null}
            </Link>
          ) : null}
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSignOut();
              setOpen(false);
            }}
            className="w-full rounded-xl px-3 py-2.5 text-left text-stone transition hover:bg-blush hover:text-blossomdeep"
          >
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function Header() {
  const { user, name, cartCount, hydrated, language, signOut } = useStore();
  const t = copy[language].nav;
  const [cartOpen, setCartOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adminUnreadCount, setAdminUnreadCount] = useState(0);
  const cartRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cartOpen) return;
    const onClick = (e: MouseEvent) => {
      if (cartRef.current && !cartRef.current.contains(e.target as Node)) {
        setCartOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [cartOpen]);

  const badgeCount = hydrated ? cartCount : 0;
  const displayName = user?.username || name || t.profile;
  const isSignedIn = hydrated && Boolean(user);
  const isStaff = Boolean(user?.is_staff);
  const visibleAdminUnreadCount = isStaff ? adminUnreadCount : 0;

  useEffect(() => {
    if (!hydrated || !isStaff) {
      return;
    }

    let active = true;
    async function loadUnread() {
      try {
        const data = await fetchAdminSupportMessages();
        if (!active) return;
        setAdminUnreadCount(
          data.filter((message) => !message.is_from_admin && !message.is_read).length,
        );
      } catch {
        if (active) setAdminUnreadCount(0);
      }
    }

    void loadUnread();
    const timer = window.setInterval(() => {
      void loadUnread();
    }, 10000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [hydrated, isStaff]);

  return (
    <header
      className={`sticky top-0 bg-card shadow-[0_1px_0_rgb(220_207_210)] ${
        cartOpen ? "z-[70]" : "z-40"
      }`}
    >
      <div className="mx-auto flex h-[66px] max-w-[1250px] items-center gap-5 px-5 sm:px-8 lg:px-0">
        <Link href="/" className="group flex shrink-0 items-center gap-3">
          <span className="text-2xl leading-none transition duration-300 group-hover:rotate-12 sm:text-3xl">
            🌸
          </span>
          <span className="font-display text-2xl font-extrabold tracking-normal text-blossomdeep sm:text-3xl">
            Bloom &amp; Petal
          </span>
        </Link>

        <nav className="ml-auto hidden items-center gap-2 text-base font-bold text-ink/80 lg:flex">
          {!isStaff && (
            <Link
              href="/#catalog"
              className="rounded-full px-3 py-2 transition hover:bg-blush hover:text-blossomdeep"
            >
              {t.shop}
            </Link>
          )}
          {isSignedIn ? (
            <AccountMenu
              displayName={displayName}
              isStaff={isStaff}
              unreadCount={visibleAdminUnreadCount}
              onSignOut={signOut}
            />
          ) : hydrated ? (
            <Link
              href="/profile?mode=login"
              className="flex items-center gap-2 rounded-full bg-blossomdeep px-4 py-2 text-sm font-extrabold text-white transition hover:bg-raspberry"
            >
              <UserIcon className="size-4" />
              {t.login}
            </Link>
          ) : null}
          <CitySwitch />
          <LanguageSwitch />
        </nav>

        <div className="ml-auto flex items-center gap-1.5 lg:ml-0">
          {!isStaff && (
            <div ref={cartRef} className="relative">
              <button
                type="button"
                aria-label={`Cart (${badgeCount} items)`}
                aria-expanded={cartOpen}
                onClick={() => setCartOpen(!cartOpen)}
                className={`relative grid size-10 place-items-center rounded-full text-ink/65 transition hover:bg-blush hover:text-blossomdeep ${
                  cartOpen ? "bg-blush text-blossomdeep" : ""
                }`}
              >
                <CartIcon className="size-5.5" />
                {badgeCount > 0 && (
                  <span
                    key={badgeCount}
                    className="absolute right-0 top-0 grid min-w-5 animate-pop place-items-center rounded-full bg-blossomdeep px-1 text-[10px] font-bold text-white"
                  >
                    {badgeCount}
                  </span>
                )}
              </button>
              {cartOpen && <CartDropdown onClose={() => setCartOpen(false)} />}
            </div>
          )}

          <button
            type="button"
            aria-label="Open menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
            className="grid size-12 place-items-center rounded-full text-blossomdeep transition hover:bg-blush lg:hidden"
          >
            <MenuIcon className="size-6" />
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="border-t border-line bg-card px-5 py-4 shadow-soft lg:hidden">
          <nav className="mx-auto flex max-w-[1480px] flex-col gap-3 text-base font-bold">
            {!isStaff && (
              <Link
                href="/#catalog"
                onClick={() => setMenuOpen(false)}
                className="rounded-2xl px-3 py-2 transition hover:bg-blush"
              >
                {t.shop}
              </Link>
            )}
            <Link
              href={isSignedIn ? "/profile" : "/profile?mode=login"}
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 rounded-2xl px-3 py-2 transition hover:bg-blush"
            >
              {isSignedIn && (
                <span className="grid size-8 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white">
                  {displayName.trim().charAt(0).toUpperCase()}
                </span>
              )}
              {isSignedIn ? displayName : t.login}
            </Link>
            {isSignedIn && isStaff && (
              <Link
                href="/admin"
                onClick={() => setMenuOpen(false)}
                className="flex items-center justify-between rounded-2xl px-3 py-2 transition hover:bg-blush"
              >
                <span>Messages</span>
                {visibleAdminUnreadCount > 0 && (
                  <span className="grid min-w-6 place-items-center rounded-full bg-blossomdeep px-2 text-xs font-extrabold leading-6 text-white">
                    {visibleAdminUnreadCount}
                  </span>
                )}
              </Link>
            )}
            {isSignedIn && (
              <button
                type="button"
                onClick={() => {
                  signOut();
                  setMenuOpen(false);
                }}
                className="rounded-full border border-line px-5 py-3 text-left font-extrabold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
              >
                Sign out
              </button>
            )}
            <div className="pt-1">
              <CitySwitch className="w-full" />
            </div>
            <div className="pt-1">
              <LanguageSwitch />
            </div>
            {isSignedIn && !isStaff && (
              <Link
                href="/profile#favorites"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 rounded-2xl px-3 py-2 transition hover:bg-blush sm:hidden"
              >
                <UserIcon className="size-5" />
                {t.favorites}
              </Link>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
