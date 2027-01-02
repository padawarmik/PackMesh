// Run after npm run build with Playwright available. All network requests are intercepted.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", () => { throw Error("unexpected browser dialog"); });
    const fleet = { admin: true, user: "user", server_version: "0.15.0", devices: [], revision: 1, history: [1], operations: [],
      profiles: { groups: {}, devices: {} } };
    let tokens = [{ id: 1, name: "old", scopes: ["diagnose", "sync", "profiles", "mode"], expires_at: 100, last_used: 50 }];
    const wanted = { "claude-1": [], helper: ["diagnose", "sync"] };
    const secret = "packmesh_mcp_" + "a".repeat(64);
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/v1/admin/state") return route.fulfill({ json: fleet });
      if (url.pathname === "/v1/admin/mcp-tokens" && request.method() === "GET") return route.fulfill({ json: tokens });
      if (url.pathname === "/v1/admin/mcp-tokens") {
        const { name, scopes, days } = request.postDataJSON();
        if (tokens.some(token => token.name === name)) return route.fulfill({ status: 409 });
        assert.deepEqual({ scopes, days }, { scopes: wanted[name], days: 90 }, "read-only is the default");
        tokens = [...tokens, { id: tokens.length + 1, name, scopes, expires_at: Date.now() / 1000 + days * 86400, last_used: null }];
        return route.fulfill({ json: { token: secret } });
      }
      if (url.pathname === "/v1/admin/mcp-tokens/1") {
        tokens = tokens.filter(token => token.id !== 1);
        return route.fulfill({ status: 204 });
      }
      if (url.pathname === "/" || url.pathname.startsWith("/assets/"))
        return route.fulfill({ path: path.join(__dirname, "../dist", url.pathname === "/" ? "index.html" : url.pathname) });
      return route.abort();
    });
    await page.goto("https://packmesh.test/");
    await page.getByRole("button", { name: "Agenci AI (MCP)" }).click();
    await page.getByText("https://packmesh.test/mcp").waitFor();
    await page.getByText(/Wygasł.*Diagnostyka, Synchronizacja, Edycja profili, Zmiana trybu/).waitFor();
    await page.getByLabel("Nazwa agenta").fill("old");
    await page.getByRole("button", { name: "Utwórz token" }).click();
    await page.getByText("Token o tej nazwie już istnieje.").waitFor();
    await page.getByLabel("Nazwa agenta").fill("claude-1");
    await page.getByRole("button", { name: "Utwórz token" }).click();
    await page.getByRole("button", { name: "Kopiuj token" }).click();
    await page.getByText("Skopiowano").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);
    await page.getByText(/Nieużywany · Odczyt/).waitFor();
    await page.getByLabel("Nazwa agenta").fill("helper");
    for (const scope of ["Diagnostyka", "Synchronizacja"]) await page.getByRole("checkbox", { name: scope }).check();
    await page.getByRole("button", { name: "Utwórz token" }).click();
    await page.getByText(/Nieużywany · Diagnostyka, Synchronizacja$/).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/mcp.png` });
    await page.getByRole("button", { name: "Unieważnij old" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Anuluj" }).click();
    await page.getByRole("button", { name: "Unieważnij old" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Unieważnij" }).click();
    await page.getByRole("button", { name: "Unieważnij old" }).waitFor({ state: "detached" });
    for (const width of [860, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
        && document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth), `dialog ${width}`);
    }
    await page.getByRole("button", { name: "Zamknij" }).click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "sidebar at 320");
    await page.locator("nav summary").click();
    await page.getByRole("button", { name: "Agenci AI (MCP)" }).click();
    await page.getByText(/Nieużywany · Odczyt/).waitFor();
    assert.equal(await page.getByText(secret).count(), 0, "the token is shown once");
    fleet.admin = false;
    await page.reload();
    await page.getByRole("button", { name: "Odśwież" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Agenci AI (MCP)" }).count(), 0);
    assert.deepEqual(errors, []);
    console.log("MCP tokens: create once, copy, conflict, revoke, viewer and mobile passed");
  } finally {
    await browser.close();
  }
})();
