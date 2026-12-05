"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchCities,
  fetchDeliveryZones,
  fetchPaymentConfiguration,
  type ApiCity,
  type ApiDeliveryZone,
  type ApiPaymentOption,
} from "@/lib/api";

export type DeliveryPricingError = "unknownCity" | "pricingFailed";

export type DeliveryPricing =
  | { city: string; config: ApiCity; zones: ApiDeliveryZone[] }
  | { city: string; error: DeliveryPricingError };

function cityToSlug(city: string) {
  return city
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** City delivery fee and zones, loaded each time checkout opens. */
export function useDeliveryPricing(active: boolean, city: string) {
  const [pricing, setPricing] = useState<DeliveryPricing | null>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;

    async function load() {
      try {
        const cities = await fetchCities();
        if (!current) return;
        const config =
          cities.find((item) => item.name === city) ??
          cities.find((item) => item.slug === cityToSlug(city));
        if (!config) {
          setPricing({ city, error: "unknownCity" });
          return;
        }
        const zones = await fetchDeliveryZones(config.slug);
        if (current) setPricing({ city, config, zones });
      } catch {
        if (current) setPricing({ city, error: "pricingFailed" });
      }
    }

    void load();
    return () => {
      current = false;
    };
  }, [active, city]);

  const reset = useCallback(() => setPricing(null), []);
  return { pricing: pricing?.city === city ? pricing : null, reset };
}

export const FALLBACK_PAYMENT_OPTIONS: ApiPaymentOption[] = [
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

/** Enabled payment methods; cash stays available when card setup cannot load. */
export function usePaymentOptions(active: boolean, syncPaymentRate: (rate: string) => void) {
  const [options, setOptions] = useState<ApiPaymentOption[]>(FALLBACK_PAYMENT_OPTIONS);
  const [selectedId, setSelectedId] = useState<ApiPaymentOption["id"]>("cash");
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!active) return;
    let current = true;
    void fetchPaymentConfiguration()
      .then((configuration) => {
        syncPaymentRate(configuration.uzs_per_price_unit);
        const methods = configuration.methods.filter((method) => method.enabled);
        if (!current || methods.length === 0) return;
        setOptions(methods);
        setSelectedId((selected) =>
          methods.some((method) => method.id === selected && method.enabled)
            ? selected
            : (methods.find((method) => method.enabled)?.id ?? "cash"),
        );
      })
      .catch(() => {
        if (!current) return;
        setOptions(FALLBACK_PAYMENT_OPTIONS);
        setSelectedId("cash");
        setUnavailable(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [active, syncPaymentRate]);

  /** Marks the options as loading; call right before checkout opens. */
  const begin = useCallback(() => {
    setLoading(true);
    setUnavailable(false);
  }, []);

  const selected =
    options.find((method) => method.id === selectedId && method.enabled) ??
    options.find((method) => method.enabled);

  return { options, selectedId, select: setSelectedId, selected, loading, unavailable, begin };
}

export type PaymentOptionsState = ReturnType<typeof usePaymentOptions>;
