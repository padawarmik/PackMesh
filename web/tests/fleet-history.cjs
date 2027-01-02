// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 800 }, timezoneId: "Europe/Warsaw" });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const device = { name: "lab", platform: "arch", paired: true, connection: "online", last_seen: 100,
      revision: 3, missing: [], operation: null, unmanaged: 1, agent_version: "0.13.1",
      system: { os: "Arch Linux", kernel: "7.0", kind: "desktop", packages: 2, security: { source: "arch_audit", status: "disabled", patches: [] } }, next_window: [4102444800, 4102452000] };
    const fleet = { admin: true, user: "user", server_version: "0.14.0", devices: [device], revision: 3, history: [], operations: [],
      profiles: { groups: { prod: ["git"] }, devices: { lab: { groups: ["prod"], mode: "auto" } } } };
    const row = (id) => ({ id, at: "2026-01-02T03:04:05Z", source: "pacman", name: `pkg-${id}`, old: "1", new: "2" });
    const published = [];
    let failOlder = true;
    await page.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      const found = (device, name, version, extra) => ({ device, source: "pacman", name, version, update: null, vulnerable: false, dependency: false, ...extra });
      if (url.pathname === "/v1/admin/packages") return route.fulfill({ json: { more: false, packages: url.searchParams.get("q") !== "ssl" ? [] : [
        found("lab", "openssl", "3.5", { update: "3.6" }), found("win", "openssl", "3.4", { vulnerable: true }), found("lab", "wolfssl", "1")] } });
      if (url.pathname.endsWith("/inventory")) return route.fulfill({ json: { last_seen: 100, unmanaged: ["htop"],
        inventory: ["git", "htop"].map(name => ({ name, source: "pacman", version: "1", dependency: false })) } });
      if (url.searchParams.has("before") && failOlder) {
        failOlder = false;
        return route.fulfill({ status: 503 });
      }
      if (url.pathname.endsWith("/changes")) return route.fulfill({ json: url.searchParams.has("before")
        ? [{ ...row(1), old: null, name: "added" }, { ...row(0), new: null, name: "removed" }]
        : Array.from({ length: 100 }, (_, i) => row(200 - i)) });
      if (url.pathname === "/v1/admin/profiles") {
        published.push(request.postDataJSON().profiles);
        return route.fulfill({ json: { revision: 4 } });
      }
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const fits = async (name) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    page.on("dialog", () => { throw Error("unexpected browser dialog"); });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
    await page.goto("http://packmesh.test/#packages/ssl");
    await page.getByRole("heading", { name: /^openssl/ }).waitFor();
    assert.deepEqual(await page.locator(".found li").allInnerTexts().then(all => all.map(s => s.replace(/\s+/g, " "))),
      ["lab 3.5 dostępna: 3.6", "win 3.4 znana podatność", "lab 1"]);
    await fits("package search");
    await shot("packages");
    await page.getByLabel("Nazwa pakietu").fill("none");
    await page.getByText("Żadne urządzenie nie ma takiego pakietu.").waitFor();
    assert.equal(new URL(page.url()).hash, "#packages/none");
    await page.goto("http://packmesh.test/#overview");
    await page.locator(".inspector-detail").getByText("Poza profilem: 1").waitFor();
    await page.locator(".card").click();
    await page.getByRole("button", { name: "Pakiety", exact: true }).click();
    await page.getByLabel("Tylko poza profilem (1)").check();
    assert.deepEqual(await page.locator(".installed-row label code").allInnerTexts(), ["htop"]);
    await page.getByRole("button", { name: "Zmiany", exact: true }).click();
    await page.getByText("pkg-200", { exact: true }).waitFor();
    assert.equal(await page.locator(".change").count(), 100);
    await fits("history");
    await page.getByRole("button", { name: "Pokaż starsze" }).click();
    await page.getByRole("alert").waitFor();
    await page.getByRole("button", { name: "Pokaż starsze" }).click();
    await page.locator(".change", { hasText: "added" }).getByText("Zainstalowano").waitFor();
    await page.locator(".change", { hasText: "removed" }).getByText("Usunięto").waitFor();
    assert.equal(await page.getByRole("button", { name: "Pokaż starsze" }).count(), 0);
    await page.locator('nav [aria-label="Aktualizacje"]').click();
    await page.getByRole("button", { name: "Wiele urządzeń" }).click();
    await page.getByText(/Okno grup:/).waitFor();
    await page.locator("nav summary").click();
    await page.locator('nav [aria-label="Grupy"]').click();
    await page.getByRole("button", { name: "Edytuj" }).click();
    assert.equal(await page.locator("[name=timezone]").inputValue(), "Europe/Warsaw");
    const summary = page.getByRole("region", { name: "Po publikacji" });
    await summary.getByText("Żadne urządzenie się nie zmieni.").waitFor();
    await page.locator("[name=new_packages]").fill("htop");
    await summary.getByText("+htop").waitFor();
    assert.match(await summary.innerText(), /lab[^]*\+htop[^]*zainstaluje się samo[^]*Grupy: prod \(zmieniona lista pakietów\)/);
    await summary.scrollIntoViewIfNeeded();
    await shot("change-summary");
    await fits("change summary");
    await page.locator("[name=new_packages]").fill("");
    await summary.getByText("Żadne urządzenie się nie zmieni.").waitFor();
    await page.getByLabel("nd", { exact: true }).check();
    await page.getByLabel("Kontrola bezpieczeństwa na urządzeniach tej grupy").check();
    await fits("group form");
    await page.getByRole("button", { name: "Opublikuj", exact: true }).click();
    await page.getByText("Opublikowano rewizję #4.").waitFor();
    assert.deepEqual(published[0].maintenance, { prod: { timezone: "Europe/Warsaw", days: ["sun"], start: "02:00", end: "04:00" } });
    assert.deepEqual(published[0].security_checks, ["prod"]);
    await page.locator('nav [aria-label="Przegląd"]').click();
    await page.locator(".card").getByText("Kontrole wyłączone").click();
    await page.getByRole("button", { name: "Otwórz ustawienia" }).click();
    await page.getByText("Po publikacji: wyłączone.").waitFor();
    await page.getByLabel("Sprawdzanie aktualizacji i podatności").selectOption("on");
    await page.getByText("Po publikacji: włączone.").waitFor();
    await page.getByRole("button", { name: "Dodaj do profilu" }).click();
    await page.locator(".plan").getByText("arch-audit", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Dodaj do profilu" }).count(), 0);
    await fits("device checks");
    await page.getByRole("button", { name: "Opublikuj", exact: true }).click();
    await page.getByText("Opublikowano rewizję #4.").waitFor();
    assert.equal(published.length, 2);
    assert.equal(published[1].devices.lab.security_checks, true);
    assert.deepEqual(published[1].devices.lab.include, ["arch-audit", "pacman-contrib", "fakeroot"]);
    assert.deepEqual(errors, []);
    console.log("Drift filter, paged package history and group maintenance and security check forms passed");
  } finally {
    await browser.close();
  }
})();
