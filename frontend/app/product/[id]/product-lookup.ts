import { API_BASE, type ApiProductDetail } from "@/lib/api";
import { productFromDetail } from "@/lib/catalog";
import type { Product } from "@/lib/types";

/**
 * How long a server render waits for the product. A slower backend hands the
 * page to the browser, which shows its own loading state and keeps trying.
 */
export const PRODUCT_LOOKUP_TIMEOUT_MS = 3000;

export type ProductLookup =
  | { status: "found"; product: Product; fetchedAt: number }
  | { status: "missing" }
  | { status: "unavailable" };

function isProductDetail(value: unknown): value is ApiProductDetail {
  if (!value || typeof value !== "object") return false;
  const detail = value as Partial<ApiProductDetail>;
  return (
    typeof detail.id === "number" &&
    typeof detail.slug === "string" &&
    typeof detail.name === "string" &&
    (typeof detail.price === "string" || typeof detail.price === "number")
  );
}

/**
 * Public product lookup for server rendering. It never sends credentials and
 * never substitutes bundled sample data: anything other than a product or a
 * 404 is reported as "unavailable".
 */
export async function lookupProduct(
  id: string,
  timeoutMs = PRODUCT_LOOKUP_TIMEOUT_MS,
): Promise<ProductLookup> {
  try {
    const response = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}/`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) return { status: "missing" };
    if (!response.ok) return { status: "unavailable" };
    const body: unknown = await response.json();
    if (!isProductDetail(body)) return { status: "unavailable" };
    return { status: "found", product: productFromDetail(body), fetchedAt: Date.now() };
  } catch {
    // Network failure, timeout or an unreadable body.
    return { status: "unavailable" };
  }
}
