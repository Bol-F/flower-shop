"use client";

import dynamic from "next/dynamic";
import { useStore } from "@/lib/store";
import AuthCard, { type AuthMode } from "./account/AuthCard";
import CustomerProfile from "./account/CustomerProfile";
import ProfileSkeleton from "./account/ProfileSkeleton";

// Shoppers never download the staff console: it loads only when a staff account renders it.
const StaffWorkspace = dynamic(() => import("./staff/StaffWorkspace"), {
  ssr: false,
  loading: () => <ProfileSkeleton />,
});

export default function ProfileSettings({ initialMode = "register" }: { initialMode?: AuthMode }) {
  const { hydrated, user } = useStore();

  // The saved sign-in is only readable in the browser; until then show nothing account-specific.
  if (!hydrated) return <ProfileSkeleton />;
  if (!user) return <AuthCard key={initialMode} initialMode={initialMode} />;
  if (user.is_staff) return <StaffWorkspace />;
  return <CustomerProfile user={user} />;
}
