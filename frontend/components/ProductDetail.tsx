"use client";

/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { useId, useState } from "react";
import type { Product } from "@/lib/types";
import { categoryName, copy, fill } from "@/lib/i18n";
import { limitedByLineCap, stockLimit } from "@/lib/selection-state";
import { usePriceFormatter, useStore } from "@/lib/store";
import BouquetArt from "./BouquetArt";
import ProductReviews from "./ProductReviews";
import {
  ArrowRightIcon,
  CardIcon,
  HeartIcon,
  MinusIcon,
  PlusIcon,
  StarIcon,
  TruckIcon,
} from "./icons";

export default function ProductDetail({ product }: { product: Product }) {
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
    setCategory,
  } = useStore();
  const t = copy[language].detail;
  const productCopy = copy[language].product;
  const reviewsCopy = copy[language].reviews;
  const quantityLabelId = useId();
  const quantityHintId = useId();
  const [qty, setQty] = useState(1);
  const [failedImage, setFailedImage] = useState<string | null>(null);

  const liked = favorites.includes(product.id);
  const available = product.isAvailable !== false;
  const purchasable = available && product.isInStock !== false;
  const stock = typeof product.stock === "number" ? product.stock : null;
  // A cart line holds at most stockLimit units (stock capped at the line limit), cart included.
  const lineLimit = stockLimit(product);
  const inCart = cart[product.id] ?? 0;
  const addable = Math.max(0, lineLimit - inCart);
  const quantity = Math.max(1, Math.min(qty, addable));
  const canAdd = purchasable && addable > 0;

  const quantityHint = !purchasable
    ? ""
    : addable === 0
      ? !limitedByLineCap(product)
        ? t.qtyStockReached
        : fill(t.qtyLimitReached, { count: inCart })
      : inCart > 0
        ? fill(t.qtyHintInCart, { count: inCart, max: addable })
        : fill(t.qtyHint, { max: addable });

  const availability = !available
    ? t.notAvailable
    : !purchasable
      ? productCopy.outOfStock
      : stock === null
        ? t.inStock
        : product.isLowStock
          ? fill(t.lowStock, { count: stock })
          : fill(t.stockCount, { count: stock });

  return (
    <main className="mx-auto max-w-[1360px] px-4 pb-16 pt-2 sm:px-8 lg:px-12 lg:pt-4">
      <nav aria-label={t.breadcrumb} className="text-sm text-stone">
        <ol className="flex items-center gap-2 sm:gap-3">
          <li className="shrink-0">
            <Link
              href="/"
              className="inline-flex min-h-11 items-center gap-2 underline-offset-4 hover:text-pine hover:underline"
            >
              <ArrowRightIcon className="size-4 rotate-180" />
              {t.home}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li className="min-w-0 [overflow-wrap:anywhere]">
            <Link
              href="/#catalog"
              onClick={() => setCategory(product.category)}
              className="inline-flex min-h-11 items-center underline-offset-4 hover:text-pine hover:underline"
            >
              {categoryName(language, product.category)}
            </Link>
          </li>
          <li className="hidden sm:block" aria-hidden="true">
            /
          </li>
          <li aria-current="page" className="hidden truncate text-ink sm:block">
            {product.name}
          </li>
        </ol>
      </nav>

      <div className="mt-2 grid items-start gap-6 md:mt-4 md:grid-cols-2 md:gap-8 lg:gap-16 xl:gap-20">
        <div
          className="relative aspect-[6/5] overflow-hidden rounded-lg md:sticky md:top-24 md:aspect-square md:max-h-[calc(100svh-7rem)]"
          style={{ background: product.palette.backdrop }}
        >
          {product.image && failedImage !== product.image ? (
            <img
              src={product.image}
              alt={product.name}
              fetchPriority="high"
              onError={() => setFailedImage(product.image ?? null)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            <BouquetArt
              palette={product.palette}
              className="absolute inset-x-0 bottom-0 mx-auto h-[94%]"
            />
          )}
          {product.isNew && (
            <span className="absolute left-4 top-4 rounded-md bg-card px-3 py-1.5 text-xs font-semibold text-pine">
              {productCopy.new}
            </span>
          )}
          <button
            type="button"
            aria-label={liked ? t.favoriteRemove : t.favoriteAdd}
            aria-pressed={liked}
            onClick={() => toggleFavorite(product)}
            disabled={!hydrated || cartSyncBlocked}
            className="absolute right-4 top-4 grid size-11 place-items-center rounded-full bg-card text-pine transition-colors hover:bg-mint disabled:opacity-60"
          >
            <HeartIcon
              filled={liked}
              className={`size-5 ${liked ? "animate-pop text-berry" : "text-stone"}`}
            />
          </button>
        </div>

        <div className="min-w-0">
          <h1
            tabIndex={-1}
            className="text-balance font-display text-[clamp(2.125rem,4vw,3.6rem)] leading-[1.06] tracking-tight text-pinedeep [overflow-wrap:anywhere] focus:outline-none"
          >
            {product.name}
          </h1>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4">
            <p className="text-2xl font-medium tracking-tight text-pine">
              {formatPrice(product.price, currency)}
            </p>
            <p className="text-sm text-stone">
              {product.rating !== null ? (
                <a
                  href="#reviews"
                  className="inline-flex min-h-11 items-center gap-1.5 underline decoration-stone/50 underline-offset-4 hover:text-pine"
                >
                  <StarIcon className="size-4 text-blossom" />
                  <span aria-hidden="true">
                    <span className="font-semibold text-ink">{product.rating.toFixed(1)}</span>
                    {" · "}
                    {product.reviews === 1
                      ? reviewsCopy.countOne
                      : fill(reviewsCopy.count, { count: product.reviews })}
                  </span>
                  <span className="sr-only">
                    {fill(product.reviews === 1 ? productCopy.ratingOne : productCopy.rating, {
                      rating: product.rating.toFixed(1),
                      count: product.reviews,
                    })}
                  </span>
                </a>
              ) : (
                <a
                  href="#reviews"
                  className="inline-flex min-h-11 items-center underline decoration-stone/50 underline-offset-4 hover:text-pine"
                >
                  {productCopy.noReviews}
                </a>
              )}
            </p>
          </div>
          {product.description && (
            <section className="mt-4">
              <h2 className="sr-only">{t.about}</h2>
              <p className="text-pretty leading-relaxed text-ink/85 [overflow-wrap:anywhere]">
                {product.description}
              </p>
            </section>
          )}
          <dl className="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-5 text-sm">
            <div className="flex items-center gap-2">
              <dt className="sr-only">{t.availability}</dt>
              <dd className="flex items-center gap-2 font-medium text-ink">
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full ${purchasable ? "bg-pine" : "bg-berry"}`}
                />
                {availability}
              </dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-stone">{t.soldBy}</dt>
              <dd className="font-medium text-ink [overflow-wrap:anywhere]">{product.shop}</dd>
            </div>
          </dl>

          <div className="@container mt-5 flex flex-wrap items-end gap-3">
            <div className="flex w-full items-center justify-between gap-2 @sm:block @sm:w-auto">
              <p id={quantityLabelId} className="text-sm text-stone">
                {t.quantity}
              </p>
              <div
                role="group"
                aria-labelledby={quantityLabelId}
                aria-describedby={quantityHint ? quantityHintId : undefined}
                className="flex min-h-12 items-center rounded-md border border-control bg-card @sm:mt-1.5"
              >
                <button
                  type="button"
                  aria-label={t.qtyDecrease}
                  onClick={() => setQty(Math.max(1, quantity - 1))}
                  disabled={quantity <= 1}
                  className="grid size-11 place-items-center text-pine transition-colors hover:bg-mint disabled:text-stone/60 disabled:hover:bg-transparent"
                >
                  <MinusIcon className="size-4" />
                </button>
                <output aria-live="polite" className="w-10 text-center font-semibold tabular-nums">
                  {quantity}
                </output>
                <button
                  type="button"
                  aria-label={t.qtyIncrease}
                  onClick={() => setQty(Math.min(addable, quantity + 1))}
                  disabled={!canAdd || quantity >= addable}
                  className="grid size-11 place-items-center text-pine transition-colors hover:bg-mint disabled:text-stone/60 disabled:hover:bg-transparent"
                >
                  <PlusIcon className="size-4" />
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={!canAdd || !hydrated || cartSyncBlocked}
              onClick={() => {
                addToCart(product, quantity);
                setQty(1);
              }}
              aria-describedby={quantityHint ? quantityHintId : undefined}
              className="min-h-12 min-w-0 flex-auto basis-48 text-balance rounded-md bg-pine px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:bg-blush disabled:text-stone"
            >
              {purchasable
                ? `${t.addToCart} · ${formatPrice(product.price * quantity, currency)}`
                : available
                  ? productCopy.outOfStock
                  : t.notAvailable}
            </button>
          </div>
          {quantityHint && (
            <p id={quantityHintId} className="mt-2 text-sm text-stone">
              {quantityHint}
            </p>
          )}

          <dl className="mt-6 space-y-4 rounded-lg bg-blush/60 p-5 text-sm">
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="col-span-2 grid grid-cols-subgrid items-center font-semibold text-pine">
                <TruckIcon className="size-5" />
                {t.delivery}
              </dt>
              <dd className="col-start-2 leading-relaxed text-ink/85">{t.deliveryNote}</dd>
            </div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="col-span-2 grid grid-cols-subgrid items-center font-semibold text-pine">
                <CardIcon className="size-5" />
                {t.payment}
              </dt>
              <dd className="col-start-2 leading-relaxed text-ink/85">{t.paymentNote}</dd>
            </div>
          </dl>
          {product.composition.length > 0 && (
            <section className="mt-6">
              <h2 className="font-display text-2xl text-pinedeep">{t.inside}</h2>
              <ul className="mt-3 grid list-disc gap-x-6 gap-y-2 pl-5 text-sm text-ink/85 marker:text-blossom sm:grid-cols-2 [overflow-wrap:anywhere]">
                {product.composition.map((item, index) => (
                  <li key={`${item}-${index}`}>{item}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <ProductReviews productId={product.id} />
    </main>
  );
}
