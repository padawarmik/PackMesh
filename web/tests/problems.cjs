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
    const device = { name: "lab", platform: "windows", missing: ["winget:Vendor.App"], paired: true, connection: "online", last_seen: 100,
      revision: 3, operation: null, unmanaged: 0, agent_version: "0.18.0", reported_mode: null, problems: 1,
      system: { os: "Windows", kernel: "NT", kind: "desktop", packages: 2 } };
    const fleet = { admin: true, user: "user", server_version: "0.18.0", revision: 3, history: [], operations: [], devices: [device],
      profiles: { groups: { base: ["git"] }, devices: { lab: { groups: ["base"], mode: "auto" } } } };
    const now = Date.now() / 1000;
    let rows = [
      { summary: "Installation of winget:Vendor.App failed: exit code 0x8A150010", details: "Found Vendor App\n<b>No applicable installer</b> " + "x".repeat(300),
        count: 4, first_at: now - 7200, last_at: now - 120, current: true },
      { summary: "report failed: 503", details: "", count: 1, first_at: now - 9000, last_at: now - 9000, current: false },
    ];
    let loads = 0;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/devices/lab/problems") { loads++; return route.fulfill({ json: rows }); }
      if (url.pathname.endsWith("/inventory")) return route.fulfill({ json: { last_seen: 100, unmanaged: [], inventory: [] } });
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });

    await page.goto("http://packmesh.test/#overview");
    await page.getByRole("link", { name: "Problemy agenta: 1" }).click();
    const list = page.locator(".problem");
    await list.first().waitFor();
    assert.equal(await list.count(), 2);
    assert.match(await list.first().innerText(), /0x8A150010.*Aktualny[^]*Ostatnio: 2 min temu · Wystąpienia: 4/);
    assert.match(await list.last().innerText(), /Nie powtórzył się/);
    assert.equal(await list.last().locator("details").count(), 0);
    await list.first().getByText("Szczegóły").click();
    // Output is text, never markup.
    await list.first().getByText("<b>No applicable installer</b>").waitFor();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.setViewportSize({ width: 320, height: 700 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), "no horizontal scrolling on a phone");

    // A new report reloads the list.
    device.last_seen = 200;
    device.problems = 0;
    rows = [];
    const before = loads;
    await page.getByRole("button", { name: "Odśwież" }).click();
    await page.getByText("Agent nie zgłosił problemów.").waitFor();
    assert.ok(loads > before);

    fleet.admin = false;
    device.problems = 1;
    await page.goto("http://packmesh.test/#device/lab/problems");
    await page.reload();
    await page.getByRole("heading", { name: /Stan agenta/ }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Problemy" }).count(), 0, "viewers have no problems tab");
    assert.deepEqual(errors, []);
    console.log("Agent problems on the overview and device page, live refresh, phone layout and viewer access passed");
  } finally {
    await browser.close();
  }
})();
