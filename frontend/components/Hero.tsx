"use client";

import Image from "next/image";
import { copy } from "@/lib/i18n";
import { useStore } from "@/lib/store";

export default function Hero() {
  const { language } = useStore();
  const t = copy[language].hero;

  return (
    <section className="mx-auto grid max-w-[1440px] md:grid-cols-[0.95fr_1.05fr]">
      <div className="flex min-w-0 items-center px-5 py-10 sm:px-8 md:px-10 lg:px-14 lg:py-16">
        <div className="w-full max-w-xl">
          <h1 className="text-balance font-display text-[clamp(2.35rem,4.4vw,3.75rem)] leading-[0.99] tracking-[-0.045em] text-pinedeep">
            {t.title}
          </h1>
          <p className="mt-5 max-w-[38ch] text-pretty text-base leading-relaxed text-stone sm:text-lg">
            {t.text}
          </p>
          <a
            href="#catalog"
            className="mt-7 inline-flex min-h-12 items-center justify-center bg-pine px-8 py-3 text-sm font-semibold text-white transition-colors hover:bg-pinedeep"
          >
            {t.primary}
          </a>
        </div>
      </div>
      <div className="relative aspect-[16/10] bg-herowash md:aspect-auto md:min-h-[27rem]">
        <Image
          src="/studio/roses-in-afternoon-light.webp"
          alt=""
          fill
          preload
          sizes="(min-width: 1440px) 756px, (min-width: 768px) 53vw, 100vw"
          className="object-cover object-center"
        />
      </div>
    </section>
  );
}
