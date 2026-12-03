import type { Metadata } from "next";
import { StoreProvider } from "@/lib/store";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import SupportChat from "@/components/SupportChat";
import { allowIndexing, privateRobots, siteOrigin } from "@/lib/seo";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: siteOrigin ? new URL(siteOrigin) : undefined,
  title: "Bloom & Petal — Flower Delivery in Tashkent",
  description: "Fresh bouquets, gifts and romantic flowers delivered beautifully across Tashkent.",
  robots: allowIndexing ? { index: true, follow: true } : privateRobots,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <StoreProvider>
          <a
            href="#main-content"
            className="sr-only z-[100] bg-card px-4 py-3 font-semibold text-pine focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
          >
            Skip to content
          </a>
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
