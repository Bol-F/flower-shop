import type { Metadata } from "next";
import { privateRobots } from "@/lib/seo";
import VerifyEmailClient from "./VerifyEmailClient";

export const metadata: Metadata = {
  title: "Confirm your email - Bloom & Petal",
  robots: privateRobots,
};

export default function VerifyEmailPage() {
  return (
    <main className="min-h-[calc(100vh-66px)] bg-paper px-4 py-10 sm:py-14">
      {/* The token travels in the URL fragment, which the server never receives. */}
      <VerifyEmailClient />
    </main>
  );
}
