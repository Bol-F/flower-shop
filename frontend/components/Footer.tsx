"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { loadCatalogCategories } from "@/lib/catalog";
import { categoryName, copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import { openSupportChat, SUPPORT_TELEGRAM_URL } from "@/lib/support";
import type { Category } from "@/lib/types";
import { supportChatAvailable } from "./SupportChat";

/** Footer category shortcuts; the full list stays in the catalog rail. */
const MAX_FOOTER_CATEGORIES = 6;

const linkClass =
  "inline-flex min-h-11 items-center text-sm text-ink/80 underline-offset-4 transition-colors hover:text-pine hover:underline";

export default function Footer() {
  const pathname = usePathname();
  const { language, user, hydrated, setCategory } = useStore();
  const t = copy[language].footer;
  const [categories, setCategories] = useState<Category[]>([]);
  const isAdmin = pathname?.startsWith("/admin") ?? false;
  const chatAvailable = supportChatAvailable(pathname, user, hydrated);

  useEffect(() => {
    if (isAdmin) return;
    let active = true;
    // Only live categories become links; without them the column keeps "All bouquets".
    loadCatalogCategories()
      .then((items) => {
        if (active) setCategories(items.slice(0, MAX_FOOTER_CATEGORIES));
      })
      .catch(() => {
        if (active) setCategories([]);
      });
    return () => {
      active = false;
    };
  }, [isAdmin]);

  // Staff work in the admin dashboard — the storefront footer is just noise there.
  if (isAdmin) return null;

  return (
    <footer className="mt-10 border-t border-line bg-footerwash">
      <div className="mx-auto grid max-w-[1440px] gap-10 px-4 py-12 sm:grid-cols-2 sm:px-8 lg:grid-cols-[1.4fr_1fr_1fr_1fr] lg:px-12">
        <div>
          <Link href="/" className="font-display text-2xl text-pinedeep">
            Bloom &amp; Petal
          </Link>
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-stone">{t.tagline}</p>
        </div>

        <nav aria-label={t.shop}>
          <h2 className="text-sm font-semibold text-ink">{t.shop}</h2>
          <ul className="mt-2">
            <li>
              <Link href="/#catalog" onClick={() => setCategory(null)} className={linkClass}>
                {t.allBouquets}
              </Link>
            </li>
            {categories.map((category) => (
              <li key={category.id}>
                <Link
                  href="/#catalog"
                  onClick={() => setCategory(category.id)}
                  className={linkClass}
                >
                  {categoryName(language, category.id)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label={t.account}>
          <h2 className="text-sm font-semibold text-ink">{t.account}</h2>
          <ul className="mt-2">
            {user ? (
              <>
                <li>
                  <Link href="/profile" className={linkClass}>
                    {t.profile}
                  </Link>
                </li>
                {!user.is_staff && (
                  <li>
                    <Link href="/profile#favorites" className={linkClass}>
                      {t.favorites}
                    </Link>
                  </li>
                )}
              </>
            ) : (
              <>
                <li>
                  <Link href="/profile?mode=login" className={linkClass}>
                    {t.signIn}
                  </Link>
                </li>
                <li>
                  <Link href="/profile" className={linkClass}>
                    {t.register}
                  </Link>
                </li>
              </>
            )}
          </ul>
        </nav>

        <nav aria-label={t.help}>
          <h2 className="text-sm font-semibold text-ink">{t.help}</h2>
          <p className="mt-2 text-sm text-stone">{t.supportNote}</p>
          <ul className="mt-1">
            {chatAvailable && (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    // The widget decides; where it is not shown, Telegram is the channel.
                    if (!openSupportChat()) {
                      window.open(SUPPORT_TELEGRAM_URL, "_blank", "noopener,noreferrer");
                    }
                  }}
                  className={`${linkClass} cursor-pointer text-left`}
                >
                  {t.chat}
                </button>
              </li>
            )}
            <li>
              <a href={SUPPORT_TELEGRAM_URL} target="_blank" rel="noreferrer" className={linkClass}>
                {t.support}
                <span className="sr-only"> {t.newTab}</span>
              </a>
            </li>
            <li>
              <Link href="/assistant" className={linkClass}>
                {t.assistant}
              </Link>
            </li>
          </ul>
        </nav>
      </div>

      <div className="border-t border-line">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-5 text-xs text-stone sm:px-8 lg:px-12">
          <p>{t.copyright}</p>
          <p>
            {t.currencyPre}
            <Link
              href="/profile"
              className="font-semibold text-pine underline underline-offset-4 hover:text-pinedeep"
            >
              {t.currencyLink}
            </Link>
            {t.currencyPost}
          </p>
        </div>
      </div>
    </footer>
  );
}
