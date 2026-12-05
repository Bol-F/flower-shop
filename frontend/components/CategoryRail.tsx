"use client";

import { categoryName, copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Category } from "@/lib/types";

/** Live category filters. Renders an empty band of the same height while loading. */
export default function CategoryRail({
  categories,
  loading = false,
}: {
  categories: Category[];
  loading?: boolean;
}) {
  const { category, setCategory, language } = useStore();
  const t = copy[language].catalog;

  if (loading && categories.length === 0)
    return (
      <div aria-hidden="true" className="mx-auto max-w-[1440px] px-4 sm:px-8">
        <div className="h-[3.375rem] border-y border-line" />
      </div>
    );
  if (categories.length === 0) return null;

  return (
    <nav
      id="collections"
      aria-label={t.categoriesLabel}
      className="mx-auto max-w-[1440px] scroll-mt-20 px-4 sm:px-8"
    >
      <ul className="flex overflow-x-auto border-y border-line px-1 py-1 lg:justify-between">
        {categories.map((cat) => {
          const active = category === cat.id;
          return (
            <li key={cat.id} className="shrink-0 border-r border-line last:border-r-0 lg:flex-1">
              <button
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setCategory(active ? null : cat.id);
                  const reduceMotion = window.matchMedia(
                    "(prefers-reduced-motion: reduce)",
                  ).matches;
                  document
                    .getElementById("catalog")
                    ?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
                }}
                className={`min-h-11 whitespace-nowrap px-4 font-display text-base focus-visible:outline-offset-[-3px] sm:px-5 lg:w-full ${active ? "bg-pine text-white hover:bg-pinedeep" : "text-pinedeep hover:bg-mint"}`}
              >
                {categoryName(language, cat.id)}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
