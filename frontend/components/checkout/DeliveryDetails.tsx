"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import type { ApiDeliveryZone } from "@/lib/api";
import type { DeliveryTimeSlot } from "@/lib/delivery";
import type { DeliveryMapValue } from "../DeliveryMapPicker";
import { CHECKOUT_ERROR_ID, type CheckoutField } from "./checkoutErrors";
import type { CheckoutCopy } from "./checkoutText";
import { fieldHint, fieldLabel, inputClass, noticeBox, sectionTitle, textButton } from "./ui";
import type { DeliveryDayMode, DeliverySchedule } from "./useDeliverySchedule";

const DeliveryMapPicker = dynamic(() => import("../DeliveryMapPicker"), { ssr: false });

interface Props {
  text: CheckoutCopy;
  location: DeliveryMapValue;
  onLocationChange: (value: DeliveryMapValue) => void;
  showMap: boolean;
  onToggleMap: () => void;
  phone: string;
  onPhoneChange: (phone: string) => void;
  schedule: DeliverySchedule;
  zones: ApiDeliveryZone[];
  selectedZone: ApiDeliveryZone | null;
  onZoneChange: (zoneId: number) => void;
  pricingStatus: "loading" | "ready" | "error";
  invalid: (field: CheckoutField) => boolean;
}

/** Address (typed or picked on the map), phone, day, zone and time slot. */
export default function DeliveryDetails({
  text,
  location,
  onLocationChange,
  showMap,
  onToggleMap,
  phone,
  onPhoneChange,
  schedule,
  zones,
  selectedZone,
  onZoneChange,
  pricingStatus,
  invalid,
}: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const errorFor = (field: CheckoutField) =>
    invalid(field) ? { "aria-invalid": true, "aria-describedby": CHECKOUT_ERROR_ID } : {};

  return (
    <section aria-labelledby="checkout-delivery-title" className="grid min-w-0 gap-4">
      <h3 ref={headingRef} tabIndex={-1} id="checkout-delivery-title" className={sectionTitle}>
        {text.delivery}
      </h3>

      <div>
        <div className="-mt-2 flex flex-wrap items-center justify-between gap-x-3">
          <label htmlFor="checkout-address" className={fieldLabel}>
            {text.address}
          </label>
          <button type="button" onClick={onToggleMap} className={textButton}>
            {showMap ? text.typeAddress : text.chooseOnMap}
          </button>
        </div>
        {showMap ? (
          <DeliveryMapPicker
            value={location}
            onChange={onLocationChange}
            inputId="checkout-address"
            labels={text.map}
            invalid={invalid("address")}
            describedBy={invalid("address") ? CHECKOUT_ERROR_ID : undefined}
          />
        ) : (
          <input
            id="checkout-address"
            required
            autoComplete="street-address"
            value={location.address}
            onChange={(event) =>
              onLocationChange({ address: event.target.value, lat: null, lng: null })
            }
            placeholder={text.addressPlaceholder}
            className={inputClass}
            {...errorFor("address")}
          />
        )}
      </div>

      <div>
        <label htmlFor="checkout-phone" className={`mb-1.5 ${fieldLabel}`}>
          {text.phone}
        </label>
        <input
          id="checkout-phone"
          type="tel"
          autoComplete="tel"
          required
          value={phone}
          onChange={(event) => onPhoneChange(event.target.value)}
          placeholder="+998 90 123 45 67"
          className={inputClass}
          {...errorFor("phone")}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="checkout-day" className={`mb-1.5 ${fieldLabel}`}>
            {text.day}
          </label>
          <select
            id="checkout-day"
            value={schedule.dayMode}
            onChange={(event) => schedule.changeDate(event.target.value as DeliveryDayMode)}
            className={`form-picker ${inputClass}`}
            {...errorFor("date")}
          >
            <option value="today" disabled={!schedule.todayAvailable}>
              {text.today}
            </option>
            <option value="tomorrow">{text.tomorrow}</option>
            <option value="custom">{text.chooseDate}</option>
          </select>
        </div>

        <div>
          <label htmlFor="checkout-zone" className={`mb-1.5 ${fieldLabel}`}>
            {text.zone}
          </label>
          <select
            id="checkout-zone"
            value={selectedZone?.id ?? ""}
            disabled={zones.length === 0}
            onChange={(event) => onZoneChange(Number(event.target.value))}
            className={`form-picker ${inputClass}`}
            {...errorFor("zone")}
          >
            {zones.length === 0 && (
              <option value="">
                {pricingStatus === "ready"
                  ? text.standardDelivery
                  : pricingStatus === "error"
                    ? text.zoneUnavailable
                    : text.loading}
              </option>
            )}
            {zones.map((zone) => (
              <option key={zone.id} value={zone.id}>
                {zone.name}
              </option>
            ))}
          </select>
        </div>

        {schedule.dayMode === "custom" && (
          <div>
            <label htmlFor="checkout-date" className={`mb-1.5 ${fieldLabel}`}>
              {text.date}
            </label>
            <input
              id="checkout-date"
              required
              type="date"
              min={schedule.minDate}
              max={schedule.maxDate}
              value={schedule.date}
              onChange={(event) => schedule.changeDate("custom", event.target.value)}
              className={inputClass}
              {...errorFor("date")}
            />
          </div>
        )}

        <div>
          <label htmlFor="checkout-time" className={`mb-1.5 ${fieldLabel}`}>
            {text.time}
          </label>
          <select
            id="checkout-time"
            value={schedule.hasSelectedSlot ? schedule.slot : ""}
            onChange={(event) => schedule.setSlot(event.target.value as DeliveryTimeSlot)}
            aria-invalid={invalid("time") || undefined}
            aria-describedby={
              invalid("time") ? `checkout-time-hint ${CHECKOUT_ERROR_ID}` : "checkout-time-hint"
            }
            className={`form-picker ${inputClass}`}
          >
            {!schedule.hasSelectedSlot && (
              <option value="" disabled>
                {text.chooseTime}
              </option>
            )}
            {schedule.availableSlots.map((slot) => (
              <option key={slot} value={slot}>
                {slot}
              </option>
            ))}
          </select>
          <p id="checkout-time-hint" className={fieldHint}>
            {text.timeHint}
          </p>
        </div>
      </div>

      {selectedZone?.requires_manual_confirmation && <p className={noticeBox}>{text.manualZone}</p>}
    </section>
  );
}
