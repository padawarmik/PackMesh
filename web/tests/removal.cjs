// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const requests = [];
    const device = { name: "lab", platform: "arch", paired: true, removal_supported: true,
      reported_mode: "auto", connection: "online", last_seen: 100, revision: 3, missing: [], operation: null };
    const fleet = { admin: true, user: "user", devices: [device], revision: 3, history: [], operations: [],
      profiles: { groups: {}, devices: { lab: { groups: [], mode: "auto" } } } };
    const item = { name: "bat", source: "pacman", version: "1:2-3" };
    await page.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url()).pathname;
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url === "/v1/admin/devices/lab/inventory") return route.fulfill({ json: { last_seen: 100,
        inventory: [{ ...item, dependency: false }, { ...item, name: "lib", dependency: true }] } });
      if (url === "/v1/admin/devices/lab/remove") {
        requests.push(request.postDataJSON());
        return requests.length === 1 ? route.fulfill({ status: 409 }) : route.fulfill({ json: 42 });
      }
      if (url === "/" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("http://packmesh.test/#device/lab");
    await page.getByRole("button", { name: "Wróć do przeglądu" }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("button", { name: "Wróć do przeglądu" }).click();
    await page.locator(".card").click();
    assert.equal(new URL(page.url()).hash, "#device/lab");
    await page.locator("main h1").filter({ hasText: /^lab$/ }).waitFor();
    assert.equal(await page.locator("dialog[open], .card").count(), 0);
    await page.goBack();
    await page.locator(".card").waitFor();
    await page.goForward();
    await page.getByText("Zainstalowane pakiety", { exact: true }).click();
    await page.locator(".installed-row button").first().waitFor();
    assert.equal(await page.locator(".installed-row button").count(), 1);
    await page.getByRole("button", { name: "Odinstaluj bat" }).click();
    await page.getByText(/Nie udało się zlecić odinstalowania/).waitFor();
    await page.getByRole("button", { name: "Wróć do przeglądu" }).click();
    await page.locator("select.language").selectOption("en");
    await page.getByRole("button", { name: "Security", exact: true }).click();
    await page.waitForURL("**/#security");
    await page.getByText("No security report", { exact: true }).waitFor();
    await page.locator('a[href="#device/lab"]').click();
    await page.getByRole("button", { name: "Back to security" }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Back to security" }).click();
    await page.getByRole("heading", { name: "Security", exact: true }).waitFor();
    await page.goto("http://packmesh.test/#device/%6Cab");
    await page.getByText("Installed packages", { exact: true }).click();
    await page.getByRole("button", { name: "Uninstall bat" }).click();
    await page.getByText(/Uninstall queued.*bat.*#42/).waitFor();
    assert.deepEqual(requests, [item, item]);
    assert.equal(await page.locator(".installed-row button").count(), 0);
    device.operation = { id: 42, action: "remove", result: "apply_failed", finished_at: "2026-01-01" };
    await page.reload();
    await page.getByRole("heading", { name: "lab", exact: true }).waitFor();
    await page.getByText("Installed packages", { exact: true }).click();
    await page.getByRole("alert").filter({ hasText: /Uninstall #42.*Failed to apply changes/ }).waitFor();
    console.log("One-click removal: PL failure, EN queued, no duplicate action, agent failure after reload");
  } finally {
    await browser.close();
  }
})();
