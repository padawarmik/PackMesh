// Run against the built dashboard; no live API requests.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.addInitScript(() => localStorage.setItem("packmesh.language", "en"));
    const device = { name: "BEAST", platform: "arch", paired: true, connection: "online", last_seen: 100,
      revision: 1, missing: ["vim"], operation: null, agent_version: "0.14.0", system: { os: "CachyOS", kind: "desktop" } };
    const fleet = { admin: true, user: "demo", server_version: "0.14.0", revision: 1, history: [1], operations: [],
      devices: [device, { ...device, name: "Nova", connection: "offline", missing: [] }],
      profiles: { groups: { base: ["git", "vim"], media: ["vlc"] }, devices: {
        BEAST: { groups: ["base"] }, Nova: { groups: ["media"] },
      } } };
    await page.route("**/*", route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (pathname === "/" || pathname === "/favicon.svg" || pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
      return route.abort();
    });
    await page.goto("https://packmesh.test/#overview");
    await page.locator(".card").first().waitFor();
    const panel = page.locator(".inspector-detail");
    assert.equal(await panel.count(), 1);
    assert.match(await panel.innerText(), /BEAST[\s\S]*1\/2[\s\S]*base/);
    assert.deepEqual(await panel.locator("code").allTextContents(), ["vim", "git"]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/inspector.png` });
    await page.locator(".inspector-list button").filter({ hasText: "Nova" }).click();
    assert.match(await panel.innerText(), /Nova[\s\S]*media[\s\S]*vlc[\s\S]*Unknown/);
    assert.equal(await panel.locator(".inspector-ring").count(), 0);
    await panel.locator("button.primary").click();
    await page.locator("dialog [name=groups][value=media]:checked").waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/inspector-form.png` });
    fleet.admin = false;
    await page.reload();
    await panel.waitFor();
    assert.equal(await panel.locator("button.primary").count(), 0);
    await page.locator(".controls input[type=search]").fill("media");
    assert.equal((await panel.locator("h2").innerText()).trim(), "Nova");
    for (const width of [1280, 900, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
    }
    await page.locator(".card").click();
    await page.waitForURL("**/#device/Nova");
  } finally {
    await browser.close();
  }
})();
