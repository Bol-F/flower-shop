"use client";

import Image from "next/image";
import { copy, fill } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import { ArrowRightIcon } from "./icons";

export default function Hero() {
  const { language, city } = useStore();
  const t = copy[language].hero;

  return (
    <section className="studio-hero relative isolate overflow-hidden">
      <div className="studio-width flex min-h-[clamp(26rem,33vw,35rem)] items-center max-md:justify-center">
        <div className="w-full pb-52 pt-8 text-center md:w-[49%] md:py-12 md:text-left">
          <h1 className="font-display text-[clamp(2.85rem,11.6vw,4.5rem)] leading-[0.95] tracking-[-0.045em] text-pinedeep md:text-[clamp(3.4rem,5.8vw,5.9rem)]">
            {t.title} <em className="block text-pine">{t.secondLine}</em>
          </h1>
          <p className="mx-auto mt-5 max-w-[38ch] text-pretty text-[0.95rem] leading-relaxed text-ink/80 md:mx-0 md:max-w-[31ch] md:text-base lg:max-w-[38ch] xl:text-lg">
            {fill(t.text, { city })}
          </p>
          <a
            href="#catalog"
            className="group mt-6 inline-flex min-h-12 items-center justify-center gap-6 rounded-sm bg-pine px-6 py-3 text-[0.94rem] font-medium text-white transition-colors hover:bg-pinedeep lg:mt-7"
          >
            {t.primary}
            <ArrowRightIcon className="size-5 transition-transform group-hover:translate-x-1" />
          </a>
        </div>
      </div>
      <div className="studio-photo absolute inset-y-0 right-0 -z-10 w-[63%] max-md:inset-x-0 max-md:top-auto max-md:h-[55%] max-md:w-full">
        <Image
          src="/studio/roses-in-afternoon-light.webp"
          alt=""
          fill
          preload
          sizes="(min-width: 768px) 63vw, 100vw"
          className="object-cover object-[center_38%]"
        />
      </div>
    </section>
  );
}
