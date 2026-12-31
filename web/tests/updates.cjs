// Run against the built dashboard; no live API requests.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const now = Math.floor(Date.now() / 1000);
    const device = (name, pending_updates, more = {}) => ({ name, platform: "arch", paired: true, connection: "online", last_seen: now - 60,
      revision: 1, missing: [], operation: null, agent_version: "0.24.0", maintenance: { device: name, public_key: "ab" },
      system: { os: "CachyOS", kernel: "7.3", kind: "desktop", packages: 900, pending_updates }, ...more });
    const windows = { platform: "windows", maintenance: null, system: { os: "Windows 11", kernel: "10", kind: "laptop", packages: 80, pending_updates: 2 } };
    const devices = [device("BEAST", 3), device("laptop-win", 2, windows), device("server", 0, { platform: "debian", system: { os: "Debian 13", kernel: "6.12", kind: "desktop", packages: 400, pending_updates: 0 } }),
      device("old-pc", undefined, { connection: "offline", maintenance: null }), device("manual", 5), device("new", undefined, { paired: false, last_seen: null, connection: "never", system: null })];
    const fleet = { admin: true, user: "demo", server_version: "0.24.0", revision: 1, history: [1], operations: [], rollout_key: "ab", devices,
      profiles: { groups: {}, devices: Object.fromEntries(devices.map(d => [d.name, { groups: [], mode: d.name === "manual" ? "manual" : "auto" }])) } };
    const item = (name, version, update, more) => ({ source: "pacman", name, version, update, dependency: false, ...more });
    const inventory = [item("firefox", "146.0-1", "147.0-1", { vulnerable: true }), item("git", "2.52.0-1", "2.53.0-1"), item("vim", "9.1-1"),
      item("linux-cachyos", "7.3.8-1", "7.3.9-1")];
    let jobs = [{ id: 4, device: "server", starts: now - 9000, ends: now - 5000, status: "failed", snapshot: null }];
    const sent = [];
    await page.route("**/*", route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (/^\/v1\/admin\/devices\/[^/]+\/inventory$/.test(pathname))
        return route.fulfill({ json: { inventory: pathname.includes("BEAST") ? inventory : [], last_seen: now } });
      if (pathname.startsWith("/v1/admin/rollouts")) {
        if (request.method() === "GET") return route.fulfill({ json: jobs });
        sent.push([request.method(), pathname, request.postDataJSON()]);
        if (request.method() === "DELETE") {
          jobs = jobs.map(job => pathname.endsWith(`/${job.id}/${job.device}`) ? { ...job, status: "canceled" } : job);
          return route.fulfill({ status: 204 });
        }
        const { devices, starts, ends } = request.postDataJSON();
        const created = devices.map((name, i) => ({ id: 5 + jobs.length + i, device: name, starts, ends, status: "pending", snapshot: null }));
        jobs = [...created.toReversed(), ...jobs];
        return route.fulfill({ json: created });
      }
      if (pathname === "/" || pathname === "/favicon.svg" || pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", pathname === "/" ? "index.html" : pathname) });
      return route.abort();
    });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
    const row = name => page.locator(".updates-row button").filter({ hasText: name });
    const panel = page.locator(".inspector-detail");
    const confirm = name => page.getByRole("alertdialog").getByRole("button", { name }).click();

    await page.goto("https://packmesh.test/#updates");
    await panel.waitFor();
    assert.deepEqual(await page.locator(".updates-row strong:first-child").allTextContents(),
      ["manual", "BEAST", "laptop-win", "old-pc", "server", "new"]);
    assert.match(await row("old-pc").innerText(), /Brak danych/);
    assert.match(await panel.innerText(), /Wymagany tryb Auto/);
    assert(await panel.getByRole("button", { name: "Aktualizuj wszystkie" }).isDisabled());
    await row("BEAST").click();
    assert.equal(new URL(page.url()).hash, "#updates/BEAST");
    await panel.getByText("linux-cachyos").waitFor();
    assert.deepEqual(await panel.locator(".updates-list li code:first-child").allTextContents().then(all => all.filter(x => !x.includes("→"))), ["firefox", "git", "linux-cachyos"]);
    await shot("updates-device");
    await panel.getByLabel("Tylko z lukami").check();
    assert.equal(await panel.locator(".updates-list li").count(), 1);

    // One device: only that device is sent, and the others stay available.
    await panel.getByRole("button", { name: "Aktualizuj wszystkie" }).click();
    await confirm("Aktualizuj teraz");
    await panel.getByText("Oczekuje").waitFor();
    assert.deepEqual(sent.at(-1).slice(0, 2).concat(sent.at(-1)[2].devices), ["POST", "/v1/admin/rollouts", "BEAST"]);
    assert(await panel.getByRole("button", { name: "Aktualizuj wszystkie" }).isDisabled());
    await shot("updates-pending");
    await row("laptop-win").click();
    assert(await panel.getByRole("button", { name: "Aktualizuj wszystkie" }).isEnabled());
    await row("BEAST").click();
    await panel.getByRole("button", { name: "Anuluj zlecenie" }).click();
    await confirm("Anuluj zlecenie");
    await panel.getByText("Anulowano").waitFor();
    assert.deepEqual(sent.at(-1).slice(0, 2), ["DELETE", "/v1/admin/rollouts/6/BEAST"]);

    await page.getByRole("button", { name: "Wiele urządzeń" }).click();
    for (const name of ["BEAST", "laptop-win"]) await page.locator(".rollout-target").filter({ hasText: name }).getByRole("checkbox").check();
    await shot("updates-many");
    await page.getByRole("button", { name: "Aktualizuj zaznaczone (2)" }).click();
    await confirm("Aktualizuj teraz");
    await page.getByRole("button", { name: "Aktualizuj zaznaczone (0)" }).waitFor();
    assert.deepEqual(sent.at(-1)[2].devices, ["BEAST", "laptop-win"]);
    await page.locator(".updates-page > .tabs").getByRole("button", { name: "Historia" }).click();
    assert.equal(await page.locator(".updates-job").count(), 4);
    assert.equal(await page.getByRole("button", { name: "Anuluj zlecenie" }).count(), 2);
    await shot("updates-history");

    for (const width of [1360, 860, 390, 320]) {
      await page.setViewportSize({ width, height: 860 });
      for (const hash of ["#updates/BEAST", "#updates/@many", "#updates/@history"]) {
        await page.goto(`https://packmesh.test/${hash}`);
        await page.locator(".updates-page").waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${hash} at ${width}`);
      }
    }
    await page.goto("https://packmesh.test/#updates/BEAST");
    await panel.waitFor();
    await page.setViewportSize({ width: 390, height: 860 });
    await shot("updates-mobile");
    fleet.admin = false;
    await page.reload();
    await panel.waitFor();
    assert.equal(await page.getByRole("button", { name: /Aktualizuj|Anuluj|Wiele/ }).count(), 0);
    assert.deepEqual(errors, []);
    console.log("Updates: device list, packages, one and several devices, cancellation, history and layouts passed");
  } finally {
    await browser.close();
  }
})();
