"use client";

/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { useId, useState } from "react";
import type { Product } from "@/lib/types";
import { categoryName, copy } from "@/lib/i18n";
import { limitedByLineCap, stockLimit } from "@/lib/selection-state";
import { usePriceFormatter, useStore } from "@/lib/store";
import BouquetArt from "./BouquetArt";
import ProductReviews from "./ProductReviews";
import { HeartIcon, MinusIcon, PlusIcon, StarIcon } from "./icons";

function fill(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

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
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <nav aria-label={t.breadcrumb} className="text-sm text-stone">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href="/" className="underline-offset-4 hover:text-pine hover:underline">
              {t.home}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link
              href="/#catalog"
              onClick={() => setCategory(product.category)}
              className="underline-offset-4 hover:text-pine hover:underline"
            >
              {categoryName(language, product.category)}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-ink">
            {product.name}
          </li>
        </ol>
      </nav>

      <div className="mt-6 grid gap-8 lg:grid-cols-2 lg:gap-14">
        <div
          className="relative aspect-[4/5] overflow-hidden rounded-sm lg:aspect-square"
          style={{ background: product.palette.backdrop }}
        >
          {product.image && failedImage !== product.image ? (
            <img
              src={product.image}
              alt={product.name}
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
            <span className="absolute left-3 top-3 rounded-sm bg-card px-2 py-0.5 text-xs font-semibold text-pine">
              {productCopy.new}
            </span>
          )}
          <button
            type="button"
            aria-label={liked ? t.favoriteRemove : t.favoriteAdd}
            aria-pressed={liked}
            onClick={() => toggleFavorite(product)}
            disabled={!hydrated || cartSyncBlocked}
            className="absolute right-3 top-3 grid size-11 place-items-center rounded-sm bg-card text-pine transition-colors hover:bg-mint disabled:opacity-60"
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
            className="text-balance font-display text-3xl leading-tight text-pinedeep focus:outline-none sm:text-4xl"
          >
            {product.name}
          </h1>

          <p className="mt-3 text-sm text-stone">
            {product.rating !== null ? (
              <a
                href="#reviews"
                className="inline-flex min-h-11 items-center gap-1.5 underline-offset-4 hover:text-pine hover:underline"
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
              <span className="inline-flex min-h-11 items-center">{productCopy.noReviews}</span>
            )}
          </p>

          <p className="mt-2 text-2xl font-semibold text-ink">
            {formatPrice(product.price, currency)}
          </p>

          <div className="mt-6 flex flex-wrap items-end gap-3">
            <div>
              <p id={quantityLabelId} className="text-sm text-stone">
                {t.quantity}
              </p>
              <div
                role="group"
                aria-labelledby={quantityLabelId}
                aria-describedby={quantityHint ? quantityHintId : undefined}
                className="mt-1.5 flex items-center rounded-sm border border-line bg-card"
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
                  disabled={quantity >= addable}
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
              className="min-h-12 flex-1 rounded-sm bg-pine px-8 text-sm font-semibold text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:bg-line disabled:text-stone sm:flex-none"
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

          <dl className="mt-8 divide-y divide-line border-y border-line text-sm">
            <div className="grid gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-stone">{t.availability}</dt>
              <dd className="text-ink">{availability}</dd>
            </div>
            <div className="grid gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-stone">{t.delivery}</dt>
              <dd className="text-ink">{t.deliveryNote}</dd>
            </div>
            <div className="grid gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-stone">{t.payment}</dt>
              <dd className="text-ink">{t.paymentNote}</dd>
            </div>
            <div className="grid gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <dt className="text-stone">{t.soldBy}</dt>
              <dd className="break-words text-ink">{product.shop}</dd>
            </div>
          </dl>

          <section className="mt-8">
            <h2 className="font-display text-xl text-pinedeep">{t.about}</h2>
            <p className="mt-2 text-pretty text-sm leading-relaxed text-ink/85">
              {product.description}
            </p>
            {product.composition.length > 0 && (
              <>
                <h3 className="mt-5 text-sm font-semibold text-ink">{t.inside}</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink/85 marker:text-bronze">
                  {product.composition.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      </div>

      <ProductReviews productId={product.id} />
    </main>
  );
}
