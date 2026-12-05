import type { ReactNode } from "react";
import { getProduct } from "./get-product";

export default async function ProductLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  // A missing product must call notFound() before anything streams, or the
  // response would keep a 200 status. A loading.tsx in this segment could never
  // show because it sits below this layout, so the wait is bounded instead
  // (PRODUCT_LOOKUP_TIMEOUT_MS) and product links show their own pending state.
  await getProduct((await params).id);
  return children;
}
