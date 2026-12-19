"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { loadCatalogProduct } from "@/lib/catalog";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Product } from "@/lib/types";
import ProductDetail from "./ProductDetail";

/** A server-rendered product younger than this is shown as is, without a second request. */
export const PRODUCT_FRESH_MS = 60_000;
/** Refreshes triggered by window focus are at least this far apart. */
export const PRODUCT_FOCUS_REFRESH_MS = 30_000;

type Status = "ready" | "loading" | "missing" | "error";

function isFresh(product: Product | null, fetchedAt: number | null) {
  // Compare both ways so a client clock far from the server's never skips a refresh.
  return (
    product !== null && fetchedAt !== null && Math.abs(Date.now() - fetchedAt) < PRODUCT_FRESH_MS
  );
}

export default function ProductPageClient({
  id,
  initialProduct,
  fetchedAt = null,
}: {
  id: string;
  initialProduct: Product | null;
  /** Server time (ms) when initialProduct was fetched. */
  fetchedAt?: number | null;
}) {
  const { language } = useStore();
  const t = copy[language].detail;
  const [product, setProduct] = useState<Product | null>(initialProduct);
  const [status, setStatus] = useState<Status>(initialProduct ? "ready" : "loading");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const regionRef = useRef<HTMLDivElement>(null);
  // "Try again" is replaced by the loading state and then by the result, so
  // focus follows: to the loading message, then to the page heading.
  const focusAfterRetry = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let generation = 0;
    let lastAttempt = 0;
    const refresh = () => {
      const current = ++generation;
      lastAttempt = Date.now();
      loadCatalogProduct(id)
        .then((item) => {
          if (cancelled || current !== generation) return;
          setProduct(item);
          setStatus("ready");
          setRefreshFailed(false);
        })
        .catch((error: unknown) => {
          if (cancelled || current !== generation) return;
          if (error instanceof ApiError && error.status === 404) {
            setProduct(null);
            setStatus("missing");
            return;
          }
          // Keep a product already on screen and say it may be out of date.
          setRefreshFailed(true);
          setStatus((value) => (value === "ready" || value === "missing" ? value : "error"));
        });
    };

    if (attempt > 0 || !isFresh(initialProduct, fetchedAt)) refresh();
    else lastAttempt = Date.now();

    const onFocus = () => {
      if (Date.now() - lastAttempt >= PRODUCT_FOCUS_REFRESH_MS) refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [id, initialProduct, fetchedAt, attempt]);

  // Move focus with the DOM replacement, before a previous render's passive
  // effect can consume the retry request or the browser paints an unfocused page.
  useLayoutEffect(() => {
    if (!focusAfterRetry.current) return;
    const region = regionRef.current;
    if (status !== "loading") focusAfterRetry.current = false;
    region
      ?.querySelector<HTMLElement>(status === "loading" ? "[data-loading-status]" : "h1")
      ?.focus();
  }, [status]);

  let content: ReactNode;
  if (product && status === "ready") {
    content = (
      <>
        {refreshFailed && (
          <p
            role="status"
            className="mx-auto max-w-7xl border-b border-line px-4 py-3 text-sm text-stone sm:px-8"
          >
            {t.refreshFailed}
          </p>
        )}
        <ProductDetail product={product} />
      </>
    );
  } else if (status === "loading") {
    content = (
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8" aria-busy="true">
        <p
          role="status"
          data-loading-status
          tabIndex={-1}
          className="text-sm text-stone focus:outline-none"
        >
          {t.loading}
        </p>
        <div aria-hidden="true" className="mt-6 grid gap-8 lg:grid-cols-2 lg:gap-14">
          <div className="aspect-[4/5] animate-pulse rounded-sm bg-herowash motion-reduce:animate-none lg:aspect-square" />
          <div className="space-y-4">
            <div className="h-9 w-3/4 rounded-sm bg-herowash" />
            <div className="h-5 w-1/3 rounded-sm bg-herowash" />
            <div className="h-12 w-full rounded-sm bg-herowash sm:w-2/3" />
          </div>
        </div>
      </main>
    );
  } else {
    content = (
      <main className="mx-auto max-w-2xl px-4 py-16 sm:px-8">
        <section className="border-y border-line py-10">
          {status === "missing" ? (
            <>
              <h1 tabIndex={-1} className="font-display text-3xl text-pinedeep focus:outline-none">
                {t.missingTitle}
              </h1>
              <p className="mt-3 text-sm text-stone">{t.missingText}</p>
              <Link
                href="/#catalog"
                className="mt-6 inline-flex min-h-11 items-center rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
              >
                {t.browse}
              </Link>
            </>
          ) : (
            <>
              <div role="alert">
                <h1
                  tabIndex={-1}
                  className="font-display text-3xl text-pinedeep focus:outline-none"
                >
                  {t.unavailableTitle}
                </h1>
                <p className="mt-3 text-sm text-stone">{t.unavailableText}</p>
              </div>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => {
                    focusAfterRetry.current = true;
                    setStatus("loading");
                    setRefreshFailed(false);
                    setAttempt((value) => value + 1);
                  }}
                  className="min-h-11 rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
                >
                  {t.retry}
                </button>
                <Link
                  href="/#catalog"
                  className="inline-flex min-h-11 items-center rounded-sm border border-line px-6 text-sm font-semibold text-pine transition-colors hover:border-pine"
                >
                  {t.browse}
                </Link>
              </div>
            </>
          )}
        </section>
      </main>
    );
  }

  return (
    <div ref={regionRef} className="contents">
      {content}
    </div>
  );
}
