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
        assert(await page.locator("input[name=auto_update]").isChecked());
        await page.keyboard.press("Escape");
      }
      const laptop = page.locator(".card").filter({ hasText: "laptop" });
      await laptop.click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("h2").click();
      assert(await dialog.isVisible());
      await page.mouse.click(2, 2);
      await dialog.waitFor({ state: "detached" });
      await laptop.click();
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
        assert.equal(await draft.inputValue(), "nano");
        await page.getByText("Wygeneruj kod").click();
        await page.getByText("Windows (PowerShell)", { exact: true }).click({ timeout: 3000 });
        await page.getByText("Windows wymaga HTTPS.", { exact: true }).waitFor({ timeout: 3000 });
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByText("Kopiuj instalator").click({timeout:3000});
        await page.getByText("Skopiowano").waitFor();
        const installer = await page.evaluate(() => navigator.clipboard.readText());
        assert(installer === '(installer=$(mktemp) || exit 1; trap \'rm -f -- "$installer"\' EXIT; curl -fsSLo "$installer" --proto \'=https\' --proto-redir \'=https\' https://github.com/padawarmik/PackMesh/releases/latest/download/install.sh && bash "$installer")');
        await page.getByText("Kopiuj polecenie").click();
        await page.getByText("Skopiowano").nth(1).waitFor();
        assert(await page.evaluate(() => navigator.clipboard.readText()) === `packmesh-agent provision '${origin}' 'laptop'`);
      }
      await page.getByRole("button", { name: "Zamknij", exact: true }).click();
      await page.locator('nav [aria-label="Aktualizacje"]').click();
      await page.getByText("Ostatnie aktualizacje").waitFor();
      assert.equal(await page.getByText("Aktualizuj teraz", {exact: true}).count(), viewer ? 0 : 1);
      await page.close();
    }
    console.log(
      "Browser: viewer/admin controls, on-demand sync and SSE draft recovery passed",
    );
  } finally {
    await browser.close();
  }
})();