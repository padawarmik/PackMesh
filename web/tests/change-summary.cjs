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
    const device = (name, platform, missing) => ({ name, platform, missing, paired: true, connection: "online", last_seen: 100,
      revision: 3, operation: null, unmanaged: 0, agent_version: "0.17.0", system: { os: platform, kernel: "7", kind: "desktop", packages: 2 } });
    const fleet = { admin: true, user: "user", server_version: "0.17.0", revision: 3, history: [], operations: [],
      devices: [device("lab", "arch", ["vim"]), device("win", "windows", [])],
      profiles: { groups: { prod: ["git", "vim"] }, devices: {
        lab: { groups: ["prod"], mode: "manual" }, win: { groups: ["prod"], mode: "auto" } } } };
    let publish;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname.endsWith("/inventory")) return route.fulfill({ json: { last_seen: 100, unmanaged: [], inventory: [] } });
      if (url.pathname === "/v1/admin/profiles") {
        await new Promise(resolve => { publish = resolve; });
        return route.fulfill({ status: 503 });
      }
      if (url.pathname === "/v1/admin/packages") return route.fulfill({ json: { more: false, packages: [
        { device: "lab", source: "pacman", name: "openssl", version: "3", update: null, vulnerable: false, dependency: false }] } });
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    const summary = page.getByRole("region", { name: "Po publikacji" });
    const settings = () => page.getByRole("button", { name: "Ustawienia", exact: true }).click();

    // The device page knows the system and what is missing.
    await page.goto("http://packmesh.test/#device/win");
    await settings();
    await page.locator("[name=include]").fill("winget:Git.Git");
    await summary.getByText("+winget:Git.Git").waitFor();
    await summary.getByText("zainstaluje się samo, jeśli brakuje").waitFor();
    await page.goto("http://packmesh.test/#device/lab");
    await page.getByRole("alertdialog").getByRole("button", { name: "Odrzuć zmiany" }).click();
    await settings();
    await page.locator("[name=mode][value=auto]").check({ force: true });
    await summary.getByText("+vim").waitFor();
    await summary.getByText("brakuje już teraz, też się zainstaluje").waitFor();

    // A mapping confirmed with Enter changes no form control.
    await page.goto("http://packmesh.test/#groups");
    await page.getByRole("alertdialog").getByRole("button", { name: "Odrzuć zmiany" }).click();
    await page.getByRole("button", { name: "Edytuj" }).click();
    await summary.getByText("Żadne urządzenie się nie zmieni.").waitFor();
    await page.getByRole("button", { name: "git, Windows: pominięty" }).click();
    await page.getByLabel("Nazwa pakietu git na Windows").fill("winget:Git.Git");
    await page.getByLabel("Nazwa pakietu git na Windows").press("Enter");
    await summary.getByText("+winget:Git.Git").waitFor();

    // Controls are disabled while publishing, which must not look like removed packages.
    const before = await summary.innerText();
    await page.getByRole("button", { name: "Opublikuj", exact: true }).click();
    await page.locator("dialog fieldset:disabled").first().waitFor();
    await page.waitForTimeout(200);
    assert.equal(await summary.innerText(), before);
    publish();
    await page.locator("dialog fieldset:enabled").first().waitFor();
    await page.waitForTimeout(200);
    assert.equal(await summary.innerText(), before);

    // A template chosen after a question changes the form without an event.
    await page.reload();
    await page.getByRole("button", { name: "Dodaj grupę" }).click();
    await page.locator("[name=template]").selectOption("base");
    await summary.getByText("base (nowa)").waitFor();
    await page.locator("[name=template]").selectOption("server");
    await page.getByRole("button", { name: "Zastąp", exact: true }).click();
    await summary.getByText("server (nowa)").waitFor();

    // The menu link clears the search, and the device page leads back to it.
    await page.goto("http://packmesh.test/#packages/ssl");
    await page.reload();
    await page.getByRole("link", { name: "lab", exact: true }).click();
    await page.getByRole("button", { name: "Wróć do pakietów" }).click();
    assert.equal(await page.getByLabel("Nazwa pakietu").inputValue(), "ssl");
    await page.locator('nav [aria-label="Pakiety"]').click();
    await page.waitForFunction(() => document.querySelector("input[type=search]").value === "");
    assert.deepEqual(errors, []);
    // The form can open during a refresh, while its controls are disabled.
    await page.goto("http://packmesh.test/#overview");
    let refreshed;
    await page.route("**/v1/admin/state", async route => {
      await new Promise(resolve => { refreshed = resolve; });
      return route.fulfill({ json: fleet });
    });
    await page.getByRole("button", { name: "Odśwież" }).click();
    await page.waitForTimeout(100);
    await page.evaluate(() => { location.hash = "#device/lab"; });
    await page.locator("fieldset.device-page:disabled").waitFor();
    refreshed();
    await settings();
    await page.waitForTimeout(100);
    assert.equal(await summary.count(), 1, "summary after a refresh");
    console.log("Change summary on device, group and template forms, failed publish and package search navigation passed");
  } finally {
    await browser.close();
  }
})();
