// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, OfflineError } from "@/lib/api";
import { loadCatalogProduct } from "@/lib/catalog";
import { products } from "@/lib/data";
import ProductPageClient, { PRODUCT_FOCUS_REFRESH_MS, PRODUCT_FRESH_MS } from "./ProductPageClient";

vi.mock("@/lib/catalog", () => ({ loadCatalogProduct: vi.fn() }));
vi.mock("@/lib/store", () => ({ useStore: () => ({ language: "EN" }) }));
vi.mock("./ProductDetail", () => ({
  default: ({ product }: { product: { name: string; price: number; stock: number } }) => (
    <main>
      <h1 tabIndex={-1}>
        {product.name}: {product.price}, stock {product.stock}
      </h1>
    </main>
  ),
}));

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const apiRose = { ...products[0], source: "api" as const, name: "Rose", price: 10, stock: 5 };

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(loadCatalogProduct).mockReset();
});

it("shows a fresh server-rendered product without fetching it again", async () => {
  render(<ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={NOW - 1_000} />);

  expect(screen.getByText("Rose: 10, stock 5")).toBeInTheDocument();
  await act(async () => {});
  expect(loadCatalogProduct).not.toHaveBeenCalled();
});

it("refreshes on focus once the throttle interval has passed", async () => {
  vi.mocked(loadCatalogProduct).mockResolvedValue({ ...apiRose, price: 20, stock: 0 });
  render(<ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={NOW} />);

  fireEvent.focus(window);
  expect(loadCatalogProduct).not.toHaveBeenCalled();

  vi.mocked(Date.now).mockReturnValue(NOW + PRODUCT_FOCUS_REFRESH_MS);
  fireEvent.focus(window);
  expect(await screen.findByText("Rose: 20, stock 0")).toBeInTheDocument();
  expect(loadCatalogProduct).toHaveBeenCalledTimes(1);
});

it("refreshes on mount when the server copy is stale or its clock disagrees", async () => {
  vi.mocked(loadCatalogProduct).mockResolvedValue({ ...apiRose, price: 15, stock: 3 });
  render(
    <ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={NOW - PRODUCT_FRESH_MS} />,
  );
  expect(await screen.findByText("Rose: 15, stock 3")).toBeInTheDocument();

  cleanup();
  render(
    <ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={NOW + PRODUCT_FRESH_MS} />,
  );
  await waitFor(() => expect(loadCatalogProduct).toHaveBeenCalledTimes(2));
});

it("removes an API product that was deleted instead of rendering an old sale", async () => {
  vi.mocked(loadCatalogProduct).mockRejectedValue(new ApiError(404, { detail: "Not found" }));
  render(<ProductPageClient id="deleted" initialProduct={apiRose} fetchedAt={null} />);

  expect(
    await screen.findByRole("heading", { name: "This bouquet is no longer available" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Browse bouquets" })).toHaveAttribute(
    "href",
    "/#catalog",
  );
});

it("keeps the last known product with a clear refresh warning while offline", async () => {
  vi.mocked(loadCatalogProduct).mockRejectedValue(new OfflineError());
  render(<ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={null} />);

  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("Checkout will confirm"),
  );
  expect(screen.getByText("Rose: 10, stock 5")).toBeInTheDocument();
});

it("shows an honest retry state, not sample data, when the product cannot load", async () => {
  // "pink-rose-harmony" is also a bundled sample id: it must not be shown as stock.
  vi.mocked(loadCatalogProduct)
    .mockRejectedValueOnce(new ApiError(502, { detail: "Bad gateway" }))
    .mockResolvedValueOnce({ ...apiRose, name: "Live rose" });
  render(<ProductPageClient id="pink-rose-harmony" initialProduct={null} fetchedAt={null} />);

  expect(screen.getByRole("status")).toHaveTextContent("Loading bouquet details…");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("We couldn't load this bouquet");
  expect(alert).toHaveTextContent("Check your connection and try again.");
  expect(screen.queryByText(/Pink Rose Harmony/)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Live rose: 10, stock 5")).toBeInTheDocument();
  expect(loadCatalogProduct).toHaveBeenCalledTimes(2);
});

it("keeps keyboard focus through a retry instead of dropping it", async () => {
  let resolveRetry!: (value: typeof apiRose) => void;
  vi.mocked(loadCatalogProduct)
    .mockRejectedValueOnce(new ApiError(502, { detail: "Bad gateway" }))
    .mockReturnValueOnce(new Promise((resolve) => (resolveRetry = resolve)));
  render(<ProductPageClient id="rose" initialProduct={null} fetchedAt={null} />);

  const retry = await screen.findByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("Loading bouquet details…"),
  );
  expect(screen.getByRole("status")).toHaveFocus();

  await act(async () => {
    resolveRetry({ ...apiRose, name: "Live rose" });
  });
  expect(screen.getByRole("heading", { name: "Live rose: 10, stock 5" })).toHaveFocus();
});

it("does not move focus when a background refresh finishes", async () => {
  vi.mocked(loadCatalogProduct).mockResolvedValue({ ...apiRose, price: 12 });
  render(<ProductPageClient id="rose" initialProduct={null} fetchedAt={null} />);

  expect(await screen.findByText("Rose: 12, stock 5")).toBeInTheDocument();
  expect(document.activeElement).toBe(document.body);
});

it("does not let an older refresh overwrite a newer price", async () => {
  let resolveOlder!: (value: typeof apiRose) => void;
  vi.mocked(loadCatalogProduct)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOlder = resolve;
        }),
    )
    .mockResolvedValueOnce({ ...apiRose, price: 20, stock: 1 });
  render(<ProductPageClient id="rose" initialProduct={apiRose} fetchedAt={null} />);

  vi.mocked(Date.now).mockReturnValue(NOW + PRODUCT_FOCUS_REFRESH_MS);
  fireEvent.focus(window);
  expect(await screen.findByText("Rose: 20, stock 1")).toBeInTheDocument();
  await act(async () => {
    resolveOlder({ ...apiRose, price: 15, stock: 3 });
  });
  expect(screen.getByText("Rose: 20, stock 1")).toBeInTheDocument();
});
