// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { palettes } from "@/lib/data";
import type { Language, Product } from "@/lib/types";
import ProductDetail from "./ProductDetail";

const store = vi.hoisted(() => ({
  language: "EN" as Language,
  cart: {} as Record<string, number>,
  addToCart: vi.fn(),
  setCategory: vi.fn(),
  toggleFavorite: vi.fn(),
}));

vi.mock("@/lib/store", () => ({
  useStore: () => ({
    currency: "USD",
    language: store.language,
    favorites: [],
    toggleFavorite: store.toggleFavorite,
    addToCart: store.addToCart,
    cart: store.cart,
    hydrated: true,
    cartSyncBlocked: false,
    setCategory: store.setCategory,
  }),
  usePriceFormatter: () => (amount: number) => `$${amount.toFixed(2)}`,
}));
vi.mock("./ProductReviews", () => ({ default: () => <section aria-label="Reviews" /> }));

const samarkandRose: Product = {
  id: "samarkand-rose",
  backendId: 9,
  slug: "samarkand-rose",
  name: "Samarkand Rose",
  shop: "Some Vendor",
  price: 40,
  rating: 2,
  reviews: 1,
  category: "roses",
  city: "samarkand",
  vendor: "some-vendor",
  deliveryMins: null,
  deliveryToday: null,
  isNew: false,
  popularity: 1,
  description: "Roses from a Samarkand studio.",
  composition: ["Roses"],
  hasSizes: false,
  palette: palettes.red,
  image: null,
  stock: 3,
  isAvailable: true,
  isInStock: true,
  isLowStock: false,
  source: "api",
};

describe("product detail", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    store.language = "EN";
    store.cart = {};
  });

  it.each(["EN", "RU", "UZ"] as const)(
    "makes no delivery, freshness or vendor promise the backend cannot support (%s)",
    (language) => {
      store.language = language;
      const { container } = render(<ProductDetail product={samarkandRose} />);
      const text = container.textContent ?? "";

      expect(text).not.toMatch(
        /photo before delivery|fresh guarantee|verified partner|фото перед доставкой|гарантия свежести|проверенный партн|yetkazishdan oldin foto|tozalik kafolati|tasdiqlangan hamkor/i,
      );
      expect(text).not.toMatch(/Tashkent|Ташкент|Toshkent/);
      expect(text).not.toMatch(/seed_demo|Django|backend/i);
    },
  );

  it("names the seller without presenting the product rating as the shop rating", () => {
    render(<ProductDetail product={samarkandRose} />);

    const seller = screen.getByText("Sold by").parentElement as HTMLElement;
    expect(seller).toHaveTextContent("Some Vendor");
    expect(seller).not.toHaveTextContent("2.0");
    // The product's own rating stays, described as the product's.
    expect(screen.getByRole("link", { name: "Rated 2.0 out of 5 from 1 review" })).toHaveAttribute(
      "href",
      "#reviews",
    );
  });

  it("links the empty rating to the review section", () => {
    render(<ProductDetail product={{ ...samarkandRose, rating: null, reviews: 0 }} />);
    expect(screen.getByRole("link", { name: "No reviews yet" })).toHaveAttribute(
      "href",
      "#reviews",
    );
  });

  it("uses a pine primary action and limits quantity to the stock on hand", () => {
    render(<ProductDetail product={samarkandRose} />);

    const quantity = screen.getByRole("group", { name: "Quantity" });
    const increase = within(quantity).getByRole("button", { name: "Increase quantity" });
    fireEvent.click(increase);
    fireEvent.click(increase);
    expect(within(quantity).getByRole("status")).toHaveTextContent("3");
    expect(increase).toBeDisabled();

    const add = screen.getByRole("button", { name: "Add to cart · $120.00" });
    expect(add).toHaveClass("bg-pine");
    fireEvent.click(add);
    expect(store.addToCart).toHaveBeenCalledWith(samarkandRose, 3);
  });

  describe("cart line limit (backend CART_MAX_ITEM_QUANTITY)", () => {
    const wellStocked: Product = { ...samarkandRose, stock: 25 };

    function stepper() {
      const group = screen.getByRole("group", { name: "Quantity" });
      return {
        group,
        increase: within(group).getByRole("button", { name: "Increase quantity" }),
        value: within(group).getByRole("status"),
      };
    }

    it("never offers more than one cart line can hold, even with more in stock", () => {
      render(<ProductDetail product={wellStocked} />);
      const { group, increase, value } = stepper();
      for (let i = 0; i < 15; i += 1) fireEvent.click(increase);

      expect(value).toHaveTextContent("10");
      expect(increase).toBeDisabled();
      expect(group).toHaveAccessibleDescription("You can add up to 10.");
      fireEvent.click(screen.getByRole("button", { name: /^Add to cart/ }));
      expect(store.addToCart).toHaveBeenCalledWith(wellStocked, 10);
    });

    it("counts what is already in the cart toward the limit", () => {
      store.cart = { [wellStocked.id]: 7 };
      render(<ProductDetail product={wellStocked} />);
      const { group, increase, value } = stepper();
      for (let i = 0; i < 5; i += 1) fireEvent.click(increase);

      expect(value).toHaveTextContent("3");
      expect(group).toHaveAccessibleDescription("7 in your cart. You can add up to 3 more.");
      fireEvent.click(screen.getByRole("button", { name: /^Add to cart/ }));
      expect(store.addToCart).toHaveBeenCalledWith(wellStocked, 3);
    });

    it("explains why nothing more can be added once the line is full", () => {
      store.cart = { [wellStocked.id]: 10 };
      render(<ProductDetail product={wellStocked} />);

      expect(screen.getByRole("button", { name: /^Add to cart/ })).toBeDisabled();
      expect(stepper().increase).toBeDisabled();
      expect(stepper().group).toHaveAccessibleDescription(
        "10 in your cart, the most one order can include.",
      );
    });

    it("says when the remaining stock is already in the cart", () => {
      store.cart = { [samarkandRose.id]: 3 };
      render(<ProductDetail product={samarkandRose} />);

      expect(screen.getByRole("button", { name: /^Add to cart/ })).toBeDisabled();
      expect(stepper().group).toHaveAccessibleDescription(
        "All available stock is already in your cart.",
      );
    });
  });

  it("filters the catalog by the product category from the breadcrumb", () => {
    render(<ProductDetail product={samarkandRose} />);

    const crumb = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", {
      name: "Roses",
    });
    expect(crumb).toHaveAttribute("href", "/#catalog");
    fireEvent.click(crumb);
    expect(store.setCategory).toHaveBeenCalledWith("roses");
  });

  it("explains why an out-of-stock bouquet cannot be added", () => {
    render(<ProductDetail product={{ ...samarkandRose, isInStock: false, stock: 0 }} />);

    expect(screen.getByRole("button", { name: "Out of stock" })).toBeDisabled();
    expect(screen.getByText("Availability").nextElementSibling).toHaveTextContent("Out of stock");
  });
});
