// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const fleet = { admin: true, user: "user", server_version: "0.19.0", notifications: true, devices: [], revision: 1, history: [1],
      operations: [], profiles: { groups: {}, devices: {} } };
    let status = 204;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/notifications/test" && route.request().method() === "POST") return route.fulfill({ status });
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const open = page.getByRole("button", { name: "Powiadomienia (ntfy)" });
    const test = page.getByRole("button", { name: "Wyślij test" });
    await page.goto("https://packmesh.test/");
    await open.click();
    await test.click();
    await page.getByText("Wysłano. Sprawdź telefon.").waitFor();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    status = 502;
    await test.click();
    await page.getByRole("alert").getByText("Serwer nie mógł wysłać").waitFor();
    for (const width of [860, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scrolling at ${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    fleet.notifications = false;
    await page.reload();
    await open.click();
    await page.getByText("PACKMESH_NTFY_URL").waitFor();
    assert.equal(await test.count(), 0);
    fleet.admin = false;
    await page.reload();
    await page.getByRole("button", { name: "Wyloguj" }).waitFor();
    assert.equal(await open.count(), 0, "viewers cannot send notifications");
    assert.deepEqual(errors, []);
    console.log("Notification test, failure, missing configuration and viewer access passed");
  } finally {
    await browser.close();
  }
})();
