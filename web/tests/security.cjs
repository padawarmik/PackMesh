// Exercise the built dashboard with isolated reports, without contacting any hosts.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    const devices = ["lab", "old", "unknown", "clean"].map((name, i) => ({
      name, platform: "arch", paired: true, connection: "online", last_seen: 100,
      missing: [], operation: null, system: { os: "Arch", kernel: "linux", vulnerable_packages: [1, 1, undefined, 0][i] },
    }));
    for (const [platform, status, patches] of [
      ["windows", "partial", [{name: "KB1234567", cves: ["CVE-2025-1234"], severity: "Critical"}]],
      ["debian", "partial", [{name: "libexample", fixed: "1.1-1"}]],
      ["ubuntu", "error", []],
    ]) devices.push({...devices[0], name: platform, platform, system: {security: {
      source: platform === "windows" ? "windows_update" : "apt", status, patches,
    }}});
    devices.push({...devices[0], name: "BEAST", revision: 1, reported_mode: "read_only",
      system: {os: "CachyOS", security: {source: "arch_audit", status: "disabled", patches: []}}});
    devices.push({...devices[0], name: "noble", platform: "ubuntu", system: {os: "Ubuntu 24.04", vulnerable_packages: 1,
      security: {source: "apt", status: "unsupported", patches: []}}});
    const fleet = { admin: false, user: "viewer", server_version: "0.14.0", devices, revision: 1, history: [], operations: [],
      profiles: { groups: {}, devices: Object.fromEntries(devices.map(d => [d.name, {groups: []}])) } };
    const calls = [];
    await page.route("**/*", route => {
      const url = new URL(route.request().url()).pathname;
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.endsWith("/inventory")) {
        const name = url.split("/").at(-2);
        calls.push(name);
        if (name === "noble") return route.fulfill({ json: { last_seen: 100, inventory: [{ name: "libssl3t64", source: "apt",
          version: "3.0.13", vulnerable: true, advisories: [{ cve: "CVE-2026-3333", severity: "Medium", fixed: "3.0.14" }] }] } });
        const advisories = name === "lab" ? [{ cve: "CVE-2023-0433", severity: "High", fixed: "9.0.1225-1" },
          { cve: "CVE-2022-0001", severity: "Low" }] : undefined;
        return route.fulfill({ json: { last_seen: 100, inventory: [{ name: "vim", source: "pacman", version: "9.0.1224-1", vulnerable: true, advisories }] } });
      }
      if (url === "/" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    await page.goto("http://packmesh.test/#security");
    // Both Arch devices report vim, so its rows start folded into one group.
    const vim = page.getByRole("button", {name: "vim"});
    await vim.click();
    await page.getByText("9.0.1225-1").waitFor();
    assert.deepEqual(calls.sort(), ["lab", "noble", "old"]);
    assert.equal(await page.getByRole("link", {name: "CVE-2026-3333"}).getAttribute("href"), "https://ubuntu.com/security/CVE-2026-3333");
    await page.locator("tbody").getByText("Ubuntu · 3.0.13").waitFor();
    await page.getByText("KB1234567").waitFor();
    await page.getByText("libexample").waitFor();
    // The server omits an unset fix. That is an answer from the tracker, not missing data.
    const cell = name => page.locator("tbody tr").filter({hasText: name}).locator("td").last().innerText();
    assert.match(await cell("CVE-2022-0001"), /Brak poprawki w trackerze/);
    assert.match(await cell("KB1234567"), /Dostępna w Windows Update/);
    assert.match(await cell("old"), /Brak danych/);
    await page.locator(".security-warning").getByText("ubuntu · Błąd skanowania").waitFor();
    assert.equal(await page.locator("tbody tr").count(), 7);
    assert.deepEqual(await page.locator("tbody [data-level]").evaluateAll(all => all.map(e => e.dataset.level)),
      ["Critical", "High", "High", "Low", "Unknown", "Medium", "Unknown"]);
    if (process.env.SHOTS) await page.screenshot({path: `${process.env.SHOTS}/security.png`, fullPage: true});
    await page.getByRole("searchbox").fill("kb123");
    assert.equal(await page.locator("tbody tr").count(), 1);
    await page.locator("tbody").getByRole("link", {name: "windows"}).click();
    await page.getByText(/System i pakiety/).click();
    await page.getByText("Poprawki bezpieczeństwa", {exact: true}).waitFor();
    await page.goBack();
    await vim.click();
    await page.getByText("9.0.1225-1").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByLabel("Poziom zagrożenia").selectOption("High");
    assert.equal(await page.locator("tbody tr").count(), 1);
    await page.getByLabel("Język").selectOption("en");
    await page.getByRole("searchbox").fill("old");
    await page.getByText("No matching details.").waitFor();
    await page.getByRole("searchbox").fill("cve-2023");
    await page.getByRole("link", { name: "lab", exact: true }).click();
    await page.locator("main h1").filter({hasText: /^lab$/}).waitFor();
    await page.reload();
    await page.locator("main h1").filter({hasText: /^lab$/}).waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await page.goBack();
    await vim.click();
    await page.getByText("9.0.1225-1").waitFor();
    await page.goto("http://packmesh.test/#overview");
    await page.getByRole("button", {name: "windows"}).click();
    await page.locator(".inspector-detail").getByRole("link", {name: "Security patches: 1"}).click();
    await page.waitForURL("**/#security/windows");
    await page.getByText("KB1234567").waitFor();
    assert.equal(await page.locator("tbody tr").count(), 1);
    await page.goBack();
    const card = page.locator(".card").filter({hasText: "BEAST"});
    await card.getByText(/Checks disabled/).waitFor();
    assert(!calls.includes("BEAST"));
    await card.click();
    const panel = page.locator(".agent-status");
    await panel.getByText("sudo pacman -S --needed arch-audit pacman-contrib fakeroot", {exact: true}).waitFor();
    if (process.env.SHOTS) await page.screenshot({path: `${process.env.SHOTS}/device.png`, fullPage: true});
    await page.getByLabel("Language").selectOption("pl");
    await panel.getByText(/\[3\] Stan aktualizacji/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await panel.getByRole("link").click();
    await vim.click();
    await page.getByText("9.0.1225-1").waitFor();
    console.log("Security and agent diagnostics: coverage, legacy, filters, PL/EN, mobile, device links, reload and back passed");
  } finally {
    await browser.close();
  }
})();
