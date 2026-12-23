// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const device = { name: "hermes", platform: "arch", paired: true, connection: "online", last_seen: 100, revision: 40,
      missing: [], operation: null, agent_version: "0.14.0",
      system: { os: "Arch Linux", kernel: "7.3", kind: "desktop", packages: 3, pending_updates: 0, vulnerable_packages: 3 } };
    const fleet = { admin: true, user: "user", server_version: "0.14.0", devices: [device], revision: 40, history: [40, 39, 6], operations: [],
      profiles: { groups: { base: ["git"] }, devices: { hermes: { groups: ["base"] } } } };
    const op = (id, extra) => ({ id, device: "hermes", actor: "agent", action: "cli", requested_at: "2026-12-23T10:00:00Z",
      started_at: null, finished_at: "2026-12-23T10:00:01Z", result: "ok", ...extra });
    const advisory = (id, severity) => ({ cve: `CVE-2024-${id}`, severity });
    const item = (name, advisories) => ({ name, version: "1.0-1", source: "pacman", dependency: false, vulnerable: true, advisories });
    const queries = [];
    let failOlder = true;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/operations") {
        queries.push(url.search);
        if (url.searchParams.get("status") === "failed") return route.fulfill({ json: [op(7, { result: "report_failed" })] });
        if (!url.searchParams.has("before")) return route.fulfill({ json: Array.from({ length: 50 }, (_, i) => op(200 - i)) });
        if (failOlder) {
          failOlder = false;
          return route.fulfill({ status: 503 });
        }
        return route.fulfill({ json: [op(12, { action: "agent canary", result: "confirmed", canary_version: "0.14.0" })] });
      }
      if (url.pathname.endsWith("/inventory")) return route.fulfill({ json: { last_seen: 100, inventory: [
        item("libtiff", [advisory(1000, "High"), advisory(1001, "Medium"), advisory(1002, "Low")]),
        item("openjpeg2", [advisory(2000, "Low"), advisory(2001, "Low")]), item("vim", [advisory(3000, "Medium")]),
      ] } });
      if (url.pathname === "/" || url.pathname.startsWith("/assets/")) return route.fulfill({
        path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname),
        headers: { "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'" },
      });
      return route.abort();
    });
    const fits = async name => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }); };

    await page.goto("http://packmesh.test/#history");
    await page.getByText("#200", { exact: false }).first().waitFor();
    assert.equal(await page.locator(".operation").count(), 50);
    assert(queries.every(query => !query.includes("routine")), "routine syncs are left out by default");
    await page.getByText(/#7–#38/).waitFor();
    await page.getByRole("button", { name: "Pokaż starsze" }).click();
    await page.getByRole("alert").waitFor();
    await page.getByRole("button", { name: "Pokaż starsze" }).click();
    await page.getByText("Próbna aktualizacja agenta 0.14.0").waitFor();
    assert.equal(await page.locator(".operation").count(), 51);
    assert.equal(await page.getByRole("button", { name: "Pokaż starsze" }).count(), 0);
    await shot("history");
    await page.getByLabel("Wynik").selectOption("failed");
    await page.getByText("Błąd przesyłania raportu").waitFor();
    assert.equal(await page.locator(".operation").count(), 1);
    await page.getByLabel("Pokaż udane synchronizacje z harmonogramu").check();
    await page.waitForFunction(() => document.querySelectorAll(".operation").length === 1);
    assert.match(queries.at(-1), /status=failed.*routine=true/);
    await page.setViewportSize({ width: 320, height: 800 });
    await fits("history");

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("http://packmesh.test/#security");
    const rows = page.locator("tbody tr");
    const group = page.getByRole("button", { name: "libtiff" });
    await group.waitFor();
    assert.equal(await rows.count(), 2);
    assert.match(await rows.first().innerText(), /3 CVE/);
    await group.click();
    assert.equal(await group.getAttribute("aria-expanded"), "true");
    assert.equal(await rows.count(), 5);
    await shot("groups");
    await group.click();
    assert.equal(await rows.count(), 2);
    await page.getByRole("button", { name: /niskim lub nieznanym.*: 1/ }).click();
    await page.getByRole("button", { name: "openjpeg2" }).waitFor();
    await page.getByRole("searchbox").fill("cve-2024-2001");
    await page.getByRole("link", { name: "CVE-2024-2001" }).waitFor();
    await page.getByRole("searchbox").fill("");
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Eksport CSV" }).click()]);
    assert.match(file.suggestedFilename(), /^packmesh-security-\d{4}-\d\d-\d\d\.csv$/);
    const csv = fs.readFileSync(await file.path(), "utf8");
    assert.equal(csv.trim().split("\r\n").length, 7, "folded findings are exported too");
    await page.setViewportSize({ width: 320, height: 800 });
    await fits("security");
    assert.deepEqual(errors, []);
    console.log("Operation filters, paging, revision gaps, grouped CVEs and CSV export passed");
  } finally {
    await browser.close();
  }
})();
