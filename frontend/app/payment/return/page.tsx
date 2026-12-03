import type { Metadata } from "next";
import { privateRobots } from "@/lib/seo";
import PaymentReturnClient from "./PaymentReturnClient";

export const metadata: Metadata = { title: "Order payment", robots: privateRobots };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default async function PaymentReturnPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const rawOrderId = first(query.order);
  const orderId = /^\d+$/u.test(rawOrderId) ? Number(rawOrderId) : 0;
  return (
    <main className="grid min-h-[calc(100vh-66px)] place-items-center bg-gradient-to-br from-herowash via-rosewash to-paper px-5 py-10">
      <PaymentReturnClient
        orderId={Number.isSafeInteger(orderId) && orderId > 0 ? orderId : 0}
        paymentId={first(query.payment)}
      />
    </main>
  );
}
