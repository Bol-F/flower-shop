// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfflineError } from "@/lib/api";
import { loadCatalogCategories, loadCatalogProducts } from "@/lib/catalog";
import { palettes } from "@/lib/data";
import type { Product } from "@/lib/types";
import Catalog from "./Catalog";

vi.mock("@/lib/catalog", () => ({
  loadCatalogProducts: vi.fn(),
  loadCatalogCategories: vi.fn(),
}));
vi.mock("./ProductCard", () => ({
  default: ({ product }: { product: Product }) => <article>{product.name}</article>,
}));

const store = vi.hoisted(() => ({ category: null as string | null, setCategory: vi.fn() }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    query: "",
    setQuery: vi.fn(),
    category: store.category,
    setCategory: store.setCategory,
    language: "EN",
    city: "Samarkand",
  }),
}));

const liveRose: Product = {
  id: "live-rose",
  slug: "live-rose",
  name: "Live Rose",
  shop: "Studio",
  price: 20,
  rating: null,
  reviews: 0,
  category: "roses",
  deliveryMins: null,
  deliveryToday: null,
  isNew: false,
  popularity: 0,
  description: "",
  composition: [],
  hasSizes: false,
  palette: palettes.red,
  source: "api",
};

describe("catalog", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(loadCatalogProducts).mockReset();
    vi.mocked(loadCatalogCategories).mockReset();
    store.category = null;
  });

  it("shows an honest retry state instead of sample products when loading fails", async () => {
    vi.mocked(loadCatalogProducts)
      .mockRejectedValueOnce(new OfflineError())
      .mockResolvedValueOnce([liveRose]);
    vi.mocked(loadCatalogCategories).mockResolvedValue([
      { id: "roses", name: "Roses", tint: "#fff" },
    ]);
    const { container } = render(<Catalog />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We can't show bouquets right now");
    expect(alert).toHaveTextContent("Check your connection and try again.");
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(container).not.toHaveTextContent(/Save \d+%|demo|backend|Django|\d\.\d \(/i);
    expect(screen.queryByRole("navigation", { name: "Categories" })).not.toBeInTheDocument();

    const retry = within(alert).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    // The button is replaced by the loading state, so focus moves to the catalog heading.
    expect(screen.getByRole("heading", { name: "Bouquets in Samarkand" })).toHaveFocus();
    expect(await screen.findByRole("article")).toHaveTextContent("Live Rose");
    expect(screen.getByRole("navigation", { name: "Categories" })).toBeInTheDocument();
    expect(loadCatalogProducts).toHaveBeenLastCalledWith("samarkand");
  });

  it("filters unavailable bouquets and restores them when the stock switch is cleared", async () => {
    vi.mocked(loadCatalogProducts).mockResolvedValue([
      liveRose,
      { ...liveRose, id: "sold", name: "Sold bouquet", isInStock: false },
      { ...liveRose, id: "paused", name: "Paused bouquet", isAvailable: false },
    ]);
    vi.mocked(loadCatalogCategories).mockResolvedValue([]);
    render(<Catalog />);
    expect(await screen.findAllByRole("article")).toHaveLength(3);
    const toggle = screen.getByRole("checkbox", { name: "In stock" });
    fireEvent.click(toggle);
    expect(screen.getByRole("article")).toHaveTextContent("Live Rose");
    fireEvent.click(toggle);
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });

  it("shows the filtered count and returns focus to the heading on reset", async () => {
    vi.mocked(loadCatalogProducts).mockResolvedValue([
      liveRose,
      { ...liveRose, id: "sold", isInStock: false },
    ]);
    vi.mocked(loadCatalogCategories).mockResolvedValue([]);
    render(<Catalog />);
    await screen.findAllByRole("article");
    fireEvent.click(screen.getByRole("checkbox", { name: "In stock" }));
    expect(screen.getByRole("status")).toHaveTextContent("Results: 1");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("status")).toHaveTextContent("Results: 2");
    expect(screen.getByRole("heading")).toHaveFocus();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("titles the catalog with the chosen city rather than a fixed one", async () => {
    vi.mocked(loadCatalogProducts).mockResolvedValue([liveRose]);
    vi.mocked(loadCatalogCategories).mockResolvedValue([]);
    render(<Catalog />);

    expect(
      await screen.findByRole("heading", { name: "Bouquets in Samarkand" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Tashkent/)).not.toBeInTheDocument();
  });

  it("lets a category set elsewhere be seen and cleared even if it is not loaded", async () => {
    store.category = "peonies";
    vi.mocked(loadCatalogProducts).mockResolvedValue([liveRose]);
    vi.mocked(loadCatalogCategories).mockResolvedValue([]);
    render(<Catalog />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove filter: Peonies" }));
    expect(store.setCategory).toHaveBeenCalledWith(null);
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeInTheDocument();
  });
});
