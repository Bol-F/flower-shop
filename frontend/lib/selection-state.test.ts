import { describe, expect, it } from "vitest";
import { products } from "./data";
import {
  MAX_CART_LINE_QUANTITY,
  availableStock,
  limitedByLineCap,
  newGuestMerge,
  pendingSelection,
  readPendingGuestMerges,
  stockLimit,
} from "./selection-state";
import type { Product } from "./types";

const withStock = (stock: number | undefined, extra: Partial<Product> = {}): Product => ({
  ...products[0],
  id: "rose",
  slug: "rose",
  stock,
  isAvailable: true,
  isInStock: true,
  ...extra,
});

describe("per-line quantity limit", () => {
  it("matches the backend's default CART_MAX_ITEM_QUANTITY", () => {
    expect(MAX_CART_LINE_QUANTITY).toBe(10);
  });

  it.each([
    [50, 10, true],
    [10, 10, true],
    [3, 3, false],
    [0, 0, false],
    [undefined, 10, true],
  ])("stock %s allows %s per line (limit reached first: %s)", (stock, limit, capped) => {
    const product = withStock(stock);
    expect(stockLimit(product)).toBe(limit);
    expect(limitedByLineCap(product)).toBe(capped);
  });

  it("treats unavailable products as having no stock", () => {
    expect(availableStock(withStock(20, { isAvailable: false }))).toBe(0);
    expect(stockLimit(withStock(20, { isInStock: false }))).toBe(0);
  });

  it("caps quantities restored from pending guest merges at the line limit", () => {
    const product = withStock(50);
    const merge = newGuestMerge(
      { favorites: [], favoriteProducts: {}, cart: { rose: 25 }, cartProducts: { rose: product } },
      "00000000-0000-4000-8000-000000000001",
    )!;
    expect(pendingSelection([merge]).cart).toEqual({ rose: 10 });
  });

  it("still accepts merge entries up to 999, which the server clamps", () => {
    const merge = newGuestMerge(
      {
        favorites: [],
        favoriteProducts: {},
        cart: { rose: 25 },
        cartProducts: { rose: withStock(50) },
      },
      "00000000-0000-4000-8000-000000000002",
    )!;
    const [restored] = readPendingGuestMerges(JSON.stringify([merge]));
    expect(restored.payload.items).toEqual([{ product_slug: "rose", quantity: 25 }]);

    const tooMany = {
      ...merge,
      payload: { ...merge.payload, items: [{ product_slug: "rose", quantity: 1000 }] },
    };
    expect(readPendingGuestMerges(JSON.stringify([tooMany]))).toEqual([]);
  });
});
