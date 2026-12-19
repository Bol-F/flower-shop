"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { fetchAdminUnreadCount, fetchCities, type ApiCity } from "@/lib/api";
import { activeCities, findServedCity } from "@/lib/cities";
import { copy, fill, languages } from "@/lib/i18n";
import { subscribeAccountPoll } from "@/lib/polling";
import { useStore } from "@/lib/store";
import { CartIcon, ChevronIcon, MenuIcon, PinIcon, UserIcon } from "./icons";
import SupportChat from "./SupportChat";

const CartDrawer = dynamic(() => import("./checkout/CartDrawer"), { ssr: false });

function LanguageSwitch() {
  const { language, setLanguage } = useStore();

  return (
    <div className="relative inline-flex items-center rounded-full bg-blush text-sm font-extrabold text-raspberry transition focus-within:ring-2 focus-within:ring-blossomdeep/30 hover:bg-blushdeep">
      <select
        value={language}
        onChange={(event) => setLanguage(event.target.value as typeof language)}
        aria-label={copy[language].nav.language}
        className="h-10 cursor-pointer appearance-none bg-transparent py-2 pl-3.5 pr-8 outline-none"
      >
        {languages.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-3.5" />
    </div>
  );
}

function CitySwitch({ className = "" }: { className?: string }) {
  const { city, setCity, language } = useStore();
  const [cities, setCities] = useState<ApiCity[]>([]);

  useEffect(() => {
    let active = true;
    async function loadCities() {
      try {
        const data = await fetchCities();
        if (active) setCities(activeCities(data));
      } catch {
        if (active) setCities([]);
      }
    }
    void loadCities();
    return () => {
      active = false;
    };
  }, []);

  // Only cities the API serves. Until (or unless) the list loads, show just the
  // stored choice rather than cities whose catalog would be empty.
  const served = findServedCity(cities, city);
  const options = cities.length ? cities.map((item) => item.name) : [city].filter(Boolean);
  // A stored city the API does not serve gets its own disabled entry, so the
  // select shows the mismatch and picking a served city fires a change.
  const unserved = cities.length > 0 && !served;

  return (
    <div
      className={`relative inline-flex items-center rounded-full border border-line bg-card text-sm font-bold text-ink/75 transition focus-within:border-blossomdeep focus-within:ring-2 focus-within:ring-blossomdeep/20 hover:border-blossomdeep/50 ${className}`}
    >
      <PinIcon className="pointer-events-none absolute left-3 size-4 text-blossomdeep" />
      <select
        value={served?.name ?? city}
        onChange={(event) => setCity(event.target.value)}
        aria-label={copy[language].nav.deliveryCity}
        className="h-10 w-full cursor-pointer appearance-none bg-transparent py-2 pl-9 pr-8 outline-none"
      >
        {unserved && (
          <option value={city} disabled>
            {copy[language].nav.chooseCity}
          </option>
        )}
        {options.map((item) => (
          <option key={item} value={item}>
            {item}
          </option>
        ))}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-3.5 text-stone" />
    </div>
  );
}

interface AccountMenuProps {
  displayName: string;
  isStaff: boolean;
  unreadCount: number;
  onSignOut: () => void;
}

function AccountMenu({ displayName, isStaff, unreadCount, onSignOut }: AccountMenuProps) {
  const { language } = useStore();
  const t = copy[language].nav;
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  const initial = displayName.trim().charAt(0).toUpperCase();

  return (
    <div
      ref={menuRef}
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={fill(t.accountMenu, { name: displayName })}
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={`flex h-10 items-center gap-2 rounded-full px-2 pr-3 text-sm font-bold transition ${
          open ? "bg-blushdeep text-ink" : "bg-blush text-ink hover:bg-blushdeep"
        }`}
      >
        <span className="grid size-7 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white shadow-glow">
          {initial || <UserIcon className="size-4" />}
        </span>
        <span className="max-w-28 truncate">{displayName}</span>
        <ChevronIcon className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label={t.account}
          className="absolute right-0 top-[calc(100%+10px)] z-50 w-56 overflow-hidden rounded-2xl border border-line bg-card p-2 text-sm font-bold text-ink shadow-soft"
        >
          <Link
            href="/profile"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition hover:bg-blush"
          >
            <UserIcon className="size-4.5 text-blossomdeep" />
            {t.profileAndOrders}
          </Link>
          {!isStaff ? (
            <Link
              href="/profile#favorites"
              onClick={() => setOpen(false)}
              className="block rounded-xl px-3 py-2.5 transition hover:bg-blush"
            >
              {t.savedFlowers}
            </Link>
          ) : null}
          {isStaff ? (
            <Link
              href="/admin"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between rounded-xl px-3 py-2.5 transition hover:bg-blush"
            >
              <span>{t.messages}</span>
              {unreadCount > 0 ? (
                <span className="grid min-w-5 place-items-center rounded-full bg-blossomdeep px-1.5 text-[11px] leading-5 text-white">
                  {unreadCount}
                </span>
              ) : null}
            </Link>
          ) : null}
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            onClick={() => {
              onSignOut();
              setOpen(false);
            }}
            className="w-full rounded-xl px-3 py-2.5 text-left text-stone transition hover:bg-blush hover:text-blossomdeep"
          >
            {t.signOut}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function Header() {
  const { user, name, cartCount, hydrated, language, signOut } = useStore();
  const t = copy[language].nav;
  const [cartOpen, setCartOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adminUnreadCount, setAdminUnreadCount] = useState(0);

  const badgeCount = hydrated ? cartCount : 0;
  const displayName = user?.username || name || t.profile;
  const isSignedIn = hydrated && Boolean(user);
  const isStaff = Boolean(user?.is_staff);
  const visibleAdminUnreadCount = isStaff ? adminUnreadCount : 0;

  useEffect(() => {
    if (!hydrated || !isStaff) {
      return;
    }

    let active = true;
    async function loadUnread() {
      try {
        // A server-side count: the message list is paginated and would undercount.
        const count = await fetchAdminUnreadCount();
        if (active) setAdminUnreadCount(count);
      } catch {
        if (active) setAdminUnreadCount(0);
      }
    }

    void loadUnread();
    // The account timer is shared with the support chat, pauses in hidden tabs
    // and stops on sign-out.
    const stopPolling = subscribeAccountPoll(() => void loadUnread());

    return () => {
      active = false;
      stopPolling();
    };
  }, [hydrated, isStaff]);

  return (
    <header
      className={`sticky top-0 border-b border-line bg-paper ${cartOpen ? "z-[70]" : "z-40"}`}
    >
      <div className="mx-auto flex h-[66px] max-w-[1440px] min-w-0 items-center gap-2 px-4 sm:gap-5 sm:px-8 lg:px-12">
        <Link href="/" className="min-w-0 shrink">
          <span className="block font-display text-[clamp(1.3rem,6vw,2rem)] leading-tight tracking-tight text-pinedeep">
            Bloom &amp; Petal
          </span>
        </Link>

        <nav className="ml-auto hidden items-center gap-2 text-base font-bold text-ink/80 lg:flex">
          {!isStaff && (
            <Link
              href="/#catalog"
              className="rounded-full px-3 py-2 transition hover:bg-blush hover:text-blossomdeep"
            >
              {t.shop}
            </Link>
          )}
          {isSignedIn ? (
            <AccountMenu
              displayName={displayName}
              isStaff={isStaff}
              unreadCount={visibleAdminUnreadCount}
              onSignOut={signOut}
            />
          ) : hydrated ? (
            <Link
              href="/profile?mode=login"
              className="flex items-center gap-2 rounded-full bg-blossomdeep px-4 py-2 text-sm font-extrabold text-white transition hover:bg-raspberry"
            >
              <UserIcon className="size-4" />
              {t.login}
            </Link>
          ) : null}
          <CitySwitch />
          <LanguageSwitch />
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1.5 lg:ml-0">
          <SupportChat />
          {!isStaff && (
            <div className="relative">
              <button
                type="button"
                aria-label={fill(t.cart, { count: badgeCount })}
                aria-expanded={cartOpen}
                aria-haspopup="dialog"
                aria-controls={cartOpen ? "cart-dialog" : undefined}
                onClick={() => setCartOpen(!cartOpen)}
                className={`relative grid size-11 place-items-center text-ink transition hover:bg-mint hover:text-pine ${
                  cartOpen ? "bg-blush text-blossomdeep" : ""
                }`}
              >
                <CartIcon className="size-5.5" />
                {badgeCount > 0 && (
                  <span
                    key={badgeCount}
                    className="absolute right-0 top-0 grid min-w-5 animate-pop place-items-center rounded-full bg-blossomdeep px-1 text-[10px] font-bold text-white"
                  >
                    {badgeCount}
                  </span>
                )}
              </button>
              {cartOpen && <CartDrawer onClose={() => setCartOpen(false)} />}
            </div>
          )}

          <button
            type="button"
            aria-label={t.openMenu}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
            className="grid size-11 place-items-center text-pine transition hover:bg-mint lg:hidden"
          >
            <MenuIcon className="size-6" />
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="border-t border-line bg-card px-5 py-4 shadow-soft lg:hidden">
          <nav className="mx-auto flex max-w-[1480px] flex-col gap-3 text-base font-bold">
            {!isStaff && (
              <Link
                href="/#catalog"
                onClick={() => setMenuOpen(false)}
                className="rounded-2xl px-3 py-2 transition hover:bg-blush"
              >
                {t.shop}
              </Link>
            )}
            <Link
              href={isSignedIn ? "/profile" : "/profile?mode=login"}
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 rounded-2xl px-3 py-2 transition hover:bg-blush"
            >
              {isSignedIn && (
                <span className="grid size-8 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white">
                  {displayName.trim().charAt(0).toUpperCase()}
                </span>
              )}
              {isSignedIn ? displayName : t.login}
            </Link>
            {isSignedIn && isStaff && (
              <Link
                href="/admin"
                onClick={() => setMenuOpen(false)}
                className="flex items-center justify-between rounded-2xl px-3 py-2 transition hover:bg-blush"
              >
                <span>{t.messages}</span>
                {visibleAdminUnreadCount > 0 && (
                  <span className="grid min-w-6 place-items-center rounded-full bg-blossomdeep px-2 text-xs font-extrabold leading-6 text-white">
                    {visibleAdminUnreadCount}
                  </span>
                )}
              </Link>
            )}
            {isSignedIn && (
              <button
                type="button"
                onClick={() => {
                  signOut();
                  setMenuOpen(false);
                }}
                className="rounded-full border border-line px-5 py-3 text-left font-extrabold text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
              >
                {t.signOut}
              </button>
            )}
            <div className="pt-1">
              <CitySwitch className="w-full" />
            </div>
            <div className="pt-1">
              <LanguageSwitch />
            </div>
            {isSignedIn && !isStaff && (
              <Link
                href="/profile#favorites"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 rounded-2xl px-3 py-2 transition hover:bg-blush sm:hidden"
              >
                <UserIcon className="size-5" />
                {t.favorites}
              </Link>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
