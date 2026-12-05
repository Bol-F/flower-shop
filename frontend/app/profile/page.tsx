import type { Metadata } from "next";
import ProfileSettings from "@/components/ProfileSettings";
import { privateRobots } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Your account - Bloom & Petal",
  description: "Your Bloom & Petal details, orders and favorites.",
  robots: privateRobots,
};

export default async function ProfilePage({
  searchParams,
}: {
  searchParams?: Promise<{ mode?: string }>;
}) {
  const params = await searchParams;
  return <ProfileSettings initialMode={params?.mode === "login" ? "login" : "register"} />;
}
