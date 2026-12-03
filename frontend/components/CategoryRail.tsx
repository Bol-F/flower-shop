"use client";

import { useEffect, useState } from "react";
import { fallbackCatalogCategories, loadCatalogCategories } from "@/lib/catalog";
import { categoryName } from "@/lib/i18n";
import { useStore } from "@/lib/store";

export default function CategoryRail() {
  const { category, setCategory, language } = useStore();
  const [categories, setCategories] = useState(fallbackCatalogCategories);

  useEffect(() => {
    let active = true;
    loadCatalogCategories()
      .then((items) => {
        if (active) setCategories(items);
      })
      .catch(() => {
        if (active) setCategories(fallbackCatalogCategories);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <nav
      id="collections"
      aria-label="Categories"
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
                  document.getElementById("catalog")?.scrollIntoView({ behavior: "smooth" });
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
