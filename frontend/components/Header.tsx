"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import { fetchAdminUnreadCount, fetchCities, type ApiCity } from "@/lib/api";
import { activeCities, findServedCity } from "@/lib/cities";
import { copy, fill, languages } from "@/lib/i18n";
import { subscribeAccountPoll } from "@/lib/polling";
import { useStore } from "@/lib/store";
import { CartIcon, ChevronIcon, CloseIcon, GlobeIcon, MenuIcon, PinIcon, UserIcon } from "./icons";
import BotanicalIcon from "./BotanicalIcon";
import SupportChat from "./SupportChat";

const CartDrawer = dynamic(() => import("./checkout/CartDrawer"), { ssr: false });

const pickerFrame =
  "relative inline-flex items-center rounded-sm text-pine focus-within:ring-2 focus-within:ring-pine hover:bg-mint max-lg:w-full max-lg:border max-lg:border-line max-lg:bg-card";
const pickerControl =
  "h-11 cursor-pointer appearance-none bg-transparent py-2 pl-9 pr-8 text-base font-medium outline-none max-lg:w-full lg:text-sm";

function LanguageSwitch() {
  const { language, setLanguage } = useStore();

  return (
    <div className={pickerFrame}>
      <GlobeIcon className="pointer-events-none absolute left-3 size-4" />
      <select
        value={language}
        onChange={(event) => setLanguage(event.target.value as typeof language)}
        aria-label={copy[language].nav.language}
        className={pickerControl}
      >
        {languages.map((item) => (
          <option key={item.id} value={item.id} lang={item.id.toLowerCase()}>
            {item.label}
          </option>
        ))}
      </select>
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-4" />
    </div>
  );
}

function CitySwitch() {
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
    <div className={pickerFrame}>
      <PinIcon className="pointer-events-none absolute left-3 size-4 text-blossomdeep" />
      <select
        value={served?.name ?? city}
        onChange={(event) => setCity(event.target.value)}
        aria-label={copy[language].nav.deliveryCity}
        className={`${pickerControl} truncate lg:max-w-48`}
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
      <ChevronIcon className="pointer-events-none absolute right-2.5 size-4 text-stone" />
    </div>
  );
}

/**
 * True when focus went to an element outside the menu. Pressing something that
 * takes no focus (blank space, or a button in Safari) reports no new target:
 * closing then would remove the menu before the click lands.
 */
function focusMovedOutside(event: FocusEvent<HTMLElement>): boolean {
  return event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget);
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
        if (focusMovedOutside(event)) setOpen(false);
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
        className={`flex h-11 items-center gap-2 rounded-sm px-2 pr-3 text-sm font-bold transition ${
          open ? "bg-blushdeep text-ink" : "bg-blush text-ink hover:bg-blushdeep"
        }`}
      >
        <span className="grid size-7 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white shadow-glow">
          {initial || <UserIcon className="size-4" />}
        </span>
        <span className="max-w-14 truncate xl:max-w-24">{displayName}</span>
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
  const menuButton = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Node) || !header.current?.contains(event.target))
        setMenuOpen(false);
    }
    function closeMenu() {
      setMenuOpen(false);
    }
    const desktop = window.matchMedia?.("(min-width: 1024px)");
    desktop?.addEventListener("change", closeMenu);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      desktop?.removeEventListener("change", closeMenu);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [menuOpen]);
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
      ref={header}
      onKeyDown={(event) => {
        if (menuOpen && event.key === "Escape") {
          setMenuOpen(false);
          menuButton.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (focusMovedOutside(event)) setMenuOpen(false);
      }}
      className={`sticky top-0 border-b border-line bg-paper text-pine ${cartOpen ? "z-[70]" : "z-40"}`}
    >
      <div className="studio-width grid h-16 grid-cols-[1fr_auto_1fr] items-center lg:h-[78px]">
        <button
          ref={menuButton}
          type="button"
          aria-label={menuOpen ? t.closeMenu : t.openMenu}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? "mobile-navigation" : undefined}
          onClick={() => setMenuOpen(!menuOpen)}
          className="-ml-2 grid size-11 place-items-center rounded-sm hover:bg-mint lg:hidden"
        >
          {menuOpen ? <CloseIcon className="size-6" /> : <MenuIcon className="size-6" />}
        </button>
        <nav className="-ml-3 hidden items-center gap-4 text-sm font-medium lg:flex xl:gap-7">
          <CitySwitch />
          {!isStaff && (
            <Link
              href="/#catalog"
              className="border-l border-line pl-6 hover:underline underline-offset-4"
            >
              {t.shop}
            </Link>
          )}
        </nav>
        <Link
          href="/"
          onClick={() => setMenuOpen(false)}
          className="flex items-center gap-2 whitespace-nowrap font-display text-[clamp(1.35rem,6.2vw,2rem)] leading-none tracking-[-0.035em] text-pinedeep lg:text-[2.25rem]"
        >
          <BotanicalIcon id="brand" className="hidden size-9 sm:block" />
          <span>
            Bloom <i>&amp;</i> Petal
          </span>
        </Link>
        <div className="-mr-2 flex items-center justify-self-end gap-0 sm:gap-2 lg:gap-3">
          <SupportChat menuOpen={menuOpen} onOpen={() => setMenuOpen(false)} />
          <div className="hidden items-center gap-2 lg:flex">
            <LanguageSwitch />
            <span aria-hidden="true" className="h-5 border-l border-line" />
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
                className="flex min-h-11 items-center gap-2 rounded-sm px-2 text-sm font-medium hover:bg-mint"
              >
                <UserIcon className="size-5" />
                {t.login}
              </Link>
            ) : null}
          </div>
          {!isStaff && (
            <div className="relative">
              <button
                type="button"
                aria-label={fill(t.cart, { count: badgeCount })}
                aria-expanded={cartOpen}
                aria-haspopup="dialog"
                aria-controls={cartOpen ? "cart-dialog" : undefined}
                onClick={() => {
                  setMenuOpen(false);
                  setCartOpen(!cartOpen);
                }}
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
        </div>
      </div>

      {menuOpen && (
        <div
          id="mobile-navigation"
          className="absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] overflow-y-auto border-y border-line bg-paper px-5 py-4 shadow-lift lg:hidden"
        >
          <nav className="mx-auto flex max-w-[1480px] flex-col gap-3 text-base font-medium">
            {!isStaff && (
              <Link
                href="/#catalog"
                onClick={() => setMenuOpen(false)}
                className="min-h-11 rounded-sm px-3 py-2.5 transition hover:bg-mint"
              >
                {t.shop}
              </Link>
            )}
            <Link
              href={isSignedIn ? "/profile" : "/profile?mode=login"}
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 min-h-11 rounded-sm px-3 py-2.5 transition hover:bg-mint"
            >
              {isSignedIn && (
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-blossomdeep text-xs font-extrabold text-white">
                  {displayName.trim().charAt(0).toUpperCase()}
                </span>
              )}
              <span className="truncate">{isSignedIn ? displayName : t.login}</span>
            </Link>
            {isSignedIn && isStaff && (
              <Link
                href="/admin"
                onClick={() => setMenuOpen(false)}
                className="flex items-center justify-between min-h-11 rounded-sm px-3 py-2.5 transition hover:bg-mint"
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
                className="rounded-sm border border-line px-3 py-3 text-left font-medium text-stone transition hover:border-blossomdeep hover:text-blossomdeep"
              >
                {t.signOut}
              </button>
            )}
            {isSignedIn && !isStaff && (
              <Link
                href="/profile#favorites"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 min-h-11 rounded-sm px-3 py-2.5 transition hover:bg-mint"
              >
                <UserIcon className="size-5" />
                {t.favorites}
              </Link>
            )}
            <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
              <div className="grid min-w-0 gap-1.5">
                <span aria-hidden="true" className="text-sm text-stone">
                  {t.deliveryCity}
                </span>
                <CitySwitch />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <span aria-hidden="true" className="text-sm text-stone">
                  {t.language}
                </span>
                <LanguageSwitch />
              </div>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
