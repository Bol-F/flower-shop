"use client";

/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import type { MouseEvent } from "react";
import { availableStock, MAX_CART_LINE_QUANTITY, stockLimit } from "@/lib/selection-state";
import type { CartLine } from "@/lib/store";
import type { Currency } from "@/lib/types";
import BouquetArt from "../BouquetArt";
import { MinusIcon, PlusIcon, TrashIcon } from "../icons";
import { fill, type CartCopy } from "./checkoutText";

interface Props {
  lines: CartLine[];
  text: CartCopy;
  currency: Currency;
  formatPrice: (amount: number, currency: Currency) => string;
  onQuantityChange: (productId: string, qty: number) => void;
  onRemove: (productId: string) => void;
  onNavigate: () => void;
  /** While an order is being created from these lines they cannot change or be left. */
  disabled?: boolean;
}

const stepButton =
  "grid size-11 place-items-center rounded-md text-pine transition-colors hover:bg-field disabled:cursor-not-allowed disabled:text-stone/50 disabled:hover:bg-transparent";

export default function CartLines({
  lines,
  text,
  currency,
  formatPrice,
  onQuantityChange,
  onRemove,
  onNavigate,
  disabled = false,
}: Props) {
  const followLink = (event: MouseEvent<HTMLAnchorElement>) => {
    if (disabled) {
      event.preventDefault();
      return;
    }
    onNavigate();
  };

  return (
    <ul className="shrink-0 divide-y divide-line border-b border-line">
      {lines.map(({ product, qty }) => {
        const href = `/product/${product.slug ?? product.id}#top`;
        // Snapshots refresh from the server cart, so this reflects current stock.
        const limit = stockLimit(product);
        const shortBy = qty > limit;
        // The shop's stock or the per-line limit, whichever is lower, caps the line.
        const stockShort = limit === availableStock(product) && limit < MAX_CART_LINE_QUANTITY;
        const noticeId = `cart-line-${product.id}-stock`;
        return (
          <li key={product.id} className="flex gap-3 py-5 sm:gap-4">
            <Link
              href={href}
              onClick={followLink}
              tabIndex={-1}
              aria-hidden="true"
              className="relative grid h-24 w-20 shrink-0 place-items-center overflow-hidden rounded-md sm:h-28 sm:w-24"
              style={{ background: product.palette.backdrop }}
            >
              {product.image ? (
                <img src={product.image} alt="" className="h-full w-full object-cover" />
              ) : (
                <BouquetArt palette={product.palette} className="mx-auto w-full" />
              )}
            </Link>
            <div className="@container min-w-0 flex-1">
              <Link
                href={href}
                onClick={followLink}
                aria-disabled={disabled || undefined}
                className="line-clamp-2 break-words font-display text-xl leading-snug text-pinedeep underline-offset-4 hover:underline"
              >
                {product.name}
              </Link>
              <p className="mt-1 text-sm font-semibold tabular-nums text-pine">
                {formatPrice(product.price * qty, currency)}
              </p>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div
                  role="group"
                  aria-label={fill(text.quantity, { name: product.name })}
                  aria-describedby={shortBy ? noticeId : undefined}
                  className="inline-flex items-center rounded-md border border-line bg-paper"
                >
                  <button
                    type="button"
                    aria-label={fill(text.decrease, { name: product.name })}
                    disabled={disabled}
                    onClick={() => onQuantityChange(product.id, qty - 1)}
                    className={stepButton}
                  >
                    <MinusIcon className="size-3.5" />
                  </button>
                  <span className="min-w-7 text-center text-sm font-semibold tabular-nums">
                    {qty}
                  </span>
                  <button
                    type="button"
                    aria-label={fill(text.increase, { name: product.name })}
                    disabled={disabled || qty >= limit}
                    onClick={() => onQuantityChange(product.id, qty + 1)}
                    className={stepButton}
                  >
                    <PlusIcon className="size-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  aria-label={fill(text.remove, { name: product.name })}
                  disabled={disabled}
                  onClick={() => onRemove(product.id)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-1 hover:bg-berrysoft text-sm text-stone transition-colors hover:text-berrydeep disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-stone"
                >
                  <TrashIcon className="size-5" />
                  <span className="hidden @min-[15rem]:inline">{text.removeShort}</span>
                </button>
              </div>
              {shortBy && (
                <div id={noticeId} className="mt-1 text-sm text-berrydeep">
                  <p>
                    {limit === 0
                      ? text.unavailable
                      : stockShort
                        ? fill(text.onlyAvailable, { count: limit })
                        : fill(text.lineLimit, { count: limit })}
                  </p>
                  {limit > 0 && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onQuantityChange(product.id, limit)}
                      className="inline-flex min-h-11 items-center font-semibold text-pine underline underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {fill(text.setQuantity, { count: limit })}
                    </button>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
