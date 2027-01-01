import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { api } from "../src/api.ts";

test("group and device editors offer localized, platform-specific catalog choices", async ctx => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ctx.after(() => server.close());
  globalThis.window = { location: { origin: "https://example.test" } };
  ctx.after(() => { delete globalThis.window; });
  const { ProfileForm } = await server.ssrLoadModule("/src/ProfileForm.tsx");
  const { setLanguage } = await server.ssrLoadModule("/src/i18n.ts");
  for (const [language, label] of [["pl", "Źródło pakietów"], ["en", "Package source"]]) {
    await setLanguage(language);
    for (const [platform, expected] of [
      ["group", ["", ...sources]], [null, ["", ...sources]],
      ["arch", ["", "arch", "flathub", "aur"]],
      ["debian", ["debian", "flathub"]], ["ubuntu", ["ubuntu", "flathub"]],
      ["windows", ["winget", "choco"]],
    ]) {
      const html = renderToStaticMarkup(createElement(ProfileForm, {
        profiles: { groups: {}, devices: {} }, panel: { kind: platform === "group" ? "group" : "device" }, report: { platform },
      }));
      const select = html.split(label)[1]?.match(/<select[^>]*>(.*?)<\/select>/)?.[1];
      assert.ok(select, `${language}: ${platform}`);
      assert.deepEqual([...select.matchAll(/value="([^"]*)"/g)].map(m => m[1]), expected);
      assert.match(select, new RegExp(`<option value="${expected[0]}" selected`));
    }
  }
});

const sources = ["arch", "flathub", "aur", "debian", "ubuntu", "winget", "choco"];

test("catalog sends only the selected source and keeps the combined default", async ctx => {
  const fetch = ctx.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const source of [undefined, ...sources]) {
    await api().catalog("a+b&source=arch", source);
    const [url, options] = fetch.mock.calls.at(-1).arguments;
    assert.equal(options.method, "GET");
    assert.equal(url, `/v1/admin/catalog?q=a%2Bb%26source%3Darch${source ? `&source=${source}` : ""}`);
  }
});
