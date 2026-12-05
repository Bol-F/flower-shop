"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { loadCatalogProduct } from "@/lib/catalog";
import { useStore } from "@/lib/store";
import type { Product } from "@/lib/types";
import ProductCard from "../ProductCard";
import { HeartIcon } from "../icons";
import { primaryButtonClass, secondaryButtonClass } from "./ui";

/** A favorite saved without a product snapshot, looked up in the live catalog. */
type Lookup = Product | "missing" | "failed";

/**
 * Saved favorites. Products come from the snapshots saved with each favorite
 * or from the live catalog, never from bundled sample data: an id the shop no
 * longer sells (for example one saved by an older version of the site) is
 * offered for removal instead of being shown as a product.
 */
export default function FavoritesSection() {
  const { favorites, favoriteProducts, toggleFavorite } = useStore();
  // A favorite saved by an older version of the site may have no snapshot.
  const snapshots: Partial<Record<string, Product>> = favoriteProducts;
  const [lookups, setLookups] = useState<Partial<Record<string, Lookup>>>({});

  const unresolved = favorites.filter((id) => !snapshots[id]);
  const toFetch = unresolved.filter((id) => !lookups[id]);
  const fetchKey = toFetch.join("\n");

  useEffect(() => {
    if (!fetchKey) return;
    let active = true;
    const ids = fetchKey.split("\n");
    void Promise.allSettled(ids.map((id) => loadCatalogProduct(id))).then((results) => {
      if (!active) return;
      setLookups((current) => {
        const next = { ...current };
        results.forEach((result, index) => {
          next[ids[index]] =
            result.status === "fulfilled"
              ? result.value
              : result.reason instanceof ApiError && result.reason.status === 404
                ? "missing"
                : "failed";
        });
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [fetchKey]);

  const products: Product[] = [];
  const missing: string[] = [];
  const failed: string[] = [];
  for (const id of favorites) {
    const found = snapshots[id] ?? lookups[id];
    if (!found) continue;
    if (found === "missing") missing.push(id);
    else if (found === "failed") failed.push(id);
    else products.push(found);
  }
  const loading = toFetch.length > 0;
  const nothingToShow = products.length === 0 && missing.length === 0 && failed.length === 0;

  function retry() {
    setLookups((current) => {
      const next = { ...current };
      for (const id of failed) delete next[id];
      return next;
    });
  }

  return (
    <section id="favorites" aria-labelledby="favorites-title" className="scroll-mt-24">
      <div className="flex items-baseline gap-3">
        <h2 id="favorites-title" className="font-display text-2xl leading-tight text-ink">
          Favorites
        </h2>
        {products.length > 0 && <p className="text-sm text-stone">{products.length} saved</p>}
      </div>

      {products.length > 0 && (
        <div className="mt-5 grid grid-cols-1 gap-4 min-[380px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
          {products.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      )}

      {loading && nothingToShow && (
        <p role="status" className="mt-5 text-sm text-stone">
          Loading your favorites…
        </p>
      )}

      {missing.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-card px-4 py-3">
          <p className="text-sm text-ink">
            {missing.length === 1
              ? "1 saved bouquet is no longer sold."
              : `${missing.length} saved bouquets are no longer sold.`}
          </p>
          <button
            type="button"
            onClick={() => missing.forEach((id) => toggleFavorite(id))}
            className={secondaryButtonClass}
          >
            Remove from favorites
          </button>
        </div>
      )}

      {failed.length > 0 && (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-card px-4 py-3"
        >
          <p className="text-sm text-ink">
            {failed.length === 1
              ? "We couldn't load 1 saved bouquet."
              : `We couldn't load ${failed.length} saved bouquets.`}
          </p>
          <button type="button" onClick={retry} className={secondaryButtonClass}>
            Try again
          </button>
        </div>
      )}

      {!loading && nothingToShow && (
        <div className="mt-5 rounded-md border border-line bg-card px-5 py-12 text-center">
          <HeartIcon className="mx-auto size-8 text-bronze" />
          <p className="mt-3 font-display text-xl text-ink">No favorites yet</p>
          <p className="mt-1 text-sm text-stone">Tap the heart on any bouquet to keep it here.</p>
          <Link href="/#catalog" className={`${primaryButtonClass} mt-5`}>
            Browse bouquets
          </Link>
        </div>
      )}
    </section>
  );
}
