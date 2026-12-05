import type { ApiCity } from "./api";

/** Cities the API serves: the list endpoint returns active ones, this guards older data. */
export function activeCities(cities: ApiCity[]): ApiCity[] {
  return cities.filter((city) => city.is_active !== false);
}

/** Matches a stored city (a display name, or a slug in older data) to a served city. */
export function findServedCity(cities: ApiCity[], value: string): ApiCity | undefined {
  const wanted = value.trim().toLowerCase();
  if (!wanted) return undefined;
  return cities.find(
    (city) => city.name.toLowerCase() === wanted || city.slug.toLowerCase() === wanted,
  );
}

/**
 * The display name a stored city preference should become so the catalog and
 * checkout can serve it: the served name it matches, or the first served city
 * when it matches none. Null when nothing is served (keep the stored value).
 */
export function servedCityName(cities: ApiCity[], value: string): string | null {
  const served = activeCities(cities);
  if (served.length === 0) return null;
  return (findServedCity(served, value) ?? served[0]).name;
}
