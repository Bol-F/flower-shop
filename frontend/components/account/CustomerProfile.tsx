"use client";

import type { AuthUser } from "@/lib/api";
import { copy, fill, plural } from "@/lib/i18n";
import { useStore } from "@/lib/store";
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
    <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div className="min-w-0">
          <h1 className="break-words font-display text-3xl leading-tight text-pinedeep sm:text-4xl">
            {displayName ? fill(t.hello, { name: displayName }) : t.yourAccount}
          </h1>
          <p className="mt-2 break-all text-sm text-stone">{user.email}</p>
          <p className="mt-1 text-sm text-ink">{plural(language, user.loyalty_points, t.points)}</p>
        </div>
        <button type="button" onClick={signOut} className={secondaryButtonClass}>
          {copy[language].nav.signOut}
        </button>
      </header>

      <EmailVerificationNotice user={user} />

      <div className="mt-8 grid items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <AccountProfileForm user={user} variant="customer" />
        <div className="grid gap-5">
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
