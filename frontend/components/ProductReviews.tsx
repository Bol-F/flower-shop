"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  REVIEW_BODY_MAX_LENGTH,
  apiErrorMessage,
  deleteMyReview,
  fetchProductReviewsPage,
  fetchProductSocial,
  submitReview,
  type ProductReview,
  type ProductSocial,
} from "@/lib/api";
import { copy, fill, formatShortDate } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Language } from "@/lib/types";

const STAR_PATH =
  "M10 1.8 l2.4 5 5.4 0.7 -4 3.8 1 5.4 -4.8 -2.6 -4.8 2.6 1 -5.4 -4 -3.8 5.4 -0.7 Z";

function dateLabel(value: string, language: Language) {
  return formatShortDate(new Date(value), language, "year");
}

/** First message of a DRF field error (["..."] or "..."). */
function fieldMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.find((item) => typeof item === "string") ?? "";
  return "";
}

/** Filled stars are solid; empty stars are outlined, so the score never relies on color alone. */
function Star({ filled, className }: { filled: boolean; className: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.4}
      strokeLinejoin="round"
      className={`${className} ${filled ? "text-pine" : "text-stone"}`}
    >
      <path d={STAR_PATH} />
    </svg>
  );
}

/** Read-only score with a text alternative for assistive technology. */
function Stars({ value, label, className }: { value: number; label: string; className: string }) {
  return (
    <span role="img" aria-label={label} className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} filled={n <= value} className={className} />
      ))}
    </span>
  );
}

export default function ProductReviews({ productId }: { productId: string }) {
  const { user, language, showToast } = useStore();
  const t = copy[language].reviews;
  const retryLabel = copy[language].detail.retry;
  const userId = user?.id ?? null;
  const ids = useId();
  const headingId = `${ids}-heading`;
  const legendId = `${ids}-legend`;
  const ratingErrorId = `${ids}-rating-error`;
  const bodyId = `${ids}-body`;
  const counterId = `${ids}-counter`;
  const bodyErrorId = `${ids}-body-error`;

  const [data, setData] = useState<ProductSocial | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Reviews shown so far: the summary's newest page plus any pages loaded on request.
  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const listGeneration = useRef(0);
  const focusReviewId = useRef<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // "Try again" disappears once clicked; the section heading stays and takes focus.
  const headingRef = useRef<HTMLHeadingElement>(null);

  // review form
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [ratingError, setRatingError] = useState("");
  const [bodyError, setBodyError] = useState("");
  const [formError, setFormError] = useState("");
  const firstRadioRef = useRef<HTMLInputElement>(null);

  /** Replaces the list with a fresh summary; any "Show more" still in flight is ignored. */
  const applySummary = (summary: ProductSocial) => {
    listGeneration.current += 1;
    setData(summary);
    setReviews(summary.reviews);
    setNextPage(summary.reviewsNextPage);
    setMoreLoading(false);
    setMoreFailed(false);
  };

  const onSummaryLoaded = useEffectEvent((summary: ProductSocial) => {
    applySummary(summary);
    setRating(summary.my_review?.rating ?? 0);
    setBody(summary.my_review?.body ?? "");
    setRatingError("");
    setBodyError("");
    setFormError("");
    setLoadFailed(false);
  });

  // Load the summary; refetch when the signed-in user changes so the caller's
  // own review comes through after hydration or sign-in. The form is seeded
  // here so it opens in "edit" mode for an existing review.
  useEffect(() => {
    let cancelled = false;
    fetchProductSocial(productId)
      .then((summary) => {
        if (!cancelled) onSummaryLoaded(summary);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [productId, userId, attempt]);

  // After "Show more", move focus to the first newly loaded review so keyboard
  // and screen-reader users continue where the new content starts.
  useEffect(() => {
    const id = focusReviewId.current;
    if (id === null) return;
    focusReviewId.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-review-id="${id}"]`)?.focus();
  }, [reviews]);

  async function onLoadMore() {
    if (nextPage === null || moreLoading) return;
    const generation = listGeneration.current;
    const page = nextPage;
    setMoreLoading(true);
    setMoreFailed(false);
    try {
      const result = await fetchProductReviewsPage(productId, page);
      if (generation !== listGeneration.current) return;
      // The list can only change through applySummary (which bumps the
      // generation) or this handler (guarded by moreLoading), so `reviews` is
      // current here. A review posted meanwhile shifts later pages: skip repeats.
      const seen = new Set(reviews.map((review) => review.id));
      const added = result.results.filter((review) => !seen.has(review.id));
      focusReviewId.current = added[0]?.id ?? null;
      setReviews([...reviews, ...added]);
      setNextPage(result.next ? page + 1 : null);
    } catch (error) {
      if (generation !== listGeneration.current) return;
      if (error instanceof ApiError && error.status === 404) setNextPage(null);
      else setMoreFailed(true);
    } finally {
      if (generation === listGeneration.current) setMoreLoading(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setBodyError("");
    if (rating < 1) {
      setRatingError(t.ratingRequired);
      firstRadioRef.current?.focus();
      return;
    }
    setRatingError("");
    setSending(true);
    try {
      const summary = await submitReview(productId, { rating, body: body.trim() });
      applySummary(summary);
      setRating(summary.my_review?.rating ?? rating);
      setBody(summary.my_review?.body ?? body.trim());
      showToast(t.posted, { tone: "success" });
    } catch (error) {
      const fields = error instanceof ApiError ? error.details : {};
      const bodyMessage = fieldMessage(fields.body);
      const ratingMessage = fieldMessage(fields.rating);
      if (bodyMessage) setBodyError(bodyMessage);
      if (ratingMessage) setRatingError(ratingMessage);
      if (!bodyMessage && !ratingMessage) setFormError(apiErrorMessage(error, t.failed));
    } finally {
      setSending(false);
    }
  }

  async function onDelete() {
    setFormError("");
    setSending(true);
    try {
      const summary = await deleteMyReview(productId);
      applySummary(summary);
      setRating(0);
      setBody("");
      setRatingError("");
      setBodyError("");
      // Without a delivered order the form does not come back, so keep focus here.
      if (!summary.canReview) headingRef.current?.focus();
      showToast(t.deleted, { tone: "success" });
    } catch (error) {
      setFormError(apiErrorMessage(error, t.failed));
    } finally {
      setSending(false);
    }
  }

  const loading = data === null && !loadFailed;
  const average = data?.rating_average ?? 0;
  const ratingCount = data?.rating_count ?? 0;
  const editing = Boolean(data?.my_review);
  const activeStars = hover || rating;
  // The summary holds only the newest page; say how much of the total is shown.
  const paginated = data !== null && data.rating_count > data.reviews.length;
  const countLabel = ratingCount === 1 ? t.countOne : fill(t.count, { count: ratingCount });

  return (
    <section
      id="reviews"
      tabIndex={-1}
      aria-labelledby={headingId}
      className="mt-10 scroll-mt-24 border-t border-line pt-6 focus:outline-none lg:mt-16 lg:pt-12"
    >
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="font-display text-3xl tracking-tight text-pinedeep focus:outline-none sm:text-4xl"
      >
        {t.title}
      </h2>

      <div className="mt-6 grid items-start gap-6 md:grid-cols-[minmax(290px,1fr)_minmax(0,2fr)] lg:gap-16">
        <div className="min-w-0 space-y-5">
          {ratingCount > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <p className="font-display text-5xl leading-none text-pinedeep">
                {average.toFixed(1)}
              </p>
              <div>
                <Stars
                  value={Math.round(average)}
                  label={fill(t.ratingLabel, { rating: average.toFixed(1) })}
                  className="size-5"
                />
                <p className="mt-1 text-sm text-stone">{countLabel}</p>
              </div>
            </div>
          )}

          {user && data && !data.canReview && (
            <p className="min-w-0 rounded-lg border border-line bg-card p-4 text-sm text-stone lg:p-6">
              {t.buyersOnly}
            </p>
          )}

          {user && data?.canReview && (
            <form
              onSubmit={onSubmit}
              noValidate
              className="min-w-0 rounded-lg border border-line bg-card p-4 lg:p-6"
            >
              <h3 className="font-display text-2xl text-pinedeep">
                {editing ? t.editTitle : t.writeTitle}
              </h3>

              <fieldset
                role="radiogroup"
                aria-labelledby={legendId}
                aria-required="true"
                aria-invalid={ratingError ? true : undefined}
                aria-describedby={ratingError ? ratingErrorId : undefined}
                className="mt-4 min-w-0"
              >
                <legend id={legendId} className="text-sm font-semibold text-ink">
                  {t.yourRating}
                </legend>
                <div className="mt-1 flex" onMouseLeave={() => setHover(0)}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label
                      key={n}
                      onMouseEnter={() => setHover(n)}
                      className="grid size-11 min-w-0 cursor-pointer place-items-center"
                    >
                      <input
                        ref={n === 1 ? firstRadioRef : undefined}
                        type="radio"
                        name={`${ids}-rating`}
                        value={n}
                        checked={rating === n}
                        onChange={() => {
                          setRating(n);
                          setRatingError("");
                        }}
                        onKeyDown={() => setHover(0)}
                        className="peer sr-only"
                      />
                      <span className="grid size-9 place-items-center rounded-sm peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-1 peer-focus-visible:outline-pine peer-focus-visible:outline-solid">
                        <Star filled={n <= activeStars} className="size-7" />
                      </span>
                      <span className="sr-only">{fill(t.starOption, { n })}</span>
                    </label>
                  ))}
                </div>
                {ratingError && (
                  <p id={ratingErrorId} role="alert" className="mt-1 text-sm text-berry">
                    {ratingError}
                  </p>
                )}
              </fieldset>

              <label htmlFor={bodyId} className="mt-4 block text-sm font-semibold text-ink">
                {t.bodyLabel}
              </label>
              <textarea
                id={bodyId}
                value={body}
                onChange={(event) => {
                  setBody(event.target.value);
                  setBodyError("");
                }}
                rows={4}
                maxLength={REVIEW_BODY_MAX_LENGTH}
                placeholder={t.placeholder}
                aria-invalid={bodyError ? true : undefined}
                aria-describedby={bodyError ? `${counterId} ${bodyErrorId}` : counterId}
                className="mt-1.5 w-full resize-y rounded-md border border-control bg-card px-3 py-2.5 text-base leading-relaxed text-ink placeholder:text-stone focus:border-pine aria-[invalid=true]:border-berry"
              />
              <p id={counterId} className="mt-1 text-right text-xs text-stone">
                {fill(t.characters, { count: body.length, max: REVIEW_BODY_MAX_LENGTH })}
              </p>
              {bodyError && (
                <p id={bodyErrorId} role="alert" className="mt-1 text-sm text-berry">
                  {bodyError}
                </p>
              )}

              {formError && (
                <p role="alert" className="mt-3 text-sm text-berry">
                  {formError}
                </p>
              )}

              <div className="mt-4 grid gap-3 sm:flex sm:flex-wrap sm:items-center">
                <button
                  type="submit"
                  disabled={sending}
                  className="min-h-11 flex-auto rounded-md bg-pine px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {editing ? t.update : t.submit}
                </button>
                {editing && (
                  <button
                    type="button"
                    onClick={onDelete}
                    disabled={sending}
                    className="min-h-11 rounded-md border border-line px-4 py-2 text-sm font-semibold text-berrydeep transition-colors hover:border-berry hover:bg-berrysoft disabled:opacity-60"
                  >
                    {t.delete}
                  </button>
                )}
              </div>
            </form>
          )}

          {!user && (
            <div className="min-w-0 rounded-lg border border-line bg-card p-4 lg:p-6">
              <p className="text-sm text-stone">{t.signIn}</p>
              <Link
                href="/profile?mode=login"
                className="mt-3 inline-flex min-h-11 items-center rounded-md bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
              >
                {t.signInCta}
              </Link>
            </div>
          )}
        </div>

        <div>
          {loadFailed && reviews.length === 0 ? (
            <div role="alert" className="border-y border-line py-6 text-sm text-stone">
              <p className="font-medium text-ink">{t.unavailable}</p>
              <p className="mt-1">{t.failed}</p>
              <button
                type="button"
                onClick={() => {
                  headingRef.current?.focus();
                  setLoadFailed(false);
                  setAttempt((value) => value + 1);
                }}
                className="mt-3 min-h-11 rounded-md border border-pine px-5 text-sm font-semibold text-pine transition-colors hover:bg-mint"
              >
                {retryLabel}
              </button>
            </div>
          ) : reviews.length === 0 ? (
            <p role="status" className="rounded-lg bg-blush/60 p-6 text-pretty text-pine">
              {loading ? t.loading : t.empty}
            </p>
          ) : (
            <>
              <ul ref={listRef} className="divide-y divide-line border-y border-line">
                {reviews.map((review) => (
                  <li
                    key={review.id}
                    data-review-id={review.id}
                    tabIndex={-1}
                    className="py-5 focus:outline-none focus-visible:outline-[3px] focus-visible:outline-pine"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="min-w-0 break-words text-sm font-semibold text-ink">
                        {review.author}
                        {review.is_mine && (
                          <span className="ml-2 rounded-sm border border-line px-1.5 py-0.5 text-xs font-medium text-stone">
                            {t.mine}
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-stone">{dateLabel(review.created_at, language)}</p>
                      <span className="ml-auto">
                        <Stars
                          value={review.rating}
                          label={fill(t.ratingLabel, { rating: review.rating })}
                          className="size-4"
                        />
                      </span>
                    </div>
                    {review.body && (
                      <p className="mt-3 whitespace-pre-wrap leading-relaxed text-ink/85 [overflow-wrap:anywhere]">
                        {review.body}
                      </p>
                    )}
                  </li>
                ))}
              </ul>

              {paginated && (
                <p aria-live="polite" className="mt-4 text-sm text-stone">
                  {fill(t.showing, {
                    shown: reviews.length,
                    total: Math.max(ratingCount, reviews.length),
                  })}
                </p>
              )}
              {moreFailed && (
                <p role="alert" className="mt-2 text-sm text-berry">
                  {t.moreFailed}
                </p>
              )}
              {nextPage !== null && (
                <button
                  type="button"
                  onClick={onLoadMore}
                  disabled={moreLoading}
                  aria-busy={moreLoading || undefined}
                  className="mt-3 min-h-11 rounded-md border border-pine px-6 text-sm font-semibold text-pine transition-colors hover:bg-mint disabled:cursor-wait disabled:opacity-70"
                >
                  {moreLoading ? t.loadingMore : t.showMore}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
