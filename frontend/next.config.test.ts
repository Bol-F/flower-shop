import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const API = "https://api.bloom-petal.test";

/** The Content-Security-Policy of next.config.ts as built for this environment. */
async function policyFor(nodeEnv: "production" | "development") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("NEXT_PUBLIC_API_URL", API);
  const { default: config } = await import("./next.config");
  const routes = (await config.headers?.()) ?? [];
  const header = routes
    .flatMap((route) => route.headers)
    .find((item) => item.key === "Content-Security-Policy");
  expect(header).toBeDefined();
  const directives = new Map<string, string[]>();
  for (const part of header!.value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name, sources);
  }
  return directives;
}

/** Origins the delivery map loads, read from the component so they cannot drift. */
function deliveryMapOrigins() {
  const source = readFileSync(join(process.cwd(), "components", "DeliveryMapPicker.tsx"), "utf8");
  const template = source.match(/tileLayer\(\s*"([^"]+)"/)?.[1];
  expect(template).toBeDefined();
  // Leaflet fills {s} from its default subdomains, "abc".
  const tiles = ["a", "b", "c"].map((s) => new URL(template!.replace("{s}", s)).origin);
  const fetched = [...source.matchAll(/`(https:\/\/[^/`]+)\//g)].map((match) => match[1]);
  expect(fetched.length).toBeGreaterThan(0);
  return { tiles: [...new Set(tiles)], fetched: [...new Set(fetched)] };
}

const BROAD = ["https:", "http:", "*", "https://*", "http://*"];

describe("Content-Security-Policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("limits production images to the origins the storefront actually uses", async () => {
    const policy = await policyFor("production");
    const images = policy.get("img-src") ?? [];

    for (const source of BROAD) expect(images).not.toContain(source);
    expect(images).not.toContain("blob:");
    expect(images).toEqual(expect.arrayContaining(["'self'", "data:", API]));
    for (const origin of deliveryMapOrigins().tiles) expect(images).toContain(origin);
    // Every allowed host is one exact origin, never a scheme or wildcard.
    for (const source of images.filter((item) => item.includes("//"))) {
      expect(new URL(source).origin).toBe(source);
      expect(source).not.toContain("*");
    }
  });

  it("limits production requests to the API and the map's address search", async () => {
    const policy = await policyFor("production");
    const connect = policy.get("connect-src") ?? [];

    for (const source of [...BROAD, "ws:", "wss:"]) expect(connect).not.toContain(source);
    expect(connect).toEqual(expect.arrayContaining(["'self'", API]));
    for (const origin of deliveryMapOrigins().fetched) expect(connect).toContain(origin);
    expect(policy.has("upgrade-insecure-requests")).toBe(true);
  });

  it("keeps inline scripts working without a hash or nonce that would disable them", async () => {
    const policy = await policyFor("production");
    const scripts = policy.get("script-src") ?? [];

    // The pre-paint preferences script and Next's own inline scripts need this.
    expect(scripts).toContain("'unsafe-inline'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts.some((source) => /^'(nonce|sha256|sha384|sha512)-/.test(source))).toBe(false);
    for (const source of BROAD) expect(scripts).not.toContain(source);
  });

  it("keeps the development-only allowances out of production and in development", async () => {
    const development = await policyFor("development");
    expect(development.get("script-src")).toContain("'unsafe-eval'");
    expect(development.get("connect-src")).toEqual(expect.arrayContaining(["ws:", "wss:"]));
    expect(development.get("img-src")).toContain("blob:");
    for (const source of BROAD) expect(development.get("img-src")).not.toContain(source);
  });
});
