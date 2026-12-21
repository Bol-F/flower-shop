"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiErrorMessage } from "@/lib/api";
import { calculateDeliveryFee } from "@/lib/delivery";
import { usePriceFormatter, useStore } from "@/lib/store";
import type { DeliveryMapValue } from "../DeliveryMapPicker";
import { ArrowRightIcon, CloseIcon } from "../icons";
import CartLines from "./CartLines";
import {
  CHECKOUT_ERROR_ID,
  isCartConflict,
  serverErrorFields,
  type CheckoutError,
  type CheckoutField,
} from "./checkoutErrors";
import { checkoutCopy, itemCount, paymentOptionText } from "./checkoutText";
import DeliveryDetails from "./DeliveryDetails";
import EmptyCart from "./EmptyCart";
import OrderConfirmation from "./OrderConfirmation";
import OrderSummary from "./OrderSummary";
import PaymentMethodPicker from "./PaymentMethodPicker";
import PromoCodeField from "./PromoCodeField";
import RecipientDetails, { type RecipientDraft } from "./RecipientDetails";
import { errorBox, primaryButton, secondaryButton } from "./ui";
import { useDeliveryPricing, usePaymentOptions } from "./useCheckoutOptions";
import { useCheckoutSubmission } from "./useCheckoutSubmission";
import { usePromoCode } from "./usePromoCode";
import { useDeliverySchedule } from "./useDeliverySchedule";

interface Props {
  onClose: () => void;
}

/**
 * The checkout draft (address, phones, gift note) and a created order with its
 * payment link belong to one account: a sign-in, sign-out or account switch
 * (here or in another tab) starts a fresh drawer instead of carrying them over.
 */
export default function CartDrawer({ onClose }: Props) {
  const { user } = useStore();
  return <CartDrawerPanel key={user ? `account:${user.id}` : "guest"} onClose={onClose} />;
}

function CartDrawerPanel({ onClose }: Props) {
  const formatPrice = usePriceFormatter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const checkoutButtonRef = useRef<HTMLButtonElement>(null);
  const returningToCart = useRef(false);
  const {
    cartLines,
    cartCount,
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
  const { cart: cartText, checkout: t } = checkoutCopy(language);

  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [location, setLocation] = useState<DeliveryMapValue>({
    address: user?.address ?? "",
    lat: null,
    lng: null,
  });
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [recipient, setRecipient] = useState<RecipientDraft>({
    sendAsGift: false,
    name: user?.username ?? "",
    phone: user?.phone ?? "",
    giftNote: "",
    callBeforeDelivery: true,
    courierNote: "",
    showCourierNote: false,
  });
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [selectedZoneId, setSelectedZoneId] = useState<number | null>(null);
  const [error, setError] = useState<CheckoutError | null>(null);

  const schedule = useDeliverySchedule(checkoutOpen);
  const { pricing, reset: resetPricing } = useDeliveryPricing(checkoutOpen, city);
  const payment = usePaymentOptions(checkoutOpen, syncPaymentRate);
  const submission = useCheckoutSubmission({ text: t, clearCart, showToast });

  const total = cartLines.reduce((sum, item) => sum + item.subtotal, 0);
  const promo = usePromoCode(total.toFixed(2));
  const selectedPayment = payment.selected;
  const deliveryFailure = pricing && "error" in pricing ? pricing.error : null;
  const deliveryConfig = pricing && "config" in pricing ? pricing : null;
  const zones = deliveryConfig?.zones ?? [];
  const selectedZone = zones.find((zone) => zone.id === selectedZoneId) ?? zones[0] ?? null;
  const deliveryFee = deliveryConfig
    ? calculateDeliveryFee(total, {
        fee: Number(selectedZone?.fee ?? deliveryConfig.config.default_delivery_fee),
        freeDeliveryThreshold: Number(deliveryConfig.config.free_delivery_threshold),
      })
    : null;
  const payableEstimate =
    deliveryFee === null
      ? null
      : Number(Math.max(total + deliveryFee - promo.discount, 0).toFixed(2));
  const formattedTotal = payableEstimate === null ? "—" : formatPrice(payableEstimate, currency);
  const noPaymentExpected = payableEstimate === 0;
  const invalid = (field: CheckoutField) => Boolean(error?.fields.includes(field));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  // Closing unmounts the drawer, so an order in flight would lose its
  // confirmation and payment link. Keep it open until createOrder settles.
  function requestClose() {
    if (!submission.isSubmitting()) onClose();
  }

  function openCheckout() {
    if (cartLoading || cartSyncBlocked) return;
    schedule.prepareForOpen();
    resetPricing();
    payment.begin();
    setError(null);
    setCheckoutOpen(true);
  }

  useEffect(() => {
    if (!checkoutOpen && returningToCart.current) {
      returningToCart.current = false;
      checkoutButtonRef.current?.focus();
    }
  }, [checkoutOpen]);

  function closeCheckout() {
    returningToCart.current = true;
    setError(null);
    setCheckoutOpen(false);
  }

  async function onApplyPromo() {
    if (promo.loading) return;
    setError(null);
    const result = await promo.apply();
    if (!result.ok) {
      setError({ text: apiErrorMessage(result.error, t.errors.promoFailed), fields: ["promo"] });
    }
  }

  function validate(): CheckoutError | null {
    const fail = (key: keyof typeof t.errors, fields: CheckoutField[] = []) => ({
      text: t.errors[key],
      fields,
    });
    if (!user) return fail("signIn");
    if (cartLoading || cartSyncBlocked) return fail("syncCart");
    if (!deliveryConfig || payableEstimate === null) {
      return fail(deliveryFailure ?? "waitPricing");
    }
    if (!location.address.trim()) return fail("addressRequired", ["address"]);
    if (!phone.trim()) return fail("phoneRequired", ["phone"]);
    if (recipient.sendAsGift && (!recipient.name.trim() || !recipient.phone.trim())) {
      const fields: CheckoutField[] = [];
      if (!recipient.name.trim()) fields.push("recipientName");
      if (!recipient.phone.trim()) fields.push("recipientPhone");
      return fail("recipientRequired", fields);
    }
    if (!schedule.date || !schedule.slot || !schedule.confirmSlot(new Date())) {
      return fail("chooseSlot", ["time"]);
    }
    if (!selectedPayment?.enabled) return fail("paymentRequired", ["payment"]);
    if (promo.unapplied) {
      return fail("promoNotApplied", ["promo"]);
    }
    return null;
  }

  async function onCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submission.isSubmitting()) return;
    setError(null);
    const problem = validate();
    if (problem || !user || !deliveryConfig || payableEstimate === null || !selectedPayment) {
      setError(problem);
      return;
    }

    const address = location.address.trim();
    const result = await submission.submit(
      {
        checkout_quote: {
          items: Object.fromEntries(cartLines.map(({ product, qty }) => [product.id, qty])),
          total: payableEstimate.toFixed(2),
        },
        shipping_address: address,
        phone: phone.trim(),
        payment_method: selectedPayment.payment_method,
        delivery_address: address,
        delivery_lat: location.lat,
        delivery_lng: location.lng,
        delivery_date: schedule.date,
        delivery_time_slot: schedule.slot,
        delivery_zone_id: selectedZone?.id ?? null,
        city_slug: deliveryConfig.config.slug,
        promo_code: promo.trimmed,
        recipient_name: recipient.sendAsGift ? recipient.name.trim() : user.username || "Recipient",
        recipient_phone: recipient.sendAsGift ? recipient.phone.trim() : phone.trim(),
        gift_note: recipient.giftNote.trim(),
        call_recipient_before_delivery: recipient.sendAsGift && recipient.callBeforeDelivery,
        notes: recipient.courierNote.trim(),
      },
      {
        userId: user.id,
        provider: selectedPayment.provider,
        onCreated: () => setCheckoutOpen(false),
      },
    );
    if (result.ok) return;

    const text = apiErrorMessage(result.error, t.errors.orderFailed);
    if (isCartConflict(result.error)) {
      // Stock, availability or price changed on the server (or the cart was
      // already ordered): show the refreshed cart, with per-line stock notes,
      // before another attempt. Field errors stay on the form instead.
      setError({ text, fields: [] });
      setCheckoutOpen(false);
      if (result.error.status === 409) promo.discardQuote();
      await reloadCart();
      return;
    }
    setError({ text, fields: serverErrorFields(result.error) });
  }

  const errorText = error?.text ?? "";
  const pricingText = checkoutOpen && deliveryFailure ? t.errors[deliveryFailure] : "";
  const message = errorText || cartError || pricingText;
  const messageBlock = (
    <>
      {message && (
        <p id={CHECKOUT_ERROR_ID} role="alert" className={`mt-4 ${errorBox}`}>
          {message}
        </p>
      )}
      {cartError && user && (
        <button
          type="button"
          disabled={cartLoading}
          onClick={() => void reloadCart()}
          className={`mt-3 w-full ${secondaryButton}`}
        >
          {cartText.retrySync}
        </button>
      )}
    </>
  );

  // The store portals its fixed toast into the dialog. Reserve a row below
  // the scrolling body so it cannot cover a field or the order button.
  const editingCheckout = checkoutOpen && !submission.createdOrder && cartLines.length > 0;
  return (
    <dialog
      ref={dialogRef}
      id="cart-dialog"
      aria-modal="true"
      aria-labelledby="cart-title"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          requestClose();
      }}
      className={`fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-none flex-col overflow-hidden bg-card p-0 text-ink shadow-lift backdrop:bg-pinedeep/45 open:flex [&>.fixed]:static [&>.fixed]:shrink-0 [&>.fixed:has(button)]:pb-4 ${
        checkoutOpen
          ? showMapPicker
            ? "sm:w-[min(66rem,calc(100vw-2rem))]"
            : "sm:w-[min(62rem,calc(100vw-2rem))]"
          : submission.createdOrder
            ? "sm:w-[min(30rem,calc(100vw-2rem))]"
            : "sm:w-[min(28rem,calc(100vw-2rem))]"
      }`}
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-line bg-paper px-4 py-3 sm:px-7 sm:py-4">
        {editingCheckout && (
          <button
            type="button"
            onClick={closeCheckout}
            disabled={submission.submitting}
            aria-label={t.back}
            title={t.back}
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-pine hover:bg-field disabled:opacity-50"
          >
            <ArrowRightIcon className="size-5 rotate-180" />
          </button>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3">
          <h2
            id="cart-title"
            className="min-w-0 font-display text-2xl leading-tight tracking-tight text-pinedeep [overflow-wrap:anywhere] sm:text-3xl"
          >
            {editingCheckout ? cartText.checkout : cartText.title}
          </h2>
          {cartCount > 0 && !submission.createdOrder && (
            <span className="shrink-0 text-sm text-stone" aria-live="polite">
              {itemCount(language, cartCount, cartText.items)}
            </span>
          )}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          aria-label={cartText.close}
          disabled={submission.submitting}
          onClick={requestClose}
          className="ml-auto grid size-11 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-field disabled:cursor-wait disabled:opacity-50"
        >
          <CloseIcon className="size-5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-7">
        {submission.createdOrder ? (
          <OrderConfirmation
            text={t.confirmation}
            createdOrder={submission.createdOrder}
            createdPayment={submission.createdPayment}
            testPaying={submission.testPaying}
            paymentPreparing={submission.paymentPreparing}
            testPayError={submission.paymentError}
            onPayTestOrder={submission.payCreatedTestOrder}
            onContinuePayment={submission.continuePayment}
            onRetryPayment={submission.retryPayment}
            onClose={onClose}
          />
        ) : cartLines.length === 0 ? (
          <EmptyCart
            text={cartText}
            loading={cartLoading}
            signedIn={Boolean(user)}
            syncError={cartError}
            checkoutError={errorText}
            onRetrySync={() => void reloadCart()}
            onClose={onClose}
          />
        ) : (
          <>
            <CartLines
              lines={cartLines}
              text={cartText}
              currency={currency}
              formatPrice={formatPrice}
              onQuantityChange={setCartQty}
              onRemove={removeFromCart}
              onNavigate={requestClose}
              disabled={submission.submitting}
            />

            {!checkoutOpen ? (
              <div className="mt-auto pt-6">
                <div className="rounded-md bg-paper p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-stone">{cartText.subtotal}</span>
                    <span className="text-xl font-semibold tabular-nums text-pinedeep">
                      {formatPrice(total, currency)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-stone">{cartText.deliveryAtCheckout}</p>
                </div>
                {messageBlock}
                {user ? (
                  <button
                    type="button"
                    ref={checkoutButtonRef}
                    onClick={openCheckout}
                    disabled={cartLoading || cartSyncBlocked}
                    className={`mt-4 w-full ${primaryButton}`}
                  >
                    {cartText.checkout}
                    <ArrowRightIcon className="ml-3 size-4 shrink-0" />
                  </button>
                ) : (
                  <Link
                    href="/profile?mode=login"
                    onClick={onClose}
                    className={`mt-4 w-full ${primaryButton}`}
                  >
                    {cartText.signInToCheckout}
                  </Link>
                )}
              </div>
            ) : (
              <form
                onSubmit={onCheckout}
                className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(20rem,.85fr)]"
              >
                <div className="flex items-baseline justify-end gap-3 border-b border-line py-3 lg:col-span-2">
                  <span className="text-sm text-stone">
                    {cartText.total}{" "}
                    <span className="text-xl font-semibold tabular-nums text-pinedeep">
                      {formattedTotal}
                    </span>
                  </span>
                </div>

                <div className="grid min-w-0 content-start gap-8">
                  <DeliveryDetails
                    text={t}
                    location={location}
                    onLocationChange={setLocation}
                    showMap={showMapPicker}
                    onToggleMap={() => setShowMapPicker((open) => !open)}
                    phone={phone}
                    onPhoneChange={setPhone}
                    schedule={schedule}
                    zones={zones}
                    selectedZone={selectedZone}
                    onZoneChange={setSelectedZoneId}
                    pricingStatus={deliveryConfig ? "ready" : deliveryFailure ? "error" : "loading"}
                    invalid={invalid}
                  />
                  <RecipientDetails
                    text={t}
                    value={recipient}
                    onChange={(patch) => setRecipient((current) => ({ ...current, ...patch }))}
                    invalid={invalid}
                  />
                </div>

                <div className="grid min-w-0 content-start gap-5 border-t border-line pt-6 lg:sticky lg:top-4 lg:self-start lg:border-t-0 lg:pt-0">
                  <PaymentMethodPicker
                    text={t}
                    options={payment.options}
                    selectedId={selectedPayment?.id ?? payment.selectedId}
                    onSelect={payment.select}
                    loading={payment.loading}
                    unavailable={payment.unavailable}
                    invalid={invalid("payment")}
                  />

                  <PromoCodeField
                    text={t}
                    value={promo.code}
                    onChange={(code) => {
                      promo.change(code);
                      setError(null);
                    }}
                    onApply={() => void onApplyPromo()}
                    loading={promo.loading}
                    appliedCode={promo.appliedCode}
                    invalid={invalid("promo")}
                  />

                  <OrderSummary
                    cartText={cartText}
                    text={t}
                    currency={currency}
                    formatPrice={formatPrice}
                    subtotal={total}
                    deliveryFee={deliveryFee}
                    deliveryFailed={Boolean(deliveryFailure)}
                    zoneName={selectedZone?.name ?? null}
                    promoDiscount={promo.discount}
                    paymentLabel={
                      noPaymentExpected
                        ? t.noPaymentDue
                        : payment.loading
                          ? t.loading
                          : selectedPayment?.enabled
                            ? paymentOptionText(selectedPayment, t).label
                            : t.unavailable
                    }
                    formattedTotal={formattedTotal}
                  />

                  <div>
                    {messageBlock}
                    <div className="flex">
                      <button
                        type="submit"
                        disabled={
                          submission.submitting ||
                          cartLoading ||
                          cartSyncBlocked ||
                          !deliveryConfig ||
                          payment.loading ||
                          promo.loading ||
                          !selectedPayment?.enabled
                        }
                        className={`flex-1 ${primaryButton}`}
                      >
                        {submission.submitting
                          ? t.placing
                          : noPaymentExpected
                            ? t.placeOrder
                            : selectedPayment?.provider === "cash"
                              ? t.placeCashOrder
                              : t.continueToCard}
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
