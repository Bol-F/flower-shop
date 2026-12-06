"use client";

import { useEffect } from "react";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const { language } = useStore();
  const t = copy[language].page;
  useEffect(() => {
    // Server errors arrive redacted (only a digest), so log rather than show them.
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto max-w-2xl px-4 py-20 sm:px-8">
      <section role="alert" className="border-y border-line py-10">
        <h1 className="font-display text-3xl text-pinedeep sm:text-4xl">{t.errorTitle}</h1>
        <p className="mt-3 text-sm text-stone">{t.errorText}</p>
      </section>
      <button
        type="button"
        onClick={() => retry()}
        className="mt-6 min-h-11 rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
      >
        {copy[language].account.tryAgain}
      </button>
    </main>
  );
}
