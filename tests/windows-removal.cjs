const { chromium } = require("playwright");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    page.on("dialog", dialog => dialog.dismiss());
    await page.goto(process.argv[2]);
    await page.locator('a[href="/auth/login"]').click();
    await page.locator(".card").filter({ hasText: "laptop" }).click();
    await page.getByRole("button", { name: "Pakiety", exact: true }).click();
    const button = page.locator(".installed-row button:enabled").and(page.getByRole("button", { name: "Odinstaluj Vendor.App", exact: true }));
    await button.waitFor();
    assert.equal(await page.locator(".installed-row button:enabled").count(), 1);
    const response = page.waitForResponse(r => r.url().endsWith("/devices/laptop/remove"));
    await button.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Odinstaluj" }).click();
    const queued = await response;
    assert.equal(queued.status(), 200);
    assert.deepEqual(queued.request().postDataJSON(), { source: "winget", name: "Vendor.App", version: "2.0" });
    await page.getByText(/Zlecono odinstalowanie.*Vendor.App/).waitFor();
    console.log("Browser: one confirmation queued the exact Windows package");
  } finally {
    await browser.close();
  }
})();
