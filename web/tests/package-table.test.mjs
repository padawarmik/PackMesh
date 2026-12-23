import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { blockedInstalls, resolvePackage, setGroup, setMapping, validate } from "../src/profiles.ts";

const profiles = {
  groups: { base: ["git", "fd", "flatpak:org.app.Example"], other: ["git"] },
  devices: { box: { groups: ["base"] } },
  mappings: { fd: { debian: "fd-find" } },
};
const form = entries => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
};

test("equivalents are set per platform and cleared back to the default", () => {
  const added = setMapping(profiles.mappings, "git", "windows", "winget:Git.Git");
  assert.deepEqual(added, { fd: { debian: "fd-find" }, git: { windows: "winget:Git.Git" } });
  assert.equal(resolvePackage({ ...profiles, mappings: added }, "git", "windows"), "winget:Git.Git");
  assert.equal(resolvePackage({ ...profiles, mappings: added }, "git", "ubuntu"), "git");
  assert.deepEqual(setMapping(added, "git", "windows", ""), profiles.mappings);
  assert.deepEqual(setMapping(undefined, "git", "arch", "git"), {});
  assert.deepEqual(profiles.mappings, { fd: { debian: "fd-find" } });
});

test("saving a group publishes its table, typed names and mappings", () => {
  const mappings = { git: { windows: "winget:Git.Git" } };
  const saved = setGroup(profiles, "base", form({
    packages: "git\nfd", new_packages: "vim git", mappings: JSON.stringify(mappings),
  }));
  assert.deepEqual(saved.groups.base, ["git", "fd", "vim"]);
  assert.deepEqual(validate(saved).mappings, mappings);
  assert.equal("mappings" in setGroup(profiles, "base", form({ packages: "git", mappings: "{}" })), false);
  assert.deepEqual(setGroup(profiles, "base", form({ packages: "git" })).mappings, profiles.mappings);
});

test("only packages that are still missing count as blocked", () => {
  const device = { missing: ["winget:Git.Git"], installs: { panel_winget: false, blocked: ["winget:Git.Git", "choco:vlc"] } };
  assert.deepEqual(blockedInstalls(device), ["winget:Git.Git"]);
  assert.deepEqual(blockedInstalls({ missing: ["x"], installs: null }), []);
});

test("the group table shows every platform and the device page explains refused installs", async t => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  globalThis.window = { location: { origin: "https://example.test" } };
  t.after(() => { delete globalThis.window; });
  const { ProfileForm } = await server.ssrLoadModule("/src/ProfileForm.tsx");
  const { DeviceSummary } = await server.ssrLoadModule("/src/Devices.tsx");
  const render = (component, props) => renderToStaticMarkup(createElement(component, props));
  const html = render(ProfileForm, { panel: { kind: "group", name: "base" }, profiles });
  assert.match(html, /aria-label="git, Windows: pominięty"/);
  assert.match(html, /aria-label="fd, Debian: fd-find"/);
  assert.match(html, /aria-label="fd, Ubuntu: fd"/);
  assert.doesNotMatch(html, /aria-label="flatpak:org.app.Example, /);

  const device = {
    name: "box", platform: "windows", paired: true, connection: "online", revision: 1, last_seen: 1, operation: null,
    missing: ["winget:Git.Git"], installs: { panel_winget: false, blocked: ["winget:Git.Git"] },
  };
  const fleet = { revision: 1, profiles, devices: [device], admin: true };
  const summary = installs => render(DeviceSummary, { device: { ...device, installs }, fleet });
  assert.match(summary(device.installs), /bez zgody.*nie zainstaluje.*winget:Git\.Git.*Pozwól panelowi/s);
  assert.doesNotMatch(summary({ panel_winget: true, blocked: [] }), /nie zainstaluje/);
});
