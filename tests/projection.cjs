const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.argv[2]);
    await page.locator('a[href="/auth/login"]').click();
    const laptop = page.locator(".card").filter({hasText: "laptop"});
    await laptop.click();
    await page.getByRole("button", { name: "Ustawienia", exact: true }).click();
    await page.locator('[name=groups][value=media]').check();
    await page.getByRole("button", {name: "Opublikuj", exact: true}).click();
    await page.getByRole("button", {name: "Wróć do przeglądu"}).click();
    await laptop.getByText(/Według ostatniego spisu/).waitFor();
    assert.match(await laptop.innerText(), /Brakujące: 2 z 4/);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({width, height: 860});
      for (const name of ["Przegląd", "Grupy", "Aktualizacje"]) {
        await page.locator(`nav [aria-label="${name}"]`).click();
        if (name === "Aktualizacje") {
          await page.getByLabel("Wybierz aktualizację").waitFor();
          await page.locator(".rollout-page h3").filter({hasText: /^#/}).waitFor();
        }
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} ${width}`);
      }
    }
    assert.deepEqual(errors, []);
    console.log("Browser: immediate group projection, rollout history and responsive layouts passed");
  } finally {
    await browser.close();
  }
})();
