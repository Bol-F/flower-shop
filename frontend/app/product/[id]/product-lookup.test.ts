import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiProductDetail } from "@/lib/api";
import { lookupProduct } from "./product-lookup";

const detail: ApiProductDetail = {
  id: 7,
  name: "Garden Roses",
  slug: "garden-roses",
  price: "31.50",
  image: null,
  category_name: "Roses",
  city_name: "Tashkent",
  city_slug: "tashkent",
  vendor_name: "Studio Lola",
  vendor_slug: "studio-lola",
  stock_quantity: 4,
  is_available: true,
  is_in_stock: true,
  is_low_stock: false,
  stock_status: "in_stock",
  rating_average: null,
  rating_count: 0,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
  description: "Garden roses tied by hand.",
  category: {
    id: 1,
    name: "Roses",
    slug: "roses",
    description: "",
    image: null,
    product_count: 1,
  },
  stock: 4,
  low_stock_threshold: 2,
};

describe("server product lookup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps a live product and records when it was fetched", async () => {
    const fetchMock = vi.fn(async () => Response.json(detail));
    vi.stubGlobal("fetch", fetchMock);

    const result = await lookupProduct("garden-roses");

    expect(result).toMatchObject({
      status: "found",
      product: { id: "garden-roses", source: "api", price: 31.5, shop: "Studio Lola", stock: 4 },
    });
    expect(result.status === "found" && typeof result.fetchedAt).toBe("number");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/products\/garden-roses\/$/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
  });

  it("reports a missing product so the route can answer 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ detail: "Not found." }, { status: 404 })),
    );

    expect(await lookupProduct("gone")).toEqual({ status: "missing" });
  });

  it.each([
    ["a server error", () => Response.json({ detail: "Server error" }, { status: 500 })],
    ["an unexpected body", () => Response.json({ unexpected: true })],
  ])("never substitutes bundled sample data for %s", async (_label, respond) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond()),
    );

    // "pink-rose-harmony" is a bundled sample id; an outage must not revive it.
    expect(await lookupProduct("pink-rose-harmony")).toEqual({ status: "unavailable" });
  });

  it("treats a network failure as unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    expect(await lookupProduct("garden-roses")).toEqual({ status: "unavailable" });
  });

  it("stops waiting for a slow backend after the timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );

    const started = Date.now();
    expect(await lookupProduct("garden-roses", 20)).toEqual({ status: "unavailable" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
