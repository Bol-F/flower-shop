"use client";

import type { AuthUser } from "@/lib/api";
import { copy, fill, plural } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import { HeartIcon, ShieldIcon, TruckIcon } from "../icons";
import AccountProfileForm from "./AccountProfileForm";
import ConnectedAccounts from "./ConnectedAccounts";
import CustomerOrderHistory from "./CustomerOrderHistory";
import EmailVerificationNotice from "./EmailVerificationNotice";
import FavoritesSection from "./FavoritesSection";
import SecurityPanel from "./SecurityPanel";
import { secondaryButtonClass } from "./ui";

export default function CustomerProfile({ user }: { user: AuthUser }) {
  const { name, currency, language, signOut } = useStore();
  const t = copy[language].profile;
  const displayName = (name || user.username).trim();

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words font-display text-3xl leading-tight text-pinedeep sm:text-4xl">
            {displayName ? fill(t.hello, { name: displayName }) : t.yourAccount}
          </h1>
          <p className="mt-2 text-sm text-stone [overflow-wrap:anywhere]">{user.email}</p>
          <p className="mt-1 text-sm font-medium text-pine">
            {plural(language, user.loyalty_points, t.points)}
          </p>
        </div>
        <button type="button" onClick={signOut} className={secondaryButtonClass}>
          {copy[language].nav.signOut}
        </button>
      </header>

      <nav
        aria-label={t.yourAccount}
        className="mt-4 flex flex-wrap gap-x-6 border-y border-line py-1 text-sm font-medium text-pine"
      >
        {[
          { href: "#orders", label: copy[language].orders.title, Icon: TruckIcon },
          { href: "#favorites", label: copy[language].favorites.title, Icon: HeartIcon },
          { href: "#security", label: copy[language].security.title, Icon: ShieldIcon },
        ].map(({ href, label, Icon }) => (
          <a
            key={href}
            href={href}
            className="inline-flex min-h-11 items-center gap-2 underline-offset-4 hover:underline"
          >
            <Icon className="size-5 shrink-0" />
            {label}
          </a>
        ))}
      </nav>

      <EmailVerificationNotice user={user} />

      <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <AccountProfileForm user={user} variant="customer" />
        <div id="security" tabIndex={-1} className="grid scroll-mt-24 grid-cols-1 gap-5">
          <SecurityPanel user={user} />
          <ConnectedAccounts user={user} />
        </div>
      </div>

      <div className="mt-10">
        <CustomerOrderHistory currency={currency} />
      </div>

      <div className="mt-10">
        <FavoritesSection />
      </div>
    </main>
  );
}
