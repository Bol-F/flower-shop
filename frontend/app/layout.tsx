import type { Metadata } from "next";
import { StoreProvider } from "@/lib/store";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import SkipLink from "@/components/SkipLink";
import SupportChat from "@/components/SupportChat";
import { PREFERENCES_BOOT_SCRIPT, PREFERENCES_PENDING_STYLE } from "@/lib/preferences";
import { allowIndexing, privateRobots, siteOrigin } from "@/lib/seo";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: siteOrigin ? new URL(siteOrigin) : undefined,
  title: "Bloom & Petal — Flower Delivery in Tashkent",
  description: "Discover bouquets from local flower studios and arrange delivery in Tashkent.",
  robots: allowIndexing ? { index: true, follow: true } : privateRobots,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The boot script sets lang (and may mark preferences pending) before React
    // hydrates; suppressHydrationWarning lets the DOM keep what it set.
    <html
      lang="en"
      data-scroll-behavior="smooth"
      className="h-full antialiased"
      suppressHydrationWarning
    >
      <head>
        {/* Saved language and currency before the first paint; see lib/preferences.ts. */}
        <style dangerouslySetInnerHTML={{ __html: PREFERENCES_PENDING_STYLE }} />
        <script dangerouslySetInnerHTML={{ __html: PREFERENCES_BOOT_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col">
        <StoreProvider>
          <SkipLink />
          <Header />
          <div id="main-content" tabIndex={-1} className="min-w-0 flex-1">
            {children}
          </div>
          <Footer />
          <SupportChat />
        </StoreProvider>
      </body>
    </html>
  );
}
