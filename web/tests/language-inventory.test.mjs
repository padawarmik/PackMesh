import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("device comparison, inventory and catalog follow language changes without translating names", async context => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  context.after(() => server.close());
  const { Comparison, seen } = await server.ssrLoadModule("/src/Devices.tsx");
  const { Inventory } = await server.ssrLoadModule("/src/Inventory.tsx");
  const { PackageSearch } = await server.ssrLoadModule("/src/Catalog.tsx");
  const { stage } = await server.ssrLoadModule("/src/inventory.ts");
  const render = (component, props) => renderToStaticMarkup(createElement(component, props));
  const device = { name: "Pakiet", paired: true, revision: 1, missing: ["vim"], last_seen: 1234567890 };
  const profiles = { groups: {}, devices: { Pakiet: { groups: [], include: ["vim"] } } };
  const fleet = { profiles, revision: 1, devices: [device] };
  const { setLanguage } = await server.ssrLoadModule("/src/i18n.ts");
  const preview = stage(profiles, { kind: "device", name: device.name },
    [{ name: "local", source: "foreign" }], true, [{ name: device.name, platform: "debian" }]);
  for (const en of [true, false]) {
    await setLanguage(en ? "en" : "pl");
    assert.deepEqual(preview.changes, [`Pakiet: aur:local → ${en ? "skipped" : "pominięto"}`]);
    const comparison = render(Comparison, { fleet, device });
    assert.match(comparison, en ? /Differences/ : /Różnice/);
    assert.match(comparison, en ? />Missing</ : />Brak</);
    assert.match(comparison, />Pakiet</);
    assert.match(render(Inventory, { fleet, name: device.name }), en ? /Loading report/ : /Pobieranie raportu/);
    assert.match(render(PackageSearch), en ? /Search Arch Linux/ : /Szukaj w Arch Linux/);
    assert.throws(() => stage(profiles, { kind: "new", name: "" }, [], false), en ? /group name/ : /nazwę grupy/);
    assert.equal(seen(device), new Date(device.last_seen * 1000).toLocaleString(en ? "en-GB" : "pl-PL", {
      dateStyle: "short", timeStyle: "short",
    }));
  }
});
