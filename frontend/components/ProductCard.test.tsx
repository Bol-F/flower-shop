// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { products } from "@/lib/data";
import type { Product } from "@/lib/types";
import ProductCard from "./ProductCard";

const link = vi.hoisted(() => ({ pending: false }));
const store = vi.hoisted(() => ({ cart: {} as Record<string, number>, addToCart: vi.fn() }));
vi.mock("next/link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/link")>()),
  useLinkStatus: () => ({ pending: link.pending }),
}));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    currency: "USD",
    language: "EN",
    favorites: [],
    toggleFavorite: vi.fn(),
    addToCart: store.addToCart,
    cart: store.cart,
    hydrated: true,
    cartSyncBlocked: false,
  }),
  usePriceFormatter: () => (amount: number) => `$${amount.toFixed(2)}`,
}));

// A sample product still carries an invented compare-at price and delivery time.
const product: Product = { ...products[0], slug: products[0].id, source: "api" };

describe("product card", () => {
  afterEach(() => {
    cleanup();
    link.pending = false;
    store.cart = {};
    store.addToCart.mockClear();
  });

  it("shows no discount or delivery promise the catalog API does not provide", () => {
    const { container } = render(<ProductCard product={product} />);

    expect(product.oldPrice).toBeDefined();
    expect(container).not.toHaveTextContent(/Save|%|min\b/);
    expect(container.querySelector(".line-through")).not.toBeInTheDocument();
  });

  it("describes the rating for screen readers", () => {
    render(<ProductCard product={{ ...product, rating: 4.9, reviews: 12 }} />);

    expect(screen.getByText("Rated 4.9 out of 5 from 12 reviews")).toHaveClass("sr-only");
  });

  it("stops quick add once the cart line holds the most one order may include", () => {
    // Plenty of stock: the per-line cap (backend CART_MAX_ITEM_QUANTITY = 10) is what limits it.
    const stocked: Product = { ...product, stock: 25, isInStock: true, isAvailable: true };
    store.cart = { [stocked.id]: 9 };
    const { rerender } = render(<ProductCard product={stocked} />);
    const add = screen.getByRole("button", { name: `Add ${stocked.name} to cart` });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(store.addToCart).toHaveBeenCalledWith(stocked);

    store.cart = { [stocked.id]: 10 };
    rerender(<ProductCard product={{ ...stocked }} />);
    expect(
      screen.getByRole("button", {
        name: `${stocked.name}: the most you can order is already in your cart`,
      }),
    ).toBeDisabled();
  });

  it("stops quick add when the remaining stock is already in the cart", () => {
    const scarce: Product = { ...product, stock: 2, isInStock: true, isAvailable: true };
    store.cart = { [scarce.id]: 2 };
    render(<ProductCard product={scarce} />);
    expect(screen.getByRole("button", { name: /the most you can order/ })).toBeDisabled();
  });

  it("shows progress on the card while its product page is loading", () => {
    const { container, rerender } = render(<ProductCard product={product} />);
    const bar = () => container.querySelector("[data-pending]");
    expect(bar()).toHaveAttribute("data-pending", "false");

    link.pending = true;
    rerender(<ProductCard product={{ ...product }} />);
    expect(bar()).toHaveAttribute("data-pending", "true");
    expect(bar()).toHaveClass("opacity-100");
    expect(screen.getByRole("link", { name: `View ${product.name}` })).toHaveAttribute(
      "href",
      `/product/${product.slug}#top`,
    );
  });
});
