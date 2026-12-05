"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { loadCatalogCategories, loadCatalogProducts } from "@/lib/catalog";
import { categoryName, copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Category, Product } from "@/lib/types";
import CategoryRail from "./CategoryRail";
import ProductCard from "./ProductCard";
import { CloseIcon } from "./icons";

type SortKey = "popular" | "price-asc" | "price-desc" | "new" | "rated";

const sortOptions: SortKey[] = ["popular", "price-asc", "price-desc", "new", "rated"];

/** Cards shown before "Show more" — two rows on the widest (4-col) grid. */
const PAGE_SIZE = 8;

function cityToSlug(city: string) {
  return city
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function fill(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

export default function Catalog() {
  const { query, setQuery, category, setCategory, language, city } = useStore();
  const t = copy[language].catalog;
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [allCategories, setAllCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [sort, setSort] = useState<SortKey>("popular");
  const [shown, setShown] = useState(PAGE_SIZE);
  // "Try again" disappears once clicked; the heading above stays and takes focus.
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [products, categories] = await Promise.all([
          loadCatalogProducts(cityToSlug(city)),
          loadCatalogCategories(),
        ]);
        if (cancelled) return;
        // A successful empty response is an empty shop. A failure is shown as
        // a failure: never as bundled sample products presented as stock.
        setAllProducts(products);
        setAllCategories(categories);
        setLoadFailed(false);
      } catch {
        if (cancelled) return;
        setAllProducts([]);
        setAllCategories([]);
        setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [city, attempt]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = allProducts.filter((p) => {
      if (category && p.category !== category) return false;
      if (q && !`${p.name} ${p.shop} ${p.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
    switch (sort) {
      case "price-asc":
        return list.sort((a, b) => a.price - b.price);
      case "price-desc":
        return list.sort((a, b) => b.price - a.price);
      case "new":
        return list.sort((a, b) => Number(b.isNew) - Number(a.isNew));
      case "rated":
        return list.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      default:
        return list.sort((a, b) => b.popularity - a.popularity);
    }
  }, [allProducts, query, category, sort]);

  // A fresh filter/search/sort starts the list back at two rows.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown(PAGE_SIZE);
  }, [query, category, sort]);

  const shownProducts = visible.slice(0, shown);
  const remaining = visible.length - shownProducts.length;

  // categoryName also labels a slug that is not in the loaded list (for example
  // one chosen from a link), so the filter can always be seen and cleared.
  const categoryLabel = category ? categoryName(language, category) : null;
  const searchText = query.trim();

  return (
    <>
      <CategoryRail categories={allCategories} loading={loading} />
      <section
        id="catalog"
        aria-labelledby="catalog-heading"
        aria-busy={loading || undefined}
        className="mx-auto max-w-[1440px] scroll-mt-24 px-4 py-9 sm:px-8 lg:px-12"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h2
              ref={headingRef}
              id="catalog-heading"
              tabIndex={-1}
              className="font-display text-3xl text-pinedeep focus:outline-none sm:text-4xl"
            >
              {categoryLabel ?? fill(t.title, { city })}
            </h2>
            {!loading && !loadFailed && (
              <p className="mt-1.5 text-sm text-stone">
                {visible.length} {t.count}
              </p>
            )}
          </div>

          <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
            <label className="min-w-0 flex-1 sm:flex-initial">
              <span className="sr-only">{t.search}</span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t.search}
                className="min-h-11 w-full min-w-0 rounded-sm border border-line bg-card px-3 text-sm text-ink placeholder:text-stone sm:w-52"
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-stone">{t.sort}</span>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className="min-h-11 max-w-[10rem] cursor-pointer rounded-sm border border-line bg-card px-2 text-sm font-semibold transition focus:border-pine sm:max-w-none sm:px-3"
              >
                {sortOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {t.sortOptions[opt]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {(categoryLabel || searchText) && (
          <div className="mt-5 flex flex-wrap gap-2">
            {categoryLabel && (
              <button
                type="button"
                onClick={() => setCategory(null)}
                aria-label={fill(t.removeCategory, { name: categoryLabel })}
                className="flex min-h-11 items-center gap-1.5 rounded-sm border border-line bg-card px-3 text-sm font-semibold text-pine transition-colors hover:border-pine"
              >
                {categoryLabel}
                <CloseIcon className="size-3.5" />
              </button>
            )}
            {searchText && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={fill(t.clearSearch, { query: searchText })}
                className="flex min-h-11 max-w-full items-center gap-1.5 rounded-sm border border-line bg-card px-3 text-sm font-semibold text-pine transition-colors hover:border-pine"
              >
                <span className="truncate">“{searchText}”</span>
                <CloseIcon className="size-3.5 shrink-0" />
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div>
            <p role="status" className="sr-only">
              {t.loading}
            </p>
            <div
              aria-hidden="true"
              className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
            >
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="border-b border-line pb-3">
                  <div className="aspect-[4/3] animate-pulse rounded-sm bg-herowash motion-reduce:animate-none" />
                  <div className="mx-2 mt-3 h-4 w-1/3 rounded-sm bg-herowash" />
                  <div className="mx-2 mt-2 h-5 w-2/3 rounded-sm bg-herowash" />
                </div>
              ))}
            </div>
          </div>
        ) : loadFailed ? (
          <div role="alert" className="mt-8 border-y border-line py-10 text-center">
            <p className="font-display text-xl text-pinedeep">{t.unavailableTitle}</p>
            <p className="mx-auto mt-2 max-w-md text-sm text-stone">{t.unavailableText}</p>
            <button
              type="button"
              onClick={() => {
                headingRef.current?.focus();
                setLoading(true);
                setAttempt((value) => value + 1);
              }}
              className="mt-5 min-h-11 rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
            >
              {t.retry}
            </button>
          </div>
        ) : visible.length > 0 ? (
          <>
            <div className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
              {shownProducts.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>

            {remaining > 0 && (
              <div className="mt-8 flex justify-center">
                <button
                  type="button"
                  onClick={() => setShown((s) => s + PAGE_SIZE)}
                  className="min-h-11 rounded-sm border border-pine px-7 text-sm font-semibold text-pine transition-colors hover:bg-mint"
                >
                  {t.showMore} ({remaining})
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="mt-8 border-y border-line py-12 text-center">
            <p className="font-display text-xl text-pinedeep">{t.emptyTitle}</p>
            <p className="mt-1 text-sm text-stone">{t.emptyText}</p>
            {(categoryLabel || searchText) && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setCategory(null);
                }}
                className="mt-5 min-h-11 rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
              >
                {t.clear}
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}
