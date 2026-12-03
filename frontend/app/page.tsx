import Hero from "@/components/Hero";
import CategoryRail from "@/components/CategoryRail";
import Catalog from "@/components/Catalog";
import PerksStrip from "@/components/PerksStrip";
import { siteOrigin } from "@/lib/seo";

export const metadata: Metadata = {
  alternates: siteOrigin ? { canonical: "/" } : undefined,
  openGraph: siteOrigin
    ? {
        title: "Bloom & Petal — Flower Delivery in Tashkent",
        description:
          "Discover bouquets from local flower studios and arrange delivery in Tashkent.",
        type: "website",
        url: "/",
        images: ["/studio/roses-in-afternoon-light.webp"],
      }
    : undefined,
};

export default function Home() {
  return (
    <main>
      <Hero />
      <CategoryRail />
      <Catalog />
      <PerksStrip />
    </main>
  );
}
import type { Metadata } from "next";
