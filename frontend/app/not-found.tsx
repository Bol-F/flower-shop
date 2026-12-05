import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-20 sm:px-8">
      <section className="border-y border-line py-10">
        <h1 className="font-display text-3xl text-pinedeep sm:text-4xl">
          We can&apos;t find that page
        </h1>
        <p className="mt-3 text-sm text-stone">
          The link may be out of date, or the bouquet is no longer listed.
        </p>
        <Link
          href="/#catalog"
          className="mt-6 inline-flex min-h-11 items-center rounded-sm bg-pine px-6 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
        >
          Browse bouquets
        </Link>
      </section>
    </main>
  );
}
