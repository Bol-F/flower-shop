"use client";

/* eslint-disable @next/next/no-img-element */
import Link, { useLinkStatus } from "next/link";
import { useState } from "react";
import type { Product } from "@/lib/types";
import { stockLimit } from "@/lib/selection-state";
import { copy } from "@/lib/i18n";
import { usePriceFormatter, useStore } from "@/lib/store";
import BouquetArt from "./BouquetArt";
import { HeartIcon, PlusIcon, StarIcon } from "./icons";

function fill(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * Product pages wait for the product before they render (so a missing one is a
 * real 404), so the card shows its own progress bar while navigation is pending.
 */
function PendingBar() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden="true"
      data-pending={pending ? "true" : "false"}
      className={`absolute inset-x-0 top-0 h-1 bg-pine transition-opacity duration-200 ${
        pending ? "animate-pulse opacity-100 motion-reduce:animate-none" : "opacity-0"
      }`}
    />
  );
}

export default function ProductCard({ product }: { product: Product }) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const formatPrice = usePriceFormatter();
  const {
    currency,
    language,
    favorites,
    toggleFavorite,
    addToCart,
    cart,
    hydrated,
    cartSyncBlocked,
  } = useStore();
  const t = copy[language].product;
  const detail = copy[language].detail;
  const liked = favorites.includes(product.id);
  const purchasable = product.isAvailable !== false && product.isInStock !== false;
  // The cart API refuses a line above its limit, so quick add stops there.
  const atLineLimit = purchasable && (cart[product.id] ?? 0) >= stockLimit(product);
  const lowStock = purchasable && product.isLowStock && typeof product.stock === "number";

  return (
    <article className="group relative flex min-w-0 flex-col border-b border-line pb-3">
      {/* image area */}
      <div
        className="relative aspect-[4/3] overflow-hidden rounded-sm"
        style={{ background: product.palette.backdrop }}
      >
        {product.image && failedImage !== product.image ? (
          <img
            src={product.image}
            alt={product.name}
            loading="lazy"
            decoding="async"
            onError={() => setFailedImage(product.image ?? null)}
            className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-[1.05]"
          />
        ) : (
          <BouquetArt
            palette={product.palette}
            className="absolute inset-x-0 bottom-0 mx-auto h-[94%] transition duration-500 group-hover:scale-[1.07] group-hover:-rotate-1"
          />
        )}

        {/* badges */}
        <div className="absolute left-2.5 top-2.5 z-20 flex flex-col items-start gap-1.5">
          {product.isNew && (
            <span className="rounded-sm bg-card px-2 py-0.5 text-xs font-semibold text-pine">
              {t.new}
            </span>
          )}
          {!purchasable && (
            <span className="rounded-sm bg-ink px-2 py-0.5 text-xs font-semibold text-white">
              {t.outOfStock}
            </span>
          )}
          {lowStock && (
            <span className="rounded-sm bg-card px-2 py-0.5 text-xs font-semibold text-ink">
              {fill(t.left, { count: product.stock ?? 0 })}
            </span>
          )}
        </div>

        {/* favorite */}
        <button
          type="button"
          aria-label={`${liked ? detail.favoriteRemove : detail.favoriteAdd}: ${product.name}`}
          aria-pressed={liked}
          disabled={!hydrated || cartSyncBlocked}
          onClick={() => toggleFavorite(product)}
          className="absolute right-2 top-2 z-20 grid size-11 place-items-center rounded-sm bg-card text-pine transition-colors hover:bg-mint"
        >
          <HeartIcon
            filled={liked}
            className={`size-4.5 transition ${liked ? "animate-pop text-berry" : "text-stone"}`}
          />
        </button>

        {/* quick add */}
        <button
          type="button"
          aria-label={fill(atLineLimit ? t.atLimit : t.addToCart, { name: product.name })}
          disabled={!purchasable || atLineLimit || !hydrated || cartSyncBlocked}
          onClick={() => addToCart(product)}
          className="absolute bottom-2 right-2 z-20 grid size-11 place-items-center rounded-sm bg-card text-pine transition-colors hover:bg-pine hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          <PlusIcon className="size-5" />
        </button>
      </div>

      {/* info — price first, marketplace style */}
      <div className="flex flex-1 flex-col gap-0.5 px-2 pb-2 pt-2.5">
        <p className="text-lg font-extrabold tracking-tight">
          {formatPrice(product.price, currency)}
        </p>

        <h3 className="line-clamp-2 font-display text-xl leading-snug text-pinedeep">
          {product.name}
        </h3>

        <p className="mt-1.5 flex items-center gap-1 text-xs text-stone">
          {product.rating !== null ? (
            <>
              <StarIcon className="size-3.5 text-blossom" />
              <span aria-hidden="true" className="font-bold text-ink/80">
                {product.rating.toFixed(1)}
              </span>
              <span aria-hidden="true">({product.reviews})</span>
              <span className="sr-only">
                {fill(product.reviews === 1 ? t.ratingOne : t.rating, {
                  rating: product.rating.toFixed(1),
                  count: product.reviews,
                })}
              </span>
            </>
          ) : (
            <span>{t.noReviews}</span>
          )}
        </p>
      </div>

      {/* stretched link below the action buttons */}
      <Link
        href={`/product/${product.slug ?? product.id}`}
        prefetch={false}
        aria-label={fill(t.view, { name: product.name })}
        className="absolute inset-0 z-10 overflow-hidden rounded-sm"
      >
        <PendingBar />
      </Link>
    </article>
  );
}
