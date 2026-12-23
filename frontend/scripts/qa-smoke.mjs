import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";

function localOrigin(value) {
  const url = new URL(value);
  assert.ok(
    ["localhost", "127.0.0.1"].includes(url.hostname),
    "Browser QA requires a loopback origin",
  );
  return url.origin;
}

const base = localOrigin(process.env.FLOWER_QA_WEB_URL ?? "http://localhost:3041");
const api = localOrigin(process.env.FLOWER_QA_API_URL ?? "http://localhost:8041");
const password = process.env.FLOWER_QA_PASSWORD;
assert.ok(password, "Set FLOWER_QA_PASSWORD for the disposable fixture accounts");
const artifacts = await mkdtemp(path.join(os.tmpdir(), "flower-shop-browser-qa-"));

const methodsResponse = await fetch(api + "/api/orders/payment-methods/");
assert.ok(methodsResponse.ok);
const { methods } = await methodsResponse.json();
assert.ok(
  methods.some((option) => option.provider === "test" && option.enabled && option.test_mode),
);
assert.ok(methods.every((option) => ["cash", "test"].includes(option.provider)));

(async () => {
  const browser = await chromium.launch({
    ...(process.env.FLOWER_QA_BROWSER_PATH
      ? { executablePath: process.env.FLOWER_QA_BROWSER_PATH }
      : { channel: process.env.FLOWER_QA_BROWSER ?? "chrome" }),
    headless: true,
  });
  const blockedOrigins = new Set();
  async function isolatedContext() {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 980 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === base || url.origin === api) return route.continue();
      blockedOrigins.add(url.origin);
      return route.abort();
    });
    return context;
  }
  const context = await isolatedContext();
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = new Set(),
    failures = new Set(),
    http = new Set(),
    trace = [];
  page.on("pageerror", (e) => errors.add(e.message));
  page.on("console", (e) => {
    if (e.type() === "error" && !e.text().includes("400 (Bad Request)")) errors.add(e.text());
  });
  page.on("requestfailed", (r) => {
    if (r.failure()?.errorText !== "net::ERR_ABORTED")
      failures.add(r.failure()?.errorText + " " + new URL(r.url()).pathname);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("promo-codes"))
      http.add(r.status() + " " + new URL(r.url()).pathname);
  });
  const axeCheck = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze()
    ).violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      items: v.nodes.map((n) => n.target.join(" ")),
    }));
  try {
    const catalogResponse = page.waitForResponse(
      (response) => response.url().startsWith(api + "/api/products/?") && response.ok(),
    );
    await Promise.all([catalogResponse, page.goto(base + "/", { waitUntil: "domcontentloaded" })]);
    const catalog = page.locator("#catalog");
    await catalog.locator("article").first().waitFor();
    assert.equal(await page.getByText("Demo catalog", { exact: true }).count(), 0);
    assert.match(await page.title(), /Bloom & Petal/);
    await page.evaluate(async () => {
      const visibleImages = [...document.images].filter((image) => {
        const rect = image.getBoundingClientRect();
        return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
      });
      await Promise.all(visibleImages.map((image) => image.decode()));
    });
    await page.screenshot({ path: path.join(artifacts, "desktop.png") });
    const axeHome = await axeCheck();
    const widths = [];
    for (const width of [320, 360, 375, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      // Chrome can paint a frame at the new width before the media queries apply.
      // Give the layout time to settle; a real overflow stays and fails below.
      await page
        .waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth, null, {
          timeout: 2_000,
        })
        .catch(() => {});
      const documentWidth = await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await document.fonts.ready;
        return document.documentElement.scrollWidth;
      });
      widths.push([width, documentWidth]);
      if (width === 390) await page.screenshot({ path: path.join(artifacts, "mobile.png") });
      if (width === 768) await page.screenshot({ path: path.join(artifacts, "tablet.png") });
    }
    assert.deepEqual(axeHome, []);
    console.log(JSON.stringify({ axeHome, widths }));
    assert.deepEqual(
      widths.filter(([viewport, actual]) => viewport !== actual),
      [],
    );
    await page.setViewportSize({ width: 320, height: 700 });
    const help = page.getByRole("button", { name: "Help: open support chat" });
    await help.focus();
    await page.keyboard.press("Enter");
    const chat = page.getByRole("region", { name: /Support service/ });
    await chat.waitFor();
    const bounds = await chat.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320);
    await page.keyboard.press("Escape");
    await chat.waitFor({ state: "hidden" });
    assert.ok(await help.evaluate((button) => button === document.activeElement));
    trace.push("mobile Help panel and keyboard focus restoration");
    const menu = page.getByRole("button", { name: "Open menu" });
    await menu.click();
    await page.getByRole("link", { name: "Sign in", exact: true }).first().waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    assert.ok(await menu.evaluate((button) => button === document.activeElement));
    trace.push("mobile navigation and Escape");
    await page.setViewportSize({ width: 1440, height: 980 });
    const cart = () => page.getByRole("button", { name: /^Cart \(/ });
    await cart().focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /^(Cart|Checkout)$/ });
    await dialog.waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      "Close cart",
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => Boolean(document.activeElement.closest("dialog"))),
      true,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.match(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      /^Cart \(/,
    );
    trace.push("keyboard modal open, focus, escape, restoration");
    const stock = catalog.getByRole("checkbox", { name: "In stock" });
    const cards = catalog.locator("article");
    const totalCards = await cards.count();
    await stock.focus();
    await page.keyboard.press("Space");
    assert.ok(await stock.isChecked());
    assert.ok((await cards.count()) > 0);
    assert.equal(await catalog.getByText("Out of stock", { exact: true }).count(), 0);
    await page.keyboard.press("Space");
    assert.equal(await cards.count(), totalCards);
    trace.push("keyboard stock filter and reset");
    await page.getByRole("searchbox", { name: "Search bouquets" }).fill("rose");
    assert.ok((await catalog.locator("article").count()) > 0);
    assert.ok(
      (await catalog.locator("article h3").allTextContents()).every((x) => /rose/i.test(x)),
    );
    await page.getByRole("searchbox", { name: "Search bouquets" }).fill("");
    const category = page
      .getByRole("navigation", { name: "Categories" })
      .getByRole("button", { name: "Roses", exact: true });
    await category.click();
    assert.equal(await category.getAttribute("aria-pressed"), "true");
    const detail = catalog.locator("article").first().getByRole("link").first();
    await detail.click();
    await page.waitForURL(/\/product\//);
    assert.ok(await page.locator("main h1").textContent());
    await page.waitForFunction(() => window.scrollY === 0);
    await page.screenshot({ path: path.join(artifacts, "product.png") });
    trace.push("live catalog, search, filter, product");
    await page.goto(base + "/profile?mode=login");
    await page.locator('input[type="email"]').fill("qa-buyer@example.test");
    await page.locator('input[type="password"]').fill(password);
    const signed = page.waitForResponse(
      (r) => r.url().endsWith("/api/auth/login/") && r.status() === 200,
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await signed;
    await page.waitForFunction(() => Boolean(localStorage.getItem("bloompetal:auth")));
    const buyer = await page.evaluate(
      () => JSON.parse(localStorage.getItem("bloompetal:auth")).access,
    );
    await context.request.delete(api + "/api/cart/", {
      headers: { Authorization: "Bearer " + buyer },
    });
    await page.goto(base + "/");
    await catalog.locator("article").first().waitFor();
    await catalog
      .getByRole("button", { name: /^Add .* to cart$/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Cart (1 items)" }).click();
    await dialog.getByRole("button", { name: /^Increase .* quantity$/ }).click();
    await page
      .getByRole("button", { name: "Cart (2 items)", includeHidden: true })
      .waitFor({ state: "attached" });
    await dialog.getByRole("button", { name: "Checkout", exact: true }).click();
    await page.getByRole("dialog", { name: "Checkout", exact: true }).waitFor();
    await dialog.getByRole("combobox", { name: "Delivery zone" }).waitFor();
    await dialog.getByText("2 items", { exact: true }).waitFor();
    await dialog.locator("#checkout-address").fill("Synthetic flower studio");
    await dialog.locator("#checkout-phone").fill("+998901234567");
    await dialog.getByRole("combobox", { name: "Delivery day" }).selectOption("tomorrow");
    const card = dialog.getByRole("button", { name: /pay by card/i });
    await card.click();
    const promo = dialog.getByPlaceholder("Promo code");
    await promo.fill("DOESNOTEXIST");
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await dialog
      .getByText(/Promo code was not found|Could not validate the promo code/)
      .first()
      .waitFor();
    await promo.fill("");
    await dialog
      .getByText(/Promo code was not found|Could not validate the promo code/)
      .first()
      .waitFor({ state: "hidden" });
    const axeCheckout = await axeCheck();
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({ path: path.join(artifacts, "checkout.png") });
    await page.setViewportSize({ width: 1440, height: 980 });
    const orderResponse = page.waitForResponse(
      (r) => r.url().endsWith("/api/orders/create/") && r.status() === 201,
    );
    await dialog.getByRole("button", { name: "Continue to card payment" }).click();
    const order = await (await orderResponse).json();
    await dialog.getByRole("button", { name: "Pay test order" }).click();
    await dialog.getByText("Test payment complete.").waitFor();
    await dialog.getByRole("link", { name: "Order history" }).click();
    await page.waitForURL(/\/profile/);
    await page
      .getByText("Order #" + order.id, { exact: false })
      .first()
      .waitFor();
    trace.push("sign in, cart quantity, delivery, invalid promo, test payment, order history");
    const account = page.getByRole("button", { name: /^Open account menu/ });
    await account.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    assert.ok(
      await page
        .getByRole("group", { name: "Account" })
        .evaluate((group) => group.contains(document.activeElement)),
    );
    await page.keyboard.press("Escape");
    assert.ok(await account.evaluate((button) => button === document.activeElement));
    for (const [language, heading, status] of [
      ["RU", "Заказ №" + order.id, "Оплачен"],
      ["UZ", "№" + order.id + " buyurtma", "To‘langan"],
      ["EN", "Order #" + order.id, "Paid"],
    ]) {
      const history = page.waitForResponse(
        (response) =>
          response.url().startsWith(api + "/api/orders/?") &&
          response.request().headers()["accept-language"] === language.toLowerCase(),
      );
      await page
        .locator("header select:visible")
        .filter({ has: page.locator('option[value="RU"]') })
        .selectOption(language);
      assert.ok((await history).ok());
      const article = page.getByRole("article", { name: heading, exact: true });
      await article.getByText(status, { exact: true }).first().waitFor();
      if (language === "UZ") {
        assert.doesNotMatch(await article.innerText(), /\bM\d{2}\b/);
        assert.match(await article.innerText(), /Berilgan vaqti: \d{1,2}-[a-z]{3}/);
      }
      await article.screenshot({ path: path.join(artifacts, "order-" + language + ".png") });
    }
    trace.push("localized order status in Russian, Uzbek and English");
    await page.goto(base + "/");
    await catalog.locator("article").first().waitFor();
    await catalog
      .getByRole("button", { name: /^Add .* to cart$/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Cart (1 items)" }).click();
    await dialog.getByRole("button", { name: /^Increase .* quantity$/ }).click();
    await page
      .getByRole("button", { name: "Cart (2 items)", includeHidden: true })
      .waitFor({ state: "attached" });
    await dialog.getByRole("button", { name: "Checkout", exact: true }).click();
    await dialog.locator("#checkout-address").fill("Synthetic flower studio");
    await dialog.locator("#checkout-phone").fill("+998901234567");
    await dialog.getByRole("combobox", { name: "Delivery day" }).selectOption("tomorrow");
    await dialog.getByRole("button", { name: /pay by card/i }).click();
    await dialog.getByPlaceholder("Promo code").fill("QA100");
    const promoResponse = page.waitForResponse(
      (r) => r.url().includes("promo-codes") && r.status() === 200,
    );
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await promoResponse;
    await dialog.getByText("Promo", { exact: true }).waitFor();
    const zeroResponse = page.waitForResponse(
      (r) => r.url().endsWith("/api/orders/create/") && r.status() === 201,
    );
    await dialog.getByRole("button", { name: "Place order", exact: true }).click();
    const zeroOrder = await (await zeroResponse).json();
    assert.equal(zeroOrder.payment_status, "not_required");
    assert.equal(zeroOrder.total_price, "0.00");
    assert.equal(zeroOrder.latest_payment, null);
    await dialog.getByText("No payment required", { exact: true }).waitFor();
    assert.equal(
      await dialog.getByRole("button", { name: /pay test order|retry secure checkout/i }).count(),
      0,
    );
    trace.push("100% promotion, waived payment, no external redirect");
    const tokenFor = async (email) => {
      const r = await context.request.post(api + "/api/auth/login/", { data: { email, password } });
      assert.ok(r.ok());
      return (await r.json()).access;
    };
    const other = await tokenFor("qa-other@example.test");
    const denied = await context.request.get(api + "/api/orders/" + order.id + "/", {
      headers: { Authorization: "Bearer " + other },
    });
    assert.ok([403, 404].includes(denied.status()));
    const staff = await tokenFor("qa-staff@example.test");
    const dash = await context.request.get(api + "/api/orders/dashboard/", {
      headers: { Authorization: "Bearer " + staff },
    });
    assert.equal(dash.status(), 200);
    assert.ok(Number((await dash.json()).total_revenue_today) >= Number(order.total_price));
    trace.push("order isolation and staff dashboard");
    await page.goto(base + "/admin");
    await page.getByRole("heading", { name: "Staff only" }).waitFor();
    const staffContext = await isolatedContext();
    try {
      const staffPage = await staffContext.newPage();
      await staffPage.goto(base + "/admin");
      await staffPage.getByLabel("Email").fill("qa-staff@example.test");
      await staffPage.getByLabel("Password", { exact: true }).fill(password);
      await staffPage.getByRole("button", { name: "Open admin chat" }).click();
      await staffPage.getByRole("heading", { name: "Support chats" }).waitFor();
      trace.push("staff support inbox and customer-facing access boundary");
    } finally {
      await staffContext.close();
    }
    assert.deepEqual(axeCheckout, []);
    assert.deepEqual([...errors, ...failures, ...http], []);
    assert.deepEqual([...blockedOrigins], []);
    console.log(JSON.stringify({ trace, axeCheckout, artifacts }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    console.log(
      JSON.stringify({
        trace,
        errors: [...errors],
        failures: [...failures],
        http: [...http],
        url: page.url(),
      }),
    );
    await page.screenshot({ path: path.join(artifacts, "failure.png") }).catch(() => {});
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
