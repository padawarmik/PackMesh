// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US", permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const device = { name: "BEAST", platform: "arch", paired: true, connection: "online", last_seen: 100, revision: 1,
      missing: [], operation: null, agent_version: "0.14.0", system: { os: "CachyOS", kernel: "7.3", kind: "desktop", packages: 3 } };
    const devices = [device, { ...device, name: "ready", maintenance: { device: "ready", public_key: "ab" } }, { ...device, name: "new", paired: false }];
    const fleet = { admin: true, user: "751cc80c-0000-4000-8000-000000000000", user_name: "Piotr", server_version: "0.14.0", rollout_key: "ab",
      devices, revision: 1, history: [1], operations: [],
      profiles: { groups: {}, devices: Object.fromEntries(devices.map(d => [d.name, { groups: [], mode: d.name === "BEAST" ? "read_only" : "auto" }])) } };
    let online = true;
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return online ? route.fulfill({ json: fleet }) : route.fulfill({ status: 503 });
      if (url.pathname === "/v1/admin/rollouts") return route.fulfill({ json: [] });
      if (url.pathname === "/v1/admin/operations") return route.fulfill({ json: ["751cc80c-0000-4000-8000-000000000000", "other"].map((actor, i) => ({
        id: 2 - i, actor, device: "BEAST", action: "sync", result: "ok", requested_at: "2026-12-23T10:00:00Z", started_at: null, finished_at: null })) });
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
    const active = () => page.locator("nav a.active").evaluateAll(all => all.map(a => [a.getAttribute("href"), a.getAttribute("aria-current")]));

    await page.goto("https://packmesh.test/#device/BEAST");
    await page.locator("main h1").filter({ hasText: "BEAST" }).waitFor();
    assert.deepEqual(await active(), [["#overview", "true"]]);
    assert.equal(await page.locator(".identity strong").innerText(), "Piotr");
    await page.getByText("Zaktualizowano: Przed chwilą").waitFor();
    await page.getByRole("link", { name: "Historia" }).click();
    await page.getByText("Piotr · #2").waitFor();
    await page.getByText("other · #1").waitFor();
    assert.deepEqual(await active(), [["#history", "page"]]);
    const popup = context.waitForEvent("page");
    await page.getByRole("link", { name: "Aktualizacje" }).click({ modifiers: ["ControlOrMeta"] });
    const tab = await popup;
    await tab.locator("main h1").filter({ hasText: "Aktualizacje" }).waitFor();
    await tab.close();
    assert.equal(new URL(page.url()).hash, "#history");

    await page.getByRole("link", { name: "Aktualizacje" }).click();
    const summary = page.locator("summary").filter({ hasText: "Niedostępne teraz (2)" });
    assert.match(await summary.innerText(), /Wymagany tryb Auto \(1\).*Urządzenie niesparowane \(1\)/);
    await page.getByText("Jak włączyć zarządzanie centralne?").click();
    await page.getByRole("button", { name: "Kopiuj dla BEAST" }).click();
    await page.getByText("Skopiowano").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "packmesh-agent trust-rollouts https://packmesh.test BEAST");
    await page.getByLabel("Od", { exact: true }).fill("2026-12-24T18:30");
    await page.getByText("24.12.2026, 18:30:00").waitFor();
    await page.getByLabel("Język").selectOption("en");
    await page.getByText("24/12/2026, 18:30:00").waitFor();
    await shot("updates");

    await page.getByRole("link", { name: "Overview" }).click();
    await page.locator(".card").first().waitFor();
    assert.equal(await page.locator(".card").first().getAttribute("href"), "#device/BEAST");
    await shot("overview");
    online = false;
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByRole("alert").waitFor();
    for (const width of [860, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overview ${width}`);
      const [refresh, logout] = await Promise.all(["Refresh", "Sign out"].map(name => page.getByRole("button", { name }).boundingBox()));
      assert(Math.abs(refresh.x - logout.x) > refresh.width + 10, `sign out next to refresh at ${width}`);
    }
    await shot("mobile");
    assert.deepEqual(errors, []);
    console.log("Links, active section, user name, freshness, blocked reasons, copy buttons and local dates passed");
  } finally {
    await browser.close();
  }
})();
