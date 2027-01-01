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
  assert.doesNotMatch(form, /core i extra/);
  assert.match(render(ProfileForm, { panel: { kind: "json" }, profiles: { ...profiles, mappings: undefined } }), /mappings.*firefox-esr/s);
  const { schedulePeriod, groupWindow } = await server.ssrLoadModule("/src/Rollouts.tsx");
  const hours = ({ starts, ends }) => (ends - starts) / 3600;
  assert.equal(schedulePeriod("2027-01-10", "02:00", "04:00").starts, new Date(2027, 0, 10, 2).getTime() / 1000);
  assert.equal(hours(schedulePeriod("2027-01-10", "02:00", "04:00")), 2);
  assert.equal(hours(schedulePeriod("2027-01-10", "23:00", "01:00")), 2, "ends on the next day");
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Warsaw";
  try {
    assert.equal(hours(schedulePeriod("2027-03-28", "02:30", "03:15")), -0.25, "a skipped hour is rejected, not moved to the next day");
    assert.equal(hours(schedulePeriod("2027-03-28", "01:00", "04:00")), 2);
    assert.equal(hours(schedulePeriod("2027-10-30", "23:00", "04:00")), 6);
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
  const open = [{ name: "a", next_window: [10, 30] }, { name: "b", next_window: [20, 40] }, { name: "free" }, { name: "c", next_window: [50, 60] }];
  assert.deepEqual(groupWindow(open, ["a", "b", "free"]), { starts: 20, ends: 30 });
  assert.equal(groupWindow(open, ["a", "c"]), undefined);
  assert.equal(groupWindow(open, ["free"]), undefined);
  const { byUpdates } = await server.ssrLoadModule("/src/Rollouts.tsx");
  const pending = (name, pending_updates, paired = true) => ({ name, paired, system: { pending_updates } });
  assert.deepEqual(byUpdates([pending("new", 9, false), pending("done", 0), pending("silent"), pending("few", 2), pending("most", 7)]).map(d => d.name),
    ["most", "few", "silent", "done", "new"], "no data is not the same as no updates");
  const many = { hash: "#updates/@many" };
  const rollout = render(Rollouts, { ...many, fleet: { admin: true, devices: [report], profiles } });
  assert.match(rollout, /APT/);
  assert.doesNotMatch(rollout, /pacman/);
  assert.match(rollout, /<details open="">.*Niedostępne teraz.*\(1\)/s);
  const ready = { ...report, name: "ready", paired: true, maintenance: { starts: 1, ends: 9999999999 } };
  const mixed = render(Rollouts, { ...many, fleet: { admin: true, devices: [report, ready],
    profiles: { ...profiles, devices: { ...profiles.devices, ready: { groups: [], mode: "auto" } } } } });
  assert.match(mixed, /<strong>ready<.*<details><summary>Niedostępne teraz.*<strong>box</s);
  const windows = { ...report, platform: "windows", paired: true, maintenance: { starts: 1, ends: 9999999999 } };
  const mapped = { ...profiles, mappings: { firefox: { windows: "winget:Mozilla.Firefox" } } };
  const { setLanguage } = await server.ssrLoadModule("/src/i18n.ts");
  for (const language of ["pl", "en"]) {
    await setLanguage(language);
    const editor = render(ProfileForm, { panel, profiles: mapped, report: windows });
    assert.match(editor, /winget:Mozilla.Firefox/);
    assert.match(editor, /choco:id/);
    const manual = render(ProfileForm, { panel, report: windows, profiles: {
      ...mapped, devices: { box: { ...mapped.devices.box, mode: "manual" } },
    } });
    assert.match(manual, /Program Files\\PackMesh\\packmesh-agent\.exe.*sync .*box.* --apply/);
    assert.match(manual, /<code>y<\/code>/);
    assert.doesNotMatch(editor, /name="auto_update"/);
    assert.doesNotMatch(editor, /Arch Linux|Flatpak/);
    const disabled = render(Rollouts, { ...many, fleet: { admin: true, devices: [{ ...windows, agent_version: "0.19.0" }], profiles, rollout_key: "key" } });
    assert.match(disabled, /checkbox[^>]*disabled/);
    assert.match(disabled, /Windows/);
    assert.doesNotMatch(disabled, /pacman|trust-rollouts/);
  }
});
