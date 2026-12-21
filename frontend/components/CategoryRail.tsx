"use client";

import { categoryName, copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { Category } from "@/lib/types";
import BotanicalIcon from "./BotanicalIcon";

export default function CategoryRail({
  categories,
  loading = false,
}: {
  categories: Category[];
  loading?: boolean;
}) {
  const { category, setCategory, language } = useStore();

  if (!categories.length)
    return loading ? <div aria-hidden="true" className="h-24 md:h-28" /> : null;

  const options = [
    { id: null, label: copy[language].footer.allBouquets },
    ...categories.map(({ id }) => ({ id, label: categoryName(language, id) })),
  ];

  return (
    <nav
      id="collections"
      aria-label={copy[language].catalog.categoriesLabel}
      className="scroll-mt-20 border-b border-line bg-card"
    >
      <ul className="category-strip flex snap-x justify-between overflow-x-auto">
        {options.map(({ id, label }) => {
          const active = category === id;
          return (
            <li key={id ?? "all-bouquets"} className="shrink-0 snap-start">
              <button
                type="button"
                aria-pressed={active}
                onClick={(event) => {
                  setCategory(active ? null : id);
                  event.currentTarget.scrollIntoView?.({ block: "start", inline: "center" });
                }}
                className={`group flex h-24 scroll-mt-16 lg:scroll-mt-20 w-full min-w-0 flex-col items-center justify-center gap-1.5 border-b-2 px-1 text-[0.8rem] font-medium focus-visible:outline-offset-[-3px] md:h-28 md:px-2 md:text-sm ${active ? "border-pine text-pine" : "border-transparent text-ink hover:border-blossom/50"}`}
              >
                <BotanicalIcon
                  id={id ?? "all"}
                  className="size-9 shrink-0 text-pine transition-transform group-hover:-translate-y-0.5 md:size-10"
                />
                <span className="max-w-full text-balance leading-tight [overflow-wrap:anywhere] max-lg:min-h-[2.5em]">
                  {label}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
