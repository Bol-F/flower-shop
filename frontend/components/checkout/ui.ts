// Shared class lists so every checkout part uses the same restrained language:
// hairline borders, small radii, sentence-case labels and 44px targets.

export const sectionTitle = "font-display text-2xl leading-tight tracking-tight text-pinedeep";

export const fieldLabel = "block text-sm font-semibold text-ink";

export const fieldHint = "mt-1 text-xs leading-relaxed text-stone";

export const inputClass =
  "block min-h-11 w-full min-w-0 rounded-md border border-control bg-card px-3 py-2 text-base text-ink transition-colors placeholder:text-stone hover:border-stone focus:border-pine focus:ring-1 focus:ring-pine disabled:cursor-not-allowed disabled:bg-field aria-[invalid=true]:border-berry sm:text-sm";

export const primaryButton =
  "inline-flex min-h-12 items-center justify-center rounded-md bg-pine px-5 py-2 text-center text-sm font-semibold leading-tight text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:opacity-60";

export const secondaryButton =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-card px-4 py-2 text-center text-sm font-semibold leading-tight text-ink transition-colors hover:border-pine hover:text-pine disabled:cursor-not-allowed disabled:opacity-60";

export const textButton =
  "inline-flex min-h-11 items-center text-sm font-semibold text-pine underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:opacity-60";

export const errorBox =
  "rounded-r-md border-l-2 border-berry bg-berrysoft px-3 py-2 text-sm text-berrydeep";

export const noticeBox =
  "rounded-r-md border-l-2 border-bronze bg-paper px-3 py-2 text-sm text-ink";
