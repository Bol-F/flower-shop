import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ApiError } from "@/lib/api";
import { fallbackProduct, loadCatalogProduct } from "@/lib/catalog";
import { allowIndexing, privateRobots, productPath, siteOrigin } from "@/lib/seo";
import ProductPageClient from "@/components/ProductPageClient";

interface Props {
  params: Promise<{ id: string }>;
}

const getProduct = cache(async (id: string) => {
  // Inventory and prices must be read at request time, never frozen at build.
  await connection();
  try {
    return await loadCatalogProduct(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return fallbackProduct(id) ?? null;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const product = await getProduct(id);
  if (!product || product.source !== "api") {
    return { title: product?.name ?? "Bouquet unavailable", robots: privateRobots };
  }
  const path = productPath(id);
  return {
    title: `${product.name} - Bloom & Petal`,
    description: product.description,
    alternates: siteOrigin ? { canonical: path } : undefined,
    openGraph: siteOrigin
      ? {
          title: product.name,
          description: product.description,
          url: path,
          images: product.image ? [product.image] : undefined,
        }
      : undefined,
  };
}

export default async function ProductPage({ params }: Props) {
  const { id } = await params;
  const product = await getProduct(id);
  const structuredData = allowIndexing &&
    product?.source === "api" &&
    product.price > 0 && {
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      description: product.description,
      image: product.image || undefined,
      offers: {
        "@type": "Offer",
        url: siteOrigin + productPath(id),
        price: product.price.toFixed(2),
        priceCurrency: "USD",
        availability: product.isInStock
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
      },
    };
  return (
    <>
      {structuredData && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(structuredData).replace(/</g, "\\u003c"),
          }}
        />
      )}
      <ProductPageClient key={id} id={id} initialProduct={product} />
    </>
  );
}
