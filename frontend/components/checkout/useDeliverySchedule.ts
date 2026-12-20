"use client";

import { useEffect, useState } from "react";
import type { DeliveryTimeSlot } from "@/lib/delivery";
import {
  availableDeliverySlots,
  defaultDeliverySelection,
  deliveryDateFromNow,
  latestDeliveryDate,
  preferredDeliverySlot,
} from "@/lib/delivery-slots";

export type DeliveryDayMode = "today" | "tomorrow" | "custom";

function relativeDeliveryDate(mode: Exclude<DeliveryDayMode, "custom">, now = new Date()): string {
  return deliveryDateFromNow(mode === "tomorrow" ? 1 : 0, now);
}

/** Delivery day, date and Tashkent time slot, kept valid as the clock moves. */
export function useDeliverySchedule(active: boolean) {
  const [initial] = useState(defaultDeliverySelection);
  const [now, setNow] = useState(() => new Date());
  const [dayMode, setDayMode] = useState<DeliveryDayMode>(initial.day);
  const [date, setDate] = useState(initial.date);
  const [slot, setSlot] = useState<DeliveryTimeSlot>(initial.slot);

  useEffect(() => {
    if (!active) return;
    const refreshClock = () => setNow(new Date());
    const timer = window.setInterval(refreshClock, 30_000);
    window.addEventListener("focus", refreshClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshClock);
    };
  }, [active]);

  const availableSlots = availableDeliverySlots(date, now);

  /** Moves an expired selection forward before checkout is shown. */
  function prepareForOpen() {
    const current = new Date();
    const slots = availableDeliverySlots(date, current);
    if (slots.length === 0) {
      const next = defaultDeliverySelection(current);
      setDayMode(next.day);
      setDate(next.date);
      setSlot(next.slot);
    } else if (!slots.includes(slot)) {
      setSlot(preferredDeliverySlot(date, current)!);
    }
    setNow(current);
  }

  function changeDate(mode: DeliveryDayMode, customDate = date) {
    const current = new Date();
    const nextDate = mode === "custom" ? customDate : relativeDeliveryDate(mode, current);
    const slots = availableDeliverySlots(nextDate, current);
    setNow(current);
    setDayMode(mode);
    setDate(nextDate);
    if (!slots.includes(slot) && slots.length > 0) {
      setSlot(preferredDeliverySlot(nextDate, current)!);
    }
  }

  /** Re-checks the slot at submit time; refreshes the clock when it is too late. */
  function confirmSlot(at: Date): boolean {
    if (availableDeliverySlots(date, at).includes(slot)) return true;
    setNow(at);
    return false;
  }

  return {
    dayMode,
    date,
    slot,
    setSlot,
    availableSlots,
    hasSelectedSlot: availableSlots.includes(slot),
    todayAvailable: availableDeliverySlots(relativeDeliveryDate("today", now), now).length > 0,
    minDate: defaultDeliverySelection(now).date,
    maxDate: latestDeliveryDate(now),
    prepareForOpen,
    changeDate,
    confirmSlot,
  };
}

export type DeliverySchedule = ReturnType<typeof useDeliverySchedule>;
