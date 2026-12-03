import type { Metadata } from "next";
import AdminSupportInbox from "@/components/AdminSupportInbox";
import { privateRobots } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Admin support chat — Bloom & Petal",
  description: "Telegram-style support inbox for customer messages.",
  robots: privateRobots,
};

export default function AdminPage() {
  return <AdminSupportInbox />;
}
