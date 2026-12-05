import { describe, expect, it } from "vitest";
import type { ApiCity } from "./api";
import { activeCities, findServedCity, servedCityName } from "./cities";

const city = (name: string, isActive = true): ApiCity => ({
  id: name.length,
  name,
  slug: name.toLowerCase(),
  country: "Uzbekistan",
  currency: "UZS",
  is_active: isActive,
  default_delivery_fee: "5.00",
  free_delivery_threshold: "100.00",
});

describe("served cities", () => {
  const cities = [city("Tashkent"), city("Samarkand", false)];

  it("ignores inactive cities", () => {
    expect(activeCities(cities).map((item) => item.name)).toEqual(["Tashkent"]);
  });

  it("matches a stored name or slug regardless of case and spacing", () => {
    expect(findServedCity(cities, " tashkent ")?.name).toBe("Tashkent");
    expect(findServedCity(cities, "TASHKENT")?.name).toBe("Tashkent");
    expect(findServedCity(cities, "")).toBeUndefined();
  });

  it("turns an unserved choice into the first served city", () => {
    expect(servedCityName(cities, "Samarkand")).toBe("Tashkent");
    expect(servedCityName(cities, "Bukhara")).toBe("Tashkent");
    expect(servedCityName(cities, "tashkent")).toBe("Tashkent");
  });

  it("keeps the stored choice when no city is served", () => {
    expect(servedCityName([], "Samarkand")).toBeNull();
    expect(servedCityName([city("Samarkand", false)], "Samarkand")).toBeNull();
  });
});
