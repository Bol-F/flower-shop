import type { ReactNode } from "react";
import { getProduct } from "./get-product";

export default async function ProductLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  // Set the missing product's HTTP status before the loading boundary streams.
  await getProduct((await params).id);
  return children;
}
