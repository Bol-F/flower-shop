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
    <article className="group relative flex min-w-0 flex-col">
      {/* image area */}
      <div
        className="relative aspect-square overflow-hidden rounded-[0.6rem]"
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
        <div className="absolute bottom-2 left-2 z-20 max-w-[calc(100%-1rem)] sm:bottom-auto sm:left-3 sm:top-3 sm:max-w-[calc(100%-5rem)]">
          {product.isNew && purchasable && !lowStock && (
            <span className="rounded-sm bg-pine px-2.5 py-1 text-xs font-medium text-white">
              {t.new}
            </span>
          )}
          {!purchasable && (
            <span className="rounded-sm bg-ink px-2 py-1 text-xs font-medium text-white">
              {t.outOfStock}
            </span>
          )}
          {lowStock && (
            <span className="rounded-sm bg-card px-2.5 py-1 text-xs font-medium text-pine">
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
          className="absolute right-1 top-1 z-20 grid size-11 place-items-center rounded-full bg-card/95 text-pine sm:right-3 sm:top-3 transition-colors hover:bg-mint"
        >
          <HeartIcon
            filled={liked}
            className={`size-5 transition ${liked ? "animate-pop text-berry" : "text-stone"}`}
          />
        </button>
      </div>
      <div className="flex flex-1 flex-col pt-3">
        <h3 className="line-clamp-2 break-words font-display text-[1.3rem] leading-tight tracking-tight text-pinedeep sm:text-[1.6rem]">
          {product.name}
        </h3>
        <div className="mt-auto flex items-center justify-between gap-1 pt-1">
          <p className="min-w-0 text-sm font-semibold text-pine [overflow-wrap:anywhere] sm:text-base">
            {formatPrice(product.price, currency)}
          </p>
          {/* quick add */}
          <button
            type="button"
            aria-label={fill(atLineLimit ? t.atLimit : t.addToCart, { name: product.name })}
            disabled={!purchasable || atLineLimit || !hydrated || cartSyncBlocked}
            onClick={() => addToCart(product)}
            className="relative z-20 grid size-11 shrink-0 place-items-center rounded-full border border-pine/30 text-pine transition-colors hover:bg-pine hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <PlusIcon className="size-5" />
          </button>
        </div>
        <p className="flex items-center gap-1 text-xs text-stone">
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
            <span className="sr-only">{t.noReviews}</span>
          )}
        </p>
      </div>

      {/* stretched link below the action buttons */}
      <Link
        href={`/product/${product.slug ?? product.id}#top`}
        prefetch={false}
        aria-label={fill(t.view, { name: product.name })}
        className="absolute inset-0 z-10 overflow-hidden rounded-sm"
      >
        <PendingBar />
      </Link>
    </article>
  );
}
