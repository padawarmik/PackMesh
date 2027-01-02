// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

const languages = ["pl", "en", "de", "it", "fr"];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 1170, height: 900 }, timezoneId: "Europe/Warsaw" });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const pkgs = Array.from({ length: 40 }, (_, i) => `tool-${i}`);
    const devices = ["BEAST", "hermes", "laptop", "win-wirt"].map((name, i) => ({
      name, platform: i === 3 ? "windows" : "arch", paired: true, connection: "online", last_seen: 100, revision: 1, missing: [],
      operation: null, agent_version: "0.25.0", unmanaged: 12, reported_mode: "auto",
      system: { os: i === 3 ? "Windows 11 Pro" : "CachyOS", kernel: "7.3", kind: "desktop", packages: 1500, pending_updates: 90, vulnerable_packages: 2 },
    }));
    const fleet = { admin: true, user: "id", user_name: "Piotr Stepien", server_version: "0.25.0", revision: 128, history: [128], operations: [], devices,
      profiles: { groups: { base: pkgs, media: ["vlc"] }, devices: Object.fromEntries(devices.map((d, i) => [d.name, { groups: i ? ["base"] : ["base", "media"], mode: "auto" }])) } };
    for (const d of devices) d.revision = 128;
    const failure = (id, device = "win-wirt") => ({ id, device, actor: "agent", action: "scheduled", result: "apply_failed", started_at: null,
      requested_at: new Date(Date.UTC(2026, 11, 27, 8, id)).toISOString(), finished_at: null });
    const searches = [];
    const advisory = id => ({ cve: id, severity: "High", fixed: null });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/operations") return route.fulfill({ json: [
        ...Array.from({ length: 20 }, (_, i) => failure(60 - i)), failure(40, "laptop"), ...Array.from({ length: 10 }, (_, i) => failure(39 - i)),
        { ...failure(29), result: "ok" }, failure(28)] });
      if (url.pathname === "/v1/admin/packages") {
        searches.push(url.search);
        return route.fulfill({ json: { more: false, packages: [{ device: "BEAST", source: "pacman", name: "openssl", version: "1", update: "2", vulnerable: false, dependency: false }] } });
      }
      if (url.pathname.endsWith("/inventory")) {
        const device = url.pathname.split("/").at(-2);
        // One package has the same CVE on every device, the other a different one on each.
        return route.fulfill({ json: { last_seen: 100, inventory: [["same", "CVE-2026-1000"], ["mixed", `CVE-2026-${device.length}`]].map(([name, cve]) => (
          { name, version: "1", source: "pacman", dependency: false, vulnerable: true, update: "2", advisories: [advisory(cve)] })) } });
      }
      if (url.pathname === "/v1/admin/rollouts") return route.fulfill({ json: [] });
      if (url.pathname === "/" || url.pathname === "/favicon.svg" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const shot = async (name, fullPage = true) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/layout-${name}.png`, fullPage }); };
    const picker = page.locator("select.language");
    const nav = page.locator("nav");

    await page.goto("https://packmesh.test/#overview");
    await page.locator(".card").first().waitFor();
    for (const width of [1440, 1280, 1170, 1024, 861, 860, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const lang of languages) {
        await picker.selectOption(lang);
        await page.locator(`html[lang=${lang}]`).waitFor();
        const problems = await nav.evaluate(bar => {
          const items = [...bar.querySelectorAll(":scope > a, :scope > details > summary")].filter(e => e.offsetWidth);
          const box = bar.getBoundingClientRect();
          return [
            new Set(items.map(e => Math.round(e.getBoundingClientRect().top))).size > 1 && "wraps",
            items.some(e => e.getBoundingClientRect().right > box.right + 1 || e.scrollWidth > e.clientWidth + 1) && "cut off",
            bar.scrollWidth > bar.clientWidth && "scrolls",
            document.documentElement.scrollWidth > innerWidth && "page too wide",
          ].filter(Boolean);
        });
        assert.deepEqual(problems, [], `menu at ${width}px in ${lang}`);
      }
      await picker.selectOption("pl");
      await page.locator("html[lang=pl]").waitFor();
      // The bar stays at the top, and --header matches its height so nothing hides under it.
      await page.setViewportSize({ width, height: 500 });
      await page.evaluate(() => window.scrollTo(0, 600));
      const bar = await page.locator(".side").evaluate(e => ({ scrolled: scrollY, top: e.getBoundingClientRect().top,
        height: e.offsetHeight, expected: parseFloat(getComputedStyle(e).getPropertyValue("--header")),
        onTop: e.contains(document.elementFromPoint(innerWidth / 2, e.offsetHeight - 4)) }));
      assert.ok(bar.scrolled > 0);
      assert.deepEqual([bar.top, bar.height, bar.onTop], [0, bar.expected, true], `sticky bar at ${width}px`);
      await shot(`scrolled-${width}`, false);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.setViewportSize({ width, height: 844 });
      await shot(`overview-${width}`, false);
    }

    // A phone held sideways keeps only the bottom menu on the screen.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => window.scrollTo(0, 300));
    assert.ok(await page.locator(".side").evaluate(e => scrollY > 0 && e.getBoundingClientRect().bottom <= 0), "the top bar scrolls away");
    assert.equal(await nav.evaluate(e => Math.round(e.getBoundingClientRect().bottom)), 390);
    await page.evaluate(() => window.scrollTo(0, 0));

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await picker.evaluate(e => e.selectedOptions[0].text), "PL");
    assert.ok(await picker.evaluate(e => e.scrollWidth <= e.clientWidth));
    for (const selector of [".inspector-list", ".inspector-packages"])
      assert.ok(await page.locator(selector).evaluate(e => e.scrollHeight <= e.clientHeight), `${selector} has its own scrollbar`);
    await shot("overview-phone");
    const more = nav.locator("summary");
    await more.click();
    await shot("more", false);
    await nav.getByRole("link", { name: "Historia" }).click();
    await page.locator(".operation").first().waitFor();
    assert.equal(await nav.locator("details[open]").count(), 0);
    assert.ok(await more.evaluate(e => e.classList.contains("active")), "the menu marks a view inside it");

    // Runs of one device are joined even when another device reported in between.
    const rows = (await page.locator(".operation").allInnerTexts()).map(s => s.replace(/\s+/g, " "));
    assert.equal(rows.length, 4);
    assert.match(rows[0], /win-wirt.*#30–#60.*× 30.*27\.12\.2026, 09:30:00.*10:00:00/);
    assert.match(rows[1], /laptop.*#40/);
    await shot("history-phone");
    await page.setViewportSize({ width: 1280, height: 900 });
    await shot("history");

    await page.goto("https://packmesh.test/#device/BEAST");
    const count = page.locator("dd a");
    await count.waitFor();
    const middle = e => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
    const gap = await count.evaluate(middle) - await count.locator("xpath=../../dt").evaluate(middle);
    assert.ok(Math.abs(gap) <= 2, `the update count is ${gap}px below its label`);
    await shot("device");

    await page.goto("https://packmesh.test/#security");
    await page.getByRole("button", { name: "same" }).waitFor();
    const cves = await page.locator(".security-group td:nth-child(2)").allInnerTexts();
    assert.deepEqual(cves.sort(), ["3 CVE", "CVE-2026-1000"]);
    assert.match(await page.getByRole("link", { name: "CVE-2026-1000" }).getAttribute("href"), /^https:\/\/security\.archlinux\.org\/CVE-2026-1000$/);
    await shot("security");

    await page.goto("https://packmesh.test/#matrix");
    await page.getByRole("columnheader", { name: "Nie dotyczy" }).waitFor();
    await shot("matrix");

    await page.goto("https://packmesh.test/#packages");
    await page.getByRole("heading", { name: /^openssl/ }).waitFor();
    assert.deepEqual(searches, ["?q=&updates=true"], "updates are listed before a search");
    await shot("packages");
    await page.getByLabel("Nazwa pakietu").fill("ssl");
    await page.waitForFunction(() => location.hash === "#packages/ssl");
    await page.getByRole("heading", { name: /^openssl/ }).waitFor();
    assert.equal(searches.at(-1), "?q=ssl", "a search covers all packages");
    assert.deepEqual(errors, []);
    console.log("Menu, language picker, lists, grouped failures, CVE numbers and first package list passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
