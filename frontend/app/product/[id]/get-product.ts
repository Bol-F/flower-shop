import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ApiError } from "@/lib/api";
import { fallbackProduct, loadCatalogProduct } from "@/lib/catalog";

export const getProduct = cache(async (id: string) => {
  await connection();
  try {
    return await loadCatalogProduct(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return fallbackProduct(id) ?? null;
  }
});
