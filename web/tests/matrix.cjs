// Exercise the compiled dashboard with 100 devices and 100 managed packages.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const pkgs = ["docker", "git", "curl", "vim", ...Array.from({ length: 96 }, (_, i) => `tool-${i}`)];
    const devices = pkgs.map((_, i) => ({
      name: `lab-${i}`, paired: true, revision: i === 99 ? null : 1, platform: "arch",
      connection: i === 99 ? "never" : "online", last_seen: i === 99 ? null : 100,
      missing: i % 4 === 0 ? ["docker"] : i % 5 === 0 ? ["git"] : [], operation: null,
    }));
    const fleet = { devices, admin: false, user: "viewer", server_version: "0.24.0", revision: 1,
      history: [], operations: [], profiles: {
        groups: { base: pkgs.slice(1), dev: ["docker"] },
        devices: Object.fromEntries(devices.map((d, i) => [d.name, { groups: i % 2 ? ["base"] : ["base", "dev"] }])),
      } };
    await page.route("**/*", route => {
      const url = new URL(route.request().url()).pathname;
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url === "/" || url === "/favicon.svg" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    const shot = async name => {
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
    };
    await page.goto("https://packmesh.test/#matrix");
    const rows = page.locator(".matrix tbody tr");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 100);
    assert.equal(await rows.first().locator("button").innerText(), "25");
    await shot("matrix-summary");
    await rows.first().locator("button").click();
    assert.equal(await page.locator("dialog[open] a").count(), 25);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Porównaj", exact: true }).click();
    const seen = new Set();
    for (;;) {
      for (const name of await page.locator(".matrix thead a").allTextContents()) seen.add(name);
      assert.equal(await page.locator(".matrix tbody td").count(), 100 * await page.locator(".matrix thead a").count());
      const next = page.getByLabel("Następne urządzenia");
      if (await next.isDisabled()) break;
      await next.click();
    }
    assert.equal(seen.size, 100);
    await page.locator(".matrix select").selectOption("dev");
    await page.locator(".matrix .picker").click();
    const dialog = page.locator("dialog[open]");
    assert.equal(await dialog.getByRole("checkbox").count(), 50);
    for (const name of ["lab-0", "lab-2"]) {
      await dialog.getByRole("searchbox").fill(name);
      await dialog.getByRole("checkbox", { name, exact: true }).check();
    }
    await dialog.locator(".primary").click();
    await page.getByLabel("Tylko pakiety grupy").check();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.locator("td").count(), 2);
    await page.getByLabel("Tylko braki").check();
    await page.getByRole("searchbox", { name: "Szukaj pakietu" }).fill("dock");
    await shot("matrix-compare");
    await rows.locator("td a").first().click();
    await page.waitForURL("**/#device/lab-0");
    await page.goBack();
    await rows.first().waitFor();
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.locator("td").count(), 2);
    for (const width of [850, 390, 320]) {
      await page.setViewportSize({ width, height: 860 });
      for (const lang of ["en", "de", "fr", "it", "pl"]) {
        await page.locator("select.language:visible").first().selectOption(lang);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang}: ${width}`);
      }
      await shot(`matrix-${width}`);
    }
    await page.goto("https://packmesh.test/#overview");
    const list = page.locator(".inspector-list");
    const cards = list.locator(".inspector-row");
    await cards.first().waitFor();
    assert.equal(await cards.count(), devices.length);
    for (const width of [1360, 390]) {
      await page.setViewportSize({ width, height: 860 });
      await cards.first().locator("button").click();
      assert.equal(await list.evaluate(el => getComputedStyle(el).gridAutoRows), "max-content");
      assert.ok(await cards.evaluateAll(rows => rows.every(row =>
        row.clientHeight >= 44 && row.scrollHeight <= row.clientHeight)), `clipped inspector row at ${width}px`);
      const last = cards.last().locator("button");
      const name = await last.locator("strong").innerText();
      await last.click();
      assert.ok(await page.locator("#inspected-device").evaluate(el => {
        const { top, bottom } = el.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      }), `details out of view at ${width}px`);
      assert.equal((await page.locator("#inspected-device").innerText()).trim(), name);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
