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
    const base = { platform: "arch", paired: true, connection: "online", last_seen: 100, revision: 3, missing: [], operation: null,
      removal_supported: true, reported_mode: "auto", agent_version: "0.21.2" };
    const devices = ["lab", "desk", "win"].map(name => ({ ...base, name, platform: name === "win" ? "windows" : "arch" }));
    const fleet = { admin: true, user: "user", server_version: "0.22.0", revision: 3, history: [], operations: [], devices,
      profiles: { groups: { gaming: ["lutris"] }, devices: Object.fromEntries(devices.map(d => [d.name, { groups: [], mode: "auto" }])) } };
    const item = (name, source = "pacman", dependency = false) => ({ name, source, version: "1", dependency });
    const inventories = {
      lab: [item("steam"), item("vlc"), item("paru", "foreign"), item("lib", "pacman", true), item("tool")],
      desk: [item("steam"), item("vlc")],
      win: [item("Some Program", "registry"), item("Microsoft.VCRedist.2015+.x64", "winget")],
    };
    const outside = { lab: ["steam", "vlc", "paru", "tool"], desk: ["steam", "vlc"], win: [] };
    let published, removed, conflict = false, broken = true;
    await page.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url()).pathname;
      const device = url.split("/")[4];
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url === "/v1/admin/profiles" && conflict) return route.fulfill({ status: 409 });
      if (url === "/v1/admin/profiles") { published = request.postDataJSON(); return route.fulfill({ json: { revision: 4 } }); }
      if (url.endsWith("/inventory")) {
        if (device === "win" && broken) return route.fulfill({ status: 503 });
        return route.fulfill({ json: { last_seen: 100, inventory: inventories[device], unmanaged: outside[device] } });
      }
      if (url === "/v1/admin/devices/lab/removals") {
        removed = request.postDataJSON();
        devices[0].operation = { id: 7, action: "remove", result: "running", finished_at: null, removal: removed[0], removal_next: removed.slice(1) };
        return route.fulfill({ json: 7 });
      }
      if (url === "/" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }); };
    const button = name => page.getByRole("button", { name, exact: true });

    await page.goto("http://packmesh.test/#device/lab/packages");
    await button("Podziel na grupy (4)").click();
    await page.getByText("Bez propozycji: 2").waitFor();
    await page.getByLabel("vlc", { exact: true }).uncheck();
    await page.getByLabel(/Przypisz te grupy do: lab/).check();
    await shot("split");
    await button("Sprawdź zmiany").click();
    const summary = page.locator(".destination .change-summary");
    // The existing group also brings lutris.
    assert.match((await summary.innerText()).replace(/\s+/g, " "), /lab \+lutris \+steam zainstaluje się samo, jeśli brakuje/);
    await shot("split-review");
    // Another administrator publishes first. The old draft must not replace that revision.
    const mine = fleet.profiles;
    conflict = true;
    fleet.revision = 9;
    fleet.profiles = { ...mine, groups: { ...mine.groups, theirs: ["jq"] } };
    await button("Opublikuj").click();
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    await button("Sprawdź zmiany").waitFor();
    assert.equal(await button("Opublikuj").count(), 0, "a review from an older revision is discarded");
    conflict = false;
    fleet.revision = 3;
    fleet.profiles = mine;
    await page.reload();
    await button("Podziel na grupy (4)").click();
    await page.getByLabel("vlc", { exact: true }).uncheck();
    await page.getByLabel(/Przypisz te grupy do: lab/).check();
    await button("Sprawdź zmiany").click();
    await button("Opublikuj").click();
    await page.getByText("Opublikowano rewizję #4.").waitFor();
    assert.deepEqual(published, { revision: 3, profiles: { groups: { gaming: ["lutris", "steam"] },
      devices: { ...fleet.profiles.devices, lab: { groups: ["gaming"], mode: "auto" } } } });

    await page.goto("http://packmesh.test/#groups");
    await page.getByRole("heading", { name: "Wspólna grupa" }).waitFor();
    await button("Znajdź pakiety").click();
    await page.getByRole("alert").filter({ hasText: "Brak listy pakietów z: win" }).waitFor();
    broken = false;
    await button("Znajdź pakiety").click();
    await page.getByLabel("steam", { exact: true }).uncheck();
    await button("Sprawdź zmiany").click();
    await page.getByRole("alert").filter({ hasText: "Podaj nazwę grupy." }).waitFor();
    await page.getByLabel("Nazwa grupy").fill("wspolne");
    assert.equal(await page.getByLabel("steam", { exact: true }).isChecked(), false, "renaming keeps the selection");
    await shot("common");
    await button("Sprawdź zmiany").click();
    await page.getByText("Żadne urządzenie się nie zmieni.").waitFor();
    await page.getByLabel("Nazwa grupy").fill("wspolna");
    assert.equal(await button("Opublikuj").count(), 0, "a renamed group must be reviewed again");
    await button("Sprawdź zmiany").click();
    await button("Opublikuj").click();
    await page.getByText("Opublikowano rewizję #4.").waitFor();
    assert.deepEqual(published.profiles, { ...fleet.profiles, groups: { gaming: ["lutris"], wspolna: ["vlc"] } });
    await page.setViewportSize({ width: 320, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), "no horizontal scrolling on a phone");
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto("http://packmesh.test/#device/lab/packages");
    for (const name of ["steam", "vlc", "lib"]) await page.getByLabel(`Wybierz ${name}`, { exact: true }).check();
    await button("Odinstaluj wybrane (2 z 3)").click();
    const dialog = page.getByRole("alertdialog");
    assert.match(await dialog.innerText(), /Odinstalować z lab: steam, vlc\?/);
    await dialog.getByRole("button", { name: "Anuluj" }).click();
    assert.equal(removed, undefined);
    await button("Odinstaluj wybrane (2 z 3)").click();
    await dialog.getByRole("button", { name: "Odinstaluj" }).click();
    await page.getByText(/Odinstalowanie #7 · W toku: steam\s*Następne: vlc/).waitFor();
    await shot("removal");
    assert.deepEqual(removed, ["steam", "vlc"].map(name => ({ name, source: "pacman", version: "1" })));
    Object.assign(devices[0].operation, { result: "expired", finished_at: "2026-01-01" });
    await page.reload();
    await page.getByRole("alert").filter({ hasText: "Nie rozpoczęto: vlc" }).waitFor();

    // An earlier failure is visible during the queue, and after a later synchronization.
    const op = devices[0].operation;
    Object.assign(op, { id: 8, result: "running", finished_at: null, removal: removed[1], removal_next: null, removal_failed: ["steam"] });
    await page.reload();
    await page.getByRole("status").filter({ hasText: /W toku: vlc\s*Nie odinstalowano: steam/ }).waitFor();
    devices[0].uninstall = { ...op, result: "ok", finished_at: new Date().toISOString() };
    devices[0].operation = { id: 9, action: "scheduled", result: "ok", finished_at: new Date().toISOString() };
    await page.reload();
    await page.getByRole("alert").filter({ hasText: "Nie odinstalowano: steam" }).waitFor();

    fleet.admin = false;
    await page.reload();
    await page.getByText(/Wyniki: 5 z 5/).waitFor();
    assert.equal(await page.getByRole("button", { name: /Podziel na grupy|Odinstaluj wybrane/ }).count(), 0, "viewers only read");
    assert.deepEqual(errors, []);
    console.log("Group split, shared group, stale review, bulk uninstall, stopped queue and viewer access passed");
  } finally {
    await browser.close();
  }
})();
