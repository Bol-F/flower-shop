"use client";

import { useStore } from "@/lib/store";
import { HeartIcon, LeafIcon, TruckIcon, UserIcon } from "./icons";

const copy = {
  EN: {
    label: "Shopping with Bloom & Petal",
    perks: [
      ["Delivery your way", "Choose an available delivery zone and time at checkout"],
      ["Made for gifting", "Add a recipient and a personal note to your bouquet"],
      ["Clear availability", "See which bouquets are in stock before you order"],
      ["Help when you need it", "Track your orders and reach our support team"],
    ],
  },
  RU: {
    label: "Покупки в Bloom & Petal",
    perks: [
      ["Удобная доставка", "Выберите доступную зону и время при оформлении"],
      ["Для ваших подарков", "Укажите получателя и добавьте личное пожелание"],
      ["Понятное наличие", "Проверьте наличие букетов перед заказом"],
      ["Мы на связи", "Следите за заказами и обращайтесь в поддержку"],
    ],
  },
  UZ: {
    label: "Bloom & Petal'da xarid",
    perks: [
      ["Qulay yetkazish", "Buyurtmada mavjud hudud va vaqtni tanlang"],
      ["Sovg‘a uchun", "Qabul qiluvchi va shaxsiy tilakni qo‘shing"],
      ["Aniq mavjudlik", "Buyurtmadan oldin guldastalar mavjudligini tekshiring"],
      ["Yordam doim yoningizda", "Buyurtmalarni kuzating va yordam xizmatiga yozing"],
    ],
  },
} as const;

const icons = [TruckIcon, HeartIcon, LeafIcon, UserIcon];

export default function PerksStrip() {
  const { language } = useStore();
  const t = copy[language];
  return (
    <section aria-label={t.label} className="mx-auto max-w-[1440px] px-4 py-10 sm:px-8 lg:px-12">
      {/* gap-px over a line-colored ground draws hairlines between cells at every column count */}
      <ul className="grid gap-px border-y border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        {t.perks.map(([title, text], index) => {
          const Icon = icons[index];
          return (
            <li key={title} className="flex items-start gap-3 bg-paper py-5 sm:px-5">
              <Icon className="mt-0.5 size-5 shrink-0 text-pine" />
              <div>
                <p className="text-sm font-semibold text-ink">{title}</p>
                <p className="mt-0.5 text-sm leading-snug text-stone">{text}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
