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
    const device = name => ({ name, platform: "arch", paired: true, removal_supported: true, reported_mode: "auto", connection: "online",
      last_seen: 100, revision: 3, missing: [], operation: null, agent_version: "0.26.0", system: { os: "CachyOS", kind: "desktop", pending_updates: 0 } });
    const fleet = { admin: true, user: "user", server_version: "0.26.0", revision: 3, history: [3], operations: [], devices: [device("lab"), device("desk")],
      profiles: { groups: { base: ["git"] }, configs: { kitty: { files: { "kitty.conf": "a" }, groups: ["base"] } },
        devices: { lab: { groups: ["base"], mode: "auto" }, desk: { groups: ["base"], mode: "auto" } } } };
    const inventory = Array.from({ length: 60 }, (_, i) => ({ name: `tool-${i}`, source: "pacman", version: "1.2.3-1", dependency: false }));
    const removed = [];
    let slow;
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url()).pathname;
      if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.endsWith("/inventory")) return route.fulfill({ json: { last_seen: 100, inventory } });
      if (url === "/v1/admin/rollouts") return route.fulfill({ json: [] });
      if (url.endsWith("/remove")) { removed.push(request.postDataJSON().name); return route.fulfill({ json: 42 }); }
      if (url.endsWith("/sync")) { await new Promise(resolve => { slow = resolve; }); return route.fulfill({ json: 43 }); }
      if (url === "/v1/admin/profiles") { fleet.revision = 4; fleet.profiles = request.postDataJSON().profiles; return route.fulfill({ json: { revision: 4 } }); }
      if (url === "/" || url === "/favicon.svg" || url.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
      return route.abort();
    });
    const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/unsaved-${name}.png` }); };
    const hash = () => new URL(page.url()).hash;
    const title = name => page.locator("main h1").filter({ hasText: name }).waitFor();
    const question = page.getByRole("alertdialog");
    const stay = async () => { await question.getByRole("button", { name: "Anuluj" }).click(); await question.waitFor({ state: "detached" }); };
    const leave = async () => { await question.getByRole("button", { name: "Odrzuć zmiany" }).click(); await question.waitFor({ state: "detached" }); };

    // A dialog without edits closes at once. With edits it asks, also after repeated Escape.
    await page.goto("https://packmesh.test/#groups");
    const form = page.locator("dialog:not(.confirm)");
    const edit = () => page.getByRole("button", { name: "Edytuj" }).click();
    await edit();
    await form.locator("[name=new_packages]").waitFor();
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    await edit();
    // Removing a package fires no change event.
    await form.getByRole("button", { name: /Usuń git/ }).click();
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Escape");
      await question.waitFor();
      await shot("question");
      await page.keyboard.press("Escape");
      await question.waitFor({ state: "detached" });
      assert.ok(await form.evaluate(e => e.open), "the form stays open");
    }
    assert.equal(await form.locator("[name=packages]").inputValue(), "");
    await form.getByRole("button", { name: "Zamknij" }).click();
    await leave();
    assert.equal(await form.count(), 0);
    await page.goto("https://packmesh.test/#configs");
    await edit();
    await form.getByText("kitty.conf").click();
    await form.getByLabel("kitty.conf").fill("b");
    await page.keyboard.press("Escape");
    await leave();

    // Leaving a device with edits asks for links and both browser buttons, and staying keeps the history.
    await page.goto("https://packmesh.test/#overview");
    await page.locator(".card").filter({ hasText: "lab" }).click();
    await title("lab");
    await page.getByRole("button", { name: "Ustawienia", exact: true }).click();
    const include = page.locator("[name=include]");
    await include.fill("nginx");
    for (const go of [() => page.locator("nav a[href='#groups']").click(), () => page.evaluate(() => history.back()),
      () => page.getByRole("button", { name: "Wróć do przeglądu" }).click()]) {
      await go();
      await question.waitFor();
      await stay();
      await page.waitForFunction(() => location.hash === "#device/lab/settings");
      assert.equal(await include.inputValue(), "nginx");
    }
    await page.getByRole("button", { name: "Wróć do przeglądu" }).click();
    await leave();
    await title("Urządzenia");
    assert.equal(hash(), "#overview");
    await page.evaluate(() => history.forward());
    await title("lab");
    assert.equal(await include.inputValue(), "");
    // A published form is not an edit any more.
    await include.fill("nginx");
    await page.getByRole("button", { name: "Opublikuj", exact: true }).click();
    await page.getByText("Opublikowano rewizję #4.").waitFor();
    for (const d of fleet.devices) d.revision = 4;
    await page.locator("nav a[href='#updates']").click();
    await title("Aktualizacje");

    // No updates are good news, also on the selected device.
    const zero = page.locator(".updates-row").filter({ has: page.locator("[aria-pressed=true]") }).locator("strong.mint");
    assert.equal(await zero.evaluate(e => getComputedStyle(e).color), "rgb(117, 222, 186)");

    // The content does not move during a request.
    await page.goto("https://packmesh.test/#device/desk");
    const top = () => page.locator(".device-tabs").evaluate(e => e.getBoundingClientRect().top);
    await title("desk");
    const before = await top();
    await page.getByRole("button", { name: "Synchronizuj teraz" }).click();
    await page.getByText("Przetwarzanie…").waitFor();
    assert.equal(await top(), before);
    slow();
    const done = page.getByRole("status").filter({ hasText: "43" });
    await done.waitFor();
    assert.equal(await top(), before);
    await page.locator(".toast").getByRole("button", { name: "Zamknij" }).click();
    await done.waitFor({ state: "detached" });

    // Every uninstall asks, and its result is on the screen of a scrolled phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("https://packmesh.test/#device/desk/packages");
    const remove = page.getByRole("button", { name: "Odinstaluj tool-9", exact: true });
    await page.evaluate(() => scrollTo(0, 400));
    await remove.click();
    await question.getByText("Odinstalować tool-9 z desk?").waitFor();
    await stay();
    assert.deepEqual(removed, []);
    await remove.click();
    await question.getByRole("button", { name: "Odinstaluj" }).click();
    const queued = page.getByRole("status").filter({ hasText: "tool-9" });
    await queued.waitFor();
    assert.deepEqual(removed, ["tool-9"]);
    assert.ok(await page.evaluate(() => scrollY) > 0, "the page is scrolled");
    await page.waitForTimeout(250);
    const box = await queued.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 844, `result at ${box.y}px`);
    await shot("phone-result");

    // Layouts follow the browser's default text size.
    const large = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--blink-settings=defaultFontSize=24"] });
    try {
      const big = await large.newPage();
      await big.route("**/*", route => {
        const url = new URL(route.request().url()).pathname;
        if (url === "/v1/admin/state") return route.fulfill({ json: fleet });
        if (url === "/" || url.startsWith("/assets/")) return route.fulfill({ path: path.join(__dirname, "../dist", url === "/" ? "index.html" : url) });
        return route.abort();
      });
      for (const width of [1440, 1280, 390]) {
        await big.setViewportSize({ width, height: 900 });
        for (const view of ["overview", "matrix", "groups", "updates", "security", "history", "device/lab/settings"]) {
          await big.goto(`https://packmesh.test/#${view}`);
          await big.locator("main h1").waitFor();
          await big.waitForTimeout(100);
          assert.ok(await big.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${view} with large text at ${width}px`);
        }
        if (process.env.SHOTS) await big.screenshot({ path: `${process.env.SHOTS}/large-${width}.png` });
      }
      assert.equal(await big.evaluate(() => getComputedStyle(document.body).fontSize), "21px");
    } finally {
      await large.close();
    }
    assert.deepEqual(errors, []);
    console.log("Unsaved edits, results of actions, uninstall question and large text passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
