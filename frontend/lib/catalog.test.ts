import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiCategoryToCategory,
  apiProductToProduct,
  loadCatalogProducts,
  productFromDetail,
} from "./catalog";
import type { ApiCategory, ApiProductListItem } from "./api";

const roses: ApiCategory = {
  id: 1,
  name: "Roses",
  slug: "roses",
  description: "Classic roses",
  image: null,
  product_count: 3,
};

function apiProduct(overrides: Partial<ApiProductListItem> = {}): ApiProductListItem {
  return {
    id: 42,
    name: "Crimson Velvet Rose",
    slug: "crimson-velvet-rose",
    price: "24.99",
    image: "http://localhost:8000/media/products/rose.jpg",
    category: roses.id,
    category_name: roses.name,
    city_name: null,
    city_slug: null,
    vendor_name: null,
    vendor_slug: null,
    stock_quantity: 12,
    is_available: true,
    is_in_stock: true,
    is_low_stock: false,
    stock_status: "in_stock",
    rating_average: 4.75,
    rating_count: 8,
    created_at: "2026-09-20T12:00:00Z",
    ...overrides,
  };
}

describe("catalog API adapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("includes products beyond the first API page and retains the city filter", async () => {
    const fetchPage = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/categories/") return Response.json([roses]);
      expect(url.searchParams.get("city")).toBe("tashkent");
      if (url.searchParams.get("page") === "2") {
        return Response.json({ next: null, results: [apiProduct({ slug: "last-rose" })] });
      }
      return Response.json({
        next: "http://localhost:8000/api/products/?city=tashkent&page=2&page_size=100",
        results: [apiProduct()],
      });
    });
    vi.stubGlobal("fetch", fetchPage);

    expect((await loadCatalogProducts("tashkent")).map((product) => product.id)).toEqual([
      "crimson-velvet-rose",
      "last-rose",
    ]);
  });

  it("maps backend categories to storefront category chips", () => {
    expect(apiCategoryToCategory(roses)).toMatchObject({
      id: "roses",
      name: "Roses",
    });
  });

  it("normalizes backend products into card-ready products", () => {
    const product = apiProductToProduct(apiProduct(), new Map([[roses.id, roses]]));

    expect(product).toMatchObject({
      id: "crimson-velvet-rose",
      backendId: 42,
      category: "roses",
      image: "http://localhost:8000/media/products/rose.jpg",
      isAvailable: true,
      isInStock: true,
      source: "api",
    });
    expect(product.price).toBe(24.99);
    expect(product.rating).toBe(4.75);
    expect(product.reviews).toBe(8);
    expect(product.oldPrice).toBeUndefined();
    expect(product.palette.petals.length).toBeGreaterThan(0);
  });

  it("keeps the vendor's city slug for filters and its name for display", () => {
    const product = apiProductToProduct(
      apiProduct({ city_name: "Tashkent", city_slug: "tashkent" }),
    );
    expect(product.city).toBe("tashkent");
    expect(product.cityName).toBe("Tashkent");
    expect(apiProductToProduct(apiProduct()).cityName).toBeNull();
  });

  it("does not invent discounts, delivery times or an ingredient list", () => {
    const product = productFromDetail({
      ...apiProduct(),
      category: roses,
      description: "Seven red roses. Wrapped in kraft paper.",
      stock: 3,
      low_stock_threshold: 2,
      updated_at: "2026-09-21T12:00:00Z",
    });

    expect(product).toMatchObject({
      oldPrice: undefined,
      deliveryMins: null,
      deliveryToday: null,
      composition: [],
      description: "Seven red roses. Wrapped in kraft paper.",
      category: "roses",
      stock: 3,
      source: "api",
    });
  });

  it("derives a category slug when only the category name is present", () => {
    const product = apiProductToProduct(
      apiProduct({
        category: null,
        category_name: "Exotic & Tropical",
      }),
    );

    expect(product.category).toBe("exotic-and-tropical");
  });

  it("resolves backend-relative media against the API origin", () => {
    const product = apiProductToProduct(apiProduct({ image: "/media/products/rose.jpg" }));

    expect(product.image).toBe("http://localhost:8000/media/products/rose.jpg");
  });
});
