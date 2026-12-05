import type { ReactNode } from "react";

/* Shared building blocks for the account and staff screens: hairline panels,
   small radii, pine actions and berry only for errors. */

export const panelClass = "rounded-md border border-line bg-card p-5 sm:p-6";

export const headingClass = "font-display text-2xl leading-tight text-ink";

export const labelClass = "block text-sm font-medium text-ink";

export const hintClass = "mt-1.5 text-sm text-stone";

/** A form control without outer spacing; inputClass adds the gap below its label. */
export const controlClass =
  "block min-h-11 w-full min-w-0 rounded-sm border border-line bg-card px-3 py-2 text-base text-ink transition-colors placeholder:text-stone focus:border-pine aria-[invalid=true]:border-berry disabled:bg-field disabled:text-stone";

export const inputClass = `mt-1.5 ${controlClass}`;

export const selectClass = `${inputClass} cursor-pointer`;

export const primaryButtonClass =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-sm bg-pine px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-pinedeep disabled:cursor-not-allowed disabled:opacity-60";

export const secondaryButtonClass =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-sm border border-line bg-card px-4 py-2 text-sm font-semibold text-ink transition-colors hover:border-pine hover:text-pine disabled:cursor-not-allowed disabled:opacity-50";

export const textButtonClass =
  "inline-flex min-h-11 items-center font-semibold text-pine underline-offset-4 hover:underline";

/** Joins the ids that currently describe a field, for aria-describedby. */
export function describedBy(...ids: Array<string | false | null | undefined>) {
  const value = ids.filter(Boolean).join(" ");
  return value || undefined;
}

/**
 * An error that screen readers announce as soon as it appears. Handlers clear
 * the message before each attempt, so a repeated error is announced again.
 */
export function FormError({
  id,
  message,
  className = "",
  children,
}: {
  id?: string;
  message: string;
  className?: string;
  children?: ReactNode;
}) {
  if (!message) return null;
  return (
    <div
      id={id}
      role="alert"
      className={`rounded-sm border border-berry/30 bg-berrysoft px-3 py-2.5 text-sm text-berrydeep ${className}`}
    >
      <p>{message}</p>
      {children}
    </div>
  );
}

/** Polite, non-error feedback such as a completed action. */
export function FormStatus({ message, className = "" }: { message: string; className?: string }) {
  return (
    <p role="status" className={`text-sm text-stone ${message ? className : "sr-only"}`}>
      {message}
    </p>
  );
}

export function LoadingRows({ label = "Loading" }: { label?: string }) {
  return (
    <div className="grid gap-3 py-2" aria-busy="true">
      {[0, 1, 2].map((item) => (
        <div
          key={item}
          className="animate-pulse rounded-sm border border-line p-4 motion-reduce:animate-none"
        >
          <div className="h-4 w-36 rounded-sm bg-field" />
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <div className="h-3 rounded-sm bg-field" />
            <div className="h-3 rounded-sm bg-field" />
            <div className="h-3 rounded-sm bg-field" />
          </div>
        </div>
      ))}
      <p className="sr-only" role="status">
        {label}
      </p>
    </div>
  );
}

export function EmptyPanel({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="border-t border-line py-10 text-center">
      <p className="font-display text-xl text-ink">{title}</p>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-stone">{text}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
