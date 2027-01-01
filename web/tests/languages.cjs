// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const device = { name: "lab", platform: "arch", paired: true, reported_mode: "auto", connection: "online",
      last_seen: 100, revision: 3, missing: [], operation: null };
    const fleet = { admin: true, user: "user", devices: [device, { ...device, name: "desk" }], revision: 3, history: [], operations: [],
      profiles: { groups: {}, devices: { lab: { groups: [], mode: "auto" }, desk: { groups: [], mode: "auto" } } } };
    const item = (name, version, source = "pacman") => ({ name, version, source, dependency: false });
    const inventory = { lab: [item("same", "1"), item("newer", "1"), item("moved", "1"), item("only-lab", "1")],
      desk: [item("same", "1"), item("newer", "2"), item("moved", "2", "foreign")] };
    await page.route("**/*", route => {
      const url = new URL(route.request().url()).pathname;
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      const report = url.match(/^\/v1\/admin\/devices\/(\w+)\/inventory$/);
      if (report) return route.fulfill({ json: { last_seen: 100, inventory: inventory[report[1]] } });
      if (url === "/" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    await page.goto("http://packmesh.test/#device/lab/packages");
    await page.getByLabel("Porównaj z").selectOption("desk");
    const names = () => page.locator(".installed-row label code").allTextContents();
    const ignore = page.getByLabel("Pomiń różnice wersji");
    await page.getByLabel("Tylko różnice").waitFor();
    assert.equal(await ignore.count(), 0);
    await page.getByLabel("Tylko różnice").check();
    assert.deepEqual(await names(), ["moved", "newer", "only-lab"]);
    await ignore.check();
    assert.deepEqual(await names(), ["moved", "only-lab"]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/compare.png` });
    await page.getByLabel("Tylko różnice").uncheck();
    assert.equal((await names()).length, 4);

    const picker = page.locator("select.language");
    const options = await picker.locator("option").evaluateAll(list => list.map(o => o.value));
    assert.deepEqual(options, ["pl", "en", "de", "it", "fr"]);
    const menus = new Set();
    for (const id of options) {
      await picker.selectOption(id);
      await page.locator(`html[lang=${id}]`).waitFor();
      await page.reload();
      await picker.waitFor();
      assert.equal(await picker.inputValue(), id);
      assert.equal(await page.locator("html").getAttribute("lang"), id.slice(0, 2));
      menus.add(await page.locator("nav").first().innerText());
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `${id}: page is ${overflow}px too wide`);
      const cut = await page.locator(".actionsBar").evaluate(bar => [...bar.querySelectorAll("button")]
        .filter(b => b.offsetWidth < 30 || b.getBoundingClientRect().right > bar.getBoundingClientRect().right + 1).length);
      assert.equal(cut, 0, `${id}: the language list squeezes the buttons next to it`);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${id}.png` });
    }
    assert.equal(menus.size, options.length);
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "phone page is too wide");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone.png` });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
