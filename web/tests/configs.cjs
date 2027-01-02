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
    let published, rejected, requested;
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
      if (url.pathname === "/v1/admin/devices/BEAST/configs") return route.fulfill({ json: { kitty: { files, skipped: ["local.conf: stays on this device"], at: Date.now() / 1000 - 120 } } });
      if (request.method() === "POST" && url.pathname.includes("/config-requests/")) {
        const [name, , app] = url.pathname.split("/").slice(-3);
        requested = [name, app, request.postDataJSON().action];
        fleet.devices.find(d => d.name === name).config_requests = { [app]: { action: requested[2] } };
        return route.fulfill({ status: 204 });
      }
      if (request.method() === "DELETE") {
        rejected = url.pathname;
        if (!rejected.includes("config-requests")) fleet.devices[0].drafts = [];
        for (const d of fleet.devices) d.config_requests = {};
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
    // Everything is done in the dashboard: fetch from a device and resolve a conflict.
    const fetch = page.locator(".config-fetch"), waiting = page.locator(".config-proposals");
    assert.deepEqual(await fetch.locator("option").allInnerTexts(), ["Wybierz urządzenie", "BEAST", "hermes"]);
    await fetch.getByLabel("Urządzenie").selectOption("BEAST");
    await fetch.getByLabel("Katalog w ~/.config").fill("foot");
    await fetch.getByRole("button", { name: "Pobierz" }).click();
    await waiting.getByText("Pobieranie, czeka na urządzenie…").waitFor();
    assert.deepEqual(requested, ["BEAST", "foot", "fetch"]);
    fleet.devices[0].config_requests.foot.error = "cannot read ~/.config/foot";
    await page.getByRole("button", { name: "Odśwież" }).click();
    await waiting.getByText("Nie udało się: cannot read ~/.config/foot").waitFor();
    // Closing the error keeps the fetched files of the same device.
    await waiting.getByRole("button", { name: "Zamknij" }).click();
    await waiting.getByText("Nie udało się").waitFor({ state: "detached" });
    assert.equal(rejected, "/v1/admin/devices/BEAST/config-requests/foot");
    await card.getByRole("button", { name: "Zastąp opublikowaną" }).click();
    await page.locator("dialog.confirm").getByRole("button", { name: "Zastąp opublikowaną" }).click();
    await waiting.getByText("Zastępowanie, czeka na urządzenie…").waitFor();
    assert.deepEqual(requested, ["hermes", "kitty", "replace"]);
    assert.ok(await card.getByRole("button", { name: "Pobierz wersję lokalną" }).isDisabled(), "one request at a time");
    await shot("list");
    fleet.devices[1].config_requests = {};
    await page.getByRole("button", { name: "Odśwież" }).click();
    await card.getByRole("button", { name: "Pobierz wersję lokalną" }).click();
    await waiting.getByText("Pobieranie, czeka na urządzenie…").waitFor();
    assert.deepEqual(requested, ["hermes", "kitty", "fetch"]);
    fleet.devices[1].config_requests = {};
    await page.setViewportSize({ width: 360, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360), "the page fits a phone");
    await shot("list-phone");
    await page.setViewportSize({ width: 1280, height: 900 });
    const proposal = page.locator(".config-proposals .row", { hasText: "kitty" });
    await proposal.getByRole("button", { name: "Sprawdź" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Pobrano z urządzenia BEAST").waitFor();
    assert.deepEqual((await dialog.locator(".diff").first().locator("span").allInnerTexts()).map(s => s.trim()),
      ["- font_size 11", "+ font_size 12", "shell fish", ""]);
    await dialog.getByText("Pominięte pliki: 1").waitFor();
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

    await page.getByRole("button", { name: "Dodaj ręcznie" }).click();
    await dialog.getByLabel("Katalog w ~/.config").fill("nvim");
    await dialog.getByLabel(/Ścieżka nowego pliku/).fill("init.vim");
    await dialog.getByRole("button", { name: "Dodaj plik" }).click();
    await dialog.getByLabel("init.vim").fill("set number");
    await dialog.getByLabel("hermes").check();
    await dialog.getByRole("button", { name: "Opublikuj" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(published.profiles.configs.nvim, { files: { "init.vim": "set number" }, groups: [], devices: ["hermes"] });

    // Automatic publishing is off until an administrator chooses an assigned device.
    await card.filter({ hasText: "nvim" }).getByRole("button", { name: "Edytuj" }).click();
    const source = dialog.getByLabel("Publikuj zmiany automatycznie z urządzenia");
    assert.equal(await source.inputValue(), "");
    assert.deepEqual(await source.locator("option").allInnerTexts(), ["Wyłączone", "hermes"]);
    await source.selectOption("hermes");
    await dialog.getByText(/Kto przejmie hermes/).waitFor();
    await source.scrollIntoViewIfNeeded();
    await shot("source");
    await dialog.getByLabel("hermes", { exact: true }).uncheck();
    assert.equal(await source.inputValue(), "", "only assigned devices");
    await dialog.getByLabel("hermes", { exact: true }).check();
    await source.selectOption("hermes");
    await dialog.getByRole("button", { name: "Opublikuj" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(published.profiles.configs.nvim.source, "hermes");
    assert.ok(!("source" in published.profiles.configs.kitty));
    await card.getByText("Publikuje zmiany: hermes").waitFor();

    fleet.admin = false;
    fleet.devices[0].drafts = ["kitty"];
    await page.reload();
    await card.first().waitFor();
    assert.equal(await page.getByRole("button", { name: /Sprawdź|Edytuj|Dodaj|Pobierz|Zastąp/ }).count(), 0, "viewers only read");
    assert.deepEqual(errors, []);
    console.log("Config states, proposal diff, publishing, rejection, new config, phone layout and viewer access passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
