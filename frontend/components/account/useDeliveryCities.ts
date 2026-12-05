"use client";

import { useEffect, useState } from "react";
import { fetchCities, type ApiCity } from "@/lib/api";

export type DeliveryCities =
  | { status: "loading"; cities: ApiCity[] }
  | { status: "ready"; cities: ApiCity[] }
  | { status: "error"; cities: ApiCity[] };

/** Active delivery cities from the same endpoint the header and checkout use. */
export function useDeliveryCities(enabled = true): DeliveryCities {
  const [state, setState] = useState<DeliveryCities>({ status: "loading", cities: [] });

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetchCities().then(
      (cities) => {
        if (active) {
          setState({ status: "ready", cities: cities.filter((city) => city.is_active !== false) });
        }
      },
      () => {
        if (active) setState({ status: "error", cities: [] });
      },
    );
    return () => {
      active = false;
    };
  }, [enabled]);

  return state;
}

/** Matches a stored city (a display name, or a slug in older data) to a served city. */
export function findDeliveryCity(cities: ApiCity[], value: string) {
  const wanted = value.trim().toLowerCase();
  if (!wanted) return undefined;
  return cities.find(
    (city) => city.name.toLowerCase() === wanted || city.slug.toLowerCase() === wanted,
  );
}
