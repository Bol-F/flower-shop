import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { lookupProduct } from "./product-lookup";

/**
 * One bounded lookup per request, shared by the layout, generateMetadata and
 * the page. A missing product becomes a real 404; an outage or timeout returns
 * { status: "unavailable" } so the page can show an honest retry state.
 */
export const getProduct = cache(async (id: string) => {
  await connection();
  const result = await lookupProduct(id);
  if (result.status === "missing") notFound();
  return result;
});
