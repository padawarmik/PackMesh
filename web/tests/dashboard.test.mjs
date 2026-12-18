import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const profiles = {
  groups: { base: ["firefox"] }, devices: { box: { groups: ["base"], mode: "auto" } },
  mappings: { firefox: { debian: "firefox-esr" } },
};
test("platform-specific profile previews, JSON help and rollout controls", async t => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  globalThis.window = { location: { origin: "https://example.test" } };
  t.after(() => { delete globalThis.window; });
  const { ProfileForm } = await server.ssrLoadModule("/src/ProfileForm.tsx");
  const { Rollouts } = await server.ssrLoadModule("/src/Rollouts.tsx");
  const render = (component, props) => renderToStaticMarkup(createElement(component, props));
  const panel = { name: "box", kind: "device" };
  const report = { name: "box", platform: "debian" };
  const form = render(ProfileForm, { panel, profiles, report });
  assert.match(form, /Plan pakietów .*firefox-esr/);
  assert.doesNotMatch(form, /auto_update|core i extra/);
  assert.match(render(ProfileForm, { panel, profiles }), /auto_update/);
  assert.match(render(ProfileForm, { panel: { kind: "json" }, profiles: { ...profiles, mappings: undefined } }), /mappings.*firefox-esr/s);
  const rollout = render(Rollouts, { fleet: { admin: true, devices: [report], profiles } });
  assert.match(rollout, /APT/);
  assert.doesNotMatch(rollout, /pacman/);
});
