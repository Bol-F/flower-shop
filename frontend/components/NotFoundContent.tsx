"use client";

import Link from "next/link";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

/** The 404 message, in the interface language once the saved preferences are known. */
export default function NotFoundContent() {
  const { language } = useStore();
  const t = copy[language].page;

  return (
    <main className="mx-auto max-w-2xl px-4 py-20 sm:px-8">
      <section className="border-y border-line py-10">
        <h1 className="font-display text-3xl text-pinedeep sm:text-4xl">{t.notFoundTitle}</h1>
        <p className="mt-3 text-sm text-stone">{t.notFoundText}</p>
        <Link
          href="/#catalog"
          className="mt-6 inline-flex min-h-11 items-center rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
        >
          {copy[language].detail.browse}
        </Link>
      </section>
    </main>
  );
}
