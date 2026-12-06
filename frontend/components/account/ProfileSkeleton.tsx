"use client";

import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

/** Neutral placeholder shown until the browser's saved sign-in has been read. */
export default function ProfileSkeleton() {
  const { language } = useStore();
  return (
    <main
      aria-busy="true"
      className="mx-auto min-h-[calc(100vh-66px)] w-full max-w-6xl px-4 py-10 sm:px-8"
    >
      <p role="status" className="sr-only">
        {copy[language].profile.loading}
      </p>
      <div aria-hidden="true" className="animate-pulse motion-reduce:animate-none">
        <div className="h-9 w-56 max-w-full rounded-sm bg-field" />
        <div className="mt-3 h-4 w-40 max-w-full rounded-sm bg-field" />
        <div className="mt-8 grid gap-5 lg:grid-cols-2">
          {[0, 1].map((panel) => (
            <div key={panel} className="rounded-md border border-line bg-card p-6">
              <div className="h-6 w-36 rounded-sm bg-field" />
              <div className="mt-6 grid gap-4">
                <div className="h-11 rounded-sm bg-field" />
                <div className="h-11 rounded-sm bg-field" />
                <div className="h-11 rounded-sm bg-field" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
