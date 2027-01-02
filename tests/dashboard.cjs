// Run BROWSER_TEST=1 bash tests/postgres.sh after building web/dist, with Playwright available.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const [, , origin, home] = process.argv;

(async () => {
  const browser = await chromium.launch();
  try {
    for (const viewer of [true, false]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(20000);
      if (viewer) {
        const login = await page.request.get(origin + "/auth/login", {
          maxRedirects: 0,
        });
        await page.goto(login.headers().location + "&fixture=viewer");
      } else {
        await page.goto(origin);
        await page.getByLabel("Język").selectOption("en", {timeout: 3000});
        await page.getByText("Sign in with OIDC").waitFor();
        await page.locator(`a[href="/auth/login"]`).click();
      }
      if (!viewer) {
        await page.getByRole("heading", {name:"Devices", exact:true}).waitFor();
        await page.reload();
        await page.getByLabel("Language").selectOption("pl");
        await page.getByText("Dodaj urządzenie").click();
        await page.getByText("zawsze aktualizuje się sam").waitFor();
        assert.equal(await page.locator("input[name=auto_update]").count(), 0);
        await page.keyboard.press("Escape");
      }
      const laptop = page.locator(".card").filter({ hasText: "laptop" });
      await laptop.click();
      const dialog = page.locator("dialog[open]");
      const title = page.getByRole("heading", { name: "laptop", exact: true });
      await title.waitFor();
      assert.equal(new URL(page.url()).hash, "#device/laptop");
      assert.equal(await dialog.count(), 0);
      const states = [];
      page.on("request", request => { if (request.url().endsWith("/v1/admin/state")) states.push(request); });
      const connected = page.waitForResponse(r => r.url().endsWith("/events") && r.ok());
      await page.reload();
      await title.waitFor();
      await connected;
      await page.waitForTimeout(1000);
      assert.equal(states.length, 1, "opening the dashboard loads the state once");
      const script = await page.locator("script[src]").getAttribute("src");
      const cache = async path => (await page.request.get(origin + path)).headers()["cache-control"];
      assert.match(await cache(script), /immutable/);
      assert.equal(await cache("/assets/missing.js"), "no-store");
      assert.equal(await cache("/"), "no-store");
      const sync = page.getByText("Synchronizuj teraz", { exact: true });
      for (const control of [
        sync,
        page.getByText("Wygeneruj kod"),
        page.getByText("Cofnij dostęp"),
        page.locator("form button.primary"),
        page.locator('[aria-label="Edytor JSON"]'),
      ]) {
        assert.equal(await control.count(), viewer ? 0 : 1, control.toString());
      }
      if (!viewer) {
        await page.getByRole("button", { name: "Ustawienia", exact: true }).click();
        const draft = page.locator("[name=include]");
        await draft.fill("nano");
        // A busy action reopens EventSource. Close this one after the first real
        // frame, like a proxy dropping the stream. Let Chromium reconnect itself.
        await page.route(
          "**/v1/admin/events",
          async (route) => {
            const response = await fetch(route.request().url(), {
              headers: { cookie: await route.request().headerValue("cookie") },
            });
            const reader = response.body.getReader();
            const frame = await reader.read();
            await reader.cancel();
            assert(response.ok);
            await route.fulfill({
              contentType: "text/event-stream",
              body: Buffer.from(frame.value),
            });
          },
          { times: 1 },
        );
        const disconnected = page.waitForEvent("requestfinished", (r) =>
          r.url().endsWith("/events"),
        );
        await sync.click();
        await disconnected;
        await page.getByText(/Oczekuje na agenta/).waitFor();
        assert(await sync.isDisabled());
        const reconnect = page.waitForResponse(
          (r) => r.url().endsWith("/events") && r.ok(),
        );
        execFileSync(
          "target/debug/packmesh-agent",
          ["poll", origin, "laptop"],
          { env: { HOME: home, PATH: home, PACKMESH_TEST_PLATFORM: "arch" } },
        );
        await reconnect;
        await page.getByText(/Synchronizacja #\d+ · Zakończono/).waitFor();
        await page.getByRole("button", { name: "Stan", exact: true }).click();
        await page.locator(".agent-status").waitFor();
        await page.getByRole("button", { name: "Ustawienia", exact: true }).click();
        assert.equal(await draft.inputValue(), "nano");
        await page.getByText("Więcej", { exact: true }).click();
        await page.getByText("Wygeneruj kod").click();
        await page.getByText("Windows x64 (PowerShell)", { exact: true }).click({ timeout: 3000 });
        await page.getByText("Windows wymaga zgodnego adresu HTTPS i identyfikatora urządzenia.", { exact: true }).waitFor({ timeout: 3000 });
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByText("Kopiuj instalator").click({timeout:3000});
        await page.getByText("Skopiowano").waitFor();
        const installer = await page.evaluate(() => navigator.clipboard.readText());
        assert(installer === '(installer=$(mktemp) || exit 1; trap \'rm -f -- "$installer"\' EXIT; curl -fsSLo "$installer" --proto \'=https\' --proto-redir \'=https\' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer" ' + `'${origin}' 'laptop')`);
        assert.equal(await dialog.getByText("Kopiuj polecenie").count(), 0);
        await dialog.getByRole("button", { name: "Zamknij", exact: true }).click();
        await title.waitFor();
        assert.equal(await draft.inputValue(), "nano");
      }
      await page.getByRole("button", { name: "Wróć do przeglądu" }).click();
      if (!viewer) await page.getByRole("alertdialog").getByRole("button", { name: "Odrzuć zmiany" }).click();
      await laptop.waitFor();
      await page.locator('nav [aria-label="Aktualizacje"]').click();
      await page.locator("#updated-device").waitFor();
      assert.equal(await page.getByText("Aktualizuj wszystkie", {exact: true}).count(), viewer ? 0 : 1);
      await page.close();
    }
    console.log(
      "Browser: viewer/admin controls, on-demand sync and SSE draft recovery passed",
    );
  } finally {
    await browser.close();
  }
})();