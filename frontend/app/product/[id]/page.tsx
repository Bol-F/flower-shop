import type { Metadata } from "next";
import { allowIndexing, productPath, siteOrigin } from "@/lib/seo";
import ProductPageClient from "@/components/ProductPageClient";
import { getProduct } from "./get-product";

interface Props {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const result = await getProduct(id);
  // During an outage keep the site defaults: a noindex here could drop a live
  // product from search results because of a short backend failure.
  if (result.status !== "found") return {};
  const { product } = result;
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
  const result = await getProduct(id);
  const product = result.status === "found" ? result.product : null;
  const structuredData = allowIndexing &&
    product &&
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
      <ProductPageClient
        key={id}
        id={id}
        initialProduct={product}
        fetchedAt={result.status === "found" ? result.fetchedAt : null}
      />
    </>
  );
}
