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
    const device = (name, more) => ({ name, platform: "arch", missing: [], paired: true, connection: "online", last_seen: 100, revision: 3,
      operation: null, unmanaged: 0, agent_version: "0.26.0", reported_mode: "auto", drafts: [], ...more });
    const old = { "kitty.conf": "font_size 11\nshell fish\n" };
    const files = { "kitty.conf": "font_size 12\nshell fish\n", "themes/dark.conf": "background #000\n" };
    const fleet = { admin: true, user: "user", server_version: "0.26.0", revision: 3, history: [], operations: [],
      devices: [device("BEAST", { configs: { kitty: "ok" }, drafts: ["kitty", "nvim"] }), device("hermes", { configs: { kitty: "conflict" } }),
        device("old", { agent_version: "0.25.1" }), device("win", { platform: "windows" })],
      profiles: { groups: { desk: [] }, devices: Object.fromEntries(["BEAST", "hermes", "old", "win"].map(d => [d, { groups: ["desk"], mode: "auto" }])),
        configs: { kitty: { files: old, groups: ["desk"] } } } };
    let published, rejected;
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/profiles") {
        published = request.postDataJSON();
        fleet.revision = 4;
        fleet.profiles = published.profiles;
        fleet.devices[0].drafts = ["nvim"];
        return route.fulfill({ json: { revision: 4 } });
      }
      if (url.pathname === "/v1/admin/devices/BEAST/configs") return route.fulfill({ json: { kitty: { files, at: Date.now() / 1000 - 120 } } });
      if (request.method() === "DELETE") {
        rejected = url.pathname;
        fleet.devices[0].drafts = [];
        return route.fulfill({ status: 204 });
      }
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/configs-${name}.png` }); };

    await page.goto("http://packmesh.test/#configs");
    const card = page.locator(".group-card");
    await card.waitFor();
    assert.deepEqual(await card.locator("dd").allInnerTexts(), ["Zgodna", "Zmieniona lokalnie", "Wymaga agenta 0.26.0", "Niedostępne w Windows"]);
    await shot("list");
    const proposal = page.locator(".config-proposals .row", { hasText: "kitty" });
    await proposal.getByRole("button", { name: "Sprawdź" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Propozycja z urządzenia BEAST").waitFor();
    assert.deepEqual((await dialog.locator(".diff").first().locator("span").allInnerTexts()).map(s => s.trim()),
      ["- font_size 11", "+ font_size 12", "shell fish", ""]);
    assert.match(await dialog.locator(".change-summary").innerText(), /hermes · konfiguracje: kitty/);
    await shot("review");
    await page.setViewportSize({ width: 360, height: 800 });
    assert.ok(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth), "the form fits a phone");
    await shot("review-phone");
    await page.setViewportSize({ width: 1280, height: 900 });
    await dialog.getByRole("button", { name: "Opublikuj" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(published.revision, 3);
    assert.deepEqual(published.profiles.configs.kitty, { files, groups: ["desk"], devices: [] });
    await page.getByText("Czeka na synchronizację").first().waitFor();

    await page.locator(".config-proposals").getByRole("button", { name: "Odrzuć" }).click();
    await page.locator("dialog.confirm").getByRole("button", { name: "Odrzuć" }).click();
    await page.locator(".config-proposals").waitFor({ state: "detached" });
    assert.equal(rejected, "/v1/admin/devices/BEAST/configs/nvim");

    await page.getByRole("button", { name: "Dodaj konfigurację" }).click();
    await dialog.getByLabel("Katalog w ~/.config").fill("nvim");
    await dialog.getByLabel(/Ścieżka nowego pliku/).fill("init.vim");
    await dialog.getByRole("button", { name: "Dodaj plik" }).click();
    await dialog.getByLabel("init.vim").fill("set number");
    await dialog.getByLabel("hermes").check();
    await dialog.getByRole("button", { name: "Opublikuj" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(published.profiles.configs.nvim, { files: { "init.vim": "set number" }, groups: [], devices: ["hermes"] });

    fleet.admin = false;
    fleet.devices[0].drafts = ["kitty"];
    await page.reload();
    await card.first().waitFor();
    assert.equal(await page.getByRole("button", { name: /Sprawdź|Edytuj|Dodaj/ }).count(), 0, "viewers only read");
    assert.deepEqual(errors, []);
    console.log("Config states, proposal diff, publishing, rejection, new config, phone layout and viewer access passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
