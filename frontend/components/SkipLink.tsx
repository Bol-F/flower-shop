"use client";

import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

/** First focus stop on every page: jumps past the header to the page content. */
export default function SkipLink() {
  const { language } = useStore();
  return (
    <a
      href="#main-content"
      className="sr-only z-[100] bg-card px-4 py-3 font-semibold text-pine focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
    >
      {copy[language].page.skipToContent}
    </a>
  );
}
