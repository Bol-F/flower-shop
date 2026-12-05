import type { Metadata } from "next";
import { privateRobots } from "@/lib/seo";
import OAuthCallbackClient from "./OAuthCallbackClient";

export const metadata: Metadata = { title: "Finishing sign-in", robots: privateRobots };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default async function OAuthCallbackPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  return (
    <main className="grid min-h-[calc(100vh-66px)] place-items-center bg-gradient-to-br from-herowash via-rosewash to-paper px-5 py-10">
      {/* The query `message` is ignored: copy comes only from known error codes. */}
      <OAuthCallbackClient error={first(query.error)} flow={first(query.flow)} />
    </main>
  );
}
