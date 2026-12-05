import type { NextConfig } from "next";
import os from "node:os";

const configuredDevOrigins = (process.env.NEXT_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const localDevOrigins = Object.values(os.networkInterfaces()).flatMap((addresses = []) =>
  addresses
    .filter((address) => address.family === "IPv4" && !address.internal)
    .map((address) => address.address),
);

const apiOrigin = (() => {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000");
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:" && !local) {
      throw new Error("Production NEXT_PUBLIC_API_URL must use HTTPS.");
    }
    return url.origin;
  } catch {
    if (process.env.NEXT_PUBLIC_API_URL) {
      throw new Error("NEXT_PUBLIC_API_URL must be an HTTPS origin in production.");
    }
    return "http://localhost:8000";
  }
})();

const production = process.env.NODE_ENV === "production";

/**
 * Third-party origins the browser loads from, and nothing broader: a bare
 * `https:` would let injected markup send page data to any host, e.g. through
 * an image URL. Product images come from the API origin (Django media).
 */
// Leaflet's default subdomains ("abc") for the tile template in DeliveryMapPicker.
const mapTileOrigins = ["a", "b", "c"].map(
  (subdomain) => `https://${subdomain}.tile.openstreetmap.org`,
);
// Address search in DeliveryMapPicker.
const geocoderOrigin = "https://nominatim.openstreetmap.org";

// The pre-paint preferences script in app/layout.tsx is inline and relies on
// 'unsafe-inline'. Never add a hash or nonce for one script: CSP2+ browsers then
// ignore 'unsafe-inline' and block Next's own inline scripts on static pages.
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "object-src 'none'",
  `script-src 'self' 'unsafe-inline'${production ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  // data: is Leaflet's blank tile; blob: only for dev tooling.
  ["img-src 'self' data:", ...(production ? [] : ["blob:"]), apiOrigin, ...mapTileOrigins].join(
    " ",
  ),
  `connect-src 'self' ${apiOrigin} ${geocoderOrigin}${production ? "" : " ws: wss:"}`,
  ...(production ? ["upgrade-insecure-requests"] : []),
].join("; ");

const nextConfig: NextConfig = {
  allowedDevOrigins: [...new Set([...configuredDevOrigins, ...localDevOrigins])],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), payment=(), usb=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
