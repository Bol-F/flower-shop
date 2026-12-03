import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { fetchProducts } from "@/lib/api";
import { allowIndexing, productPath, siteOrigin } from "@/lib/seo";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  if (!allowIndexing || !siteOrigin) return [];
  const home = { url: siteOrigin };
  try {
    const products = await fetchProducts();
    return [home, ...products.map((product) => ({ url: siteOrigin + productPath(product.slug) }))];
  } catch {
    return [home];
  }
}
