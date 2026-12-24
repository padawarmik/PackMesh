import test from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import assert from "node:assert/strict";
import * as policy from "../src/profiles.ts";
import { validate } from "../src/profiles.ts";
import { setLanguage } from "../src/i18n.ts";

test("profile labels, reports, validation and warnings switch language without changing IDs", (ctx) => {
  assert.equal(policy.modeLabels.manual, "Ręczny");
  ctx.after(() => setLanguage("pl"));
  setLanguage("en");
  assert.equal(policy.modeLabels.manual, "Manual");
  assert.equal(policy.results.running, "In progress");
  assert.equal(policy.connectionLabels.never, "No report");
  assert.match(policy.flatpakStatus.failed, /installation failed/);
  assert.match(policy.agentReport({ platform: "ubuntu" }), /cannot update itself/);
  assert.throws(() => validate({ ...profiles, groups: {} }), /unknown group.*base/);
  assert.throws(() => policy.bulkEdit(profiles, [], "", "", false), /Select devices/);
  const warning = policy.autoWarning({ groups: {}, devices: { Reczny: { groups: [], mode: "auto", auto_update: true } } });
  assert.match(warning, /Automatic mode: Reczny/);
  assert.match(warning, /Automatic agent updates: Reczny/);
  assert.match(warning, /Publish profiles\?/);
  assert.doesNotMatch(warning, /Older agents/);
  const auto = { groups: {}, devices: { box: { groups: [], mode: "auto" } } };
  const reported = agent_version => policy.autoWarning(auto, [{ name: "box", platform: "arch", last_seen: 1, agent_version }]);
  assert.match(reported(null), /Older agents/);
  assert.doesNotMatch(reported("0.15.0"), /Older agents/);
});
test("only new device forms start with agent updates checked", () => {
  assert.equal(policy.initialAutoUpdate(undefined), true);
  assert.equal(policy.initialAutoUpdate({ groups: [] }), false);
  for (const auto_update of [true, false])
    assert.equal(policy.initialAutoUpdate({ groups: [], auto_update }), auto_update);
  const data = new FormData();
  data.set("mode", "read_only");
  assert.equal(policy.deviceFromForm(data).auto_update, false, "new device can opt out");
  data.set("auto_update", "on");
  assert.equal(policy.deviceFromForm(data).auto_update, true);
});
test("JSON import validates independent agent updates and bulk edits preserve them", () => {
  const profile = (auto_update) => ({ groups: {}, devices: { box: { groups: [], mode: "read_only", auto_update } } });
  for (const value of [true, false]) {
    const imported = validate(JSON.parse(JSON.stringify(profile(value))));
    assert.equal(policy.bulkEdit(imported, ["box"], "auto", "", false).devices.box.auto_update, value);
  }
  for (const value of [null, "false", 1, []])
    assert.throws(() => validate(profile(value)), /auto_update.*true.*false/);
});
test("read-only agent update opt-in warns before rollout and can be reverted", () => {
  const data = new FormData();
  data.set("mode", "read_only");
  const old = { groups: [], files: { shell: "test" } };
  assert.equal(policy.deviceFromForm(data, old).auto_update, false);
  data.set("auto_update", "on");
  const box = policy.deviceFromForm(data, old);
  assert.equal(box.mode, "read_only");
  assert.equal(box.auto_update, true);
  assert.deepEqual(box.files, old.files);
  const warning = policy.autoWarning({ groups: {}, devices: { box } });
  assert.match(warning, /box/);
  assert.match(warning, /canary.*flot/);
  data.delete("auto_update");
  assert.equal(policy.deviceFromForm(data, box).auto_update, false);
});
test("last agent report distinguishes protocol blocks, old agents and missing results", () => {
  for (const [update_status, message] of Object.entries({
    updated: /zaktualizowano/, failed: /nie powiodła/, blocked: /niezgodny protokół.*zablokowane/,
    waiting: /oczekuje/, current: /aktualny/,
  })) {
    const report = policy.agentReport({ agent_version: "0.7.1", update_status });
    assert.match(report, /v0\.7\.1/);
    assert.match(report, message);
  }
  for (const agent_version of ["0.6.99", "0.7.0", "0.7.1-rc.1"])
    assert.match(policy.agentReport({ agent_version }), /nie obsługuje.*ręcznie/);
  for (const agent_version of ["0.7.1", "0.10.0", "1.0.0", null])
    assert.match(policy.agentReport({ agent_version }), /brak wyniku/);
});
const profiles = {
  groups: { base: ["git"] },
  devices: { desktop: { groups: ["base"], files: { shell: "a\nb" } } },
};
test("rejects invalid file IDs and oversized UTF-8 files", () => {
  for (const files of [
    { "a.b": "x" },
    { file: "é".repeat(32769) },
    { file: "\0" },
  ])
    assert.throws(
      () => validate({ groups: {}, devices: { box: { groups: [], files } } }),
      /files/,
    );
});
test("checks package names across groups and device overrides", () => {
  validate({
    groups: { base: ["git", "aur:yay", "flatpak:org.app.Example"] },
    devices: {},
  });
  for (const pkg of ["-option", "aur:", "flatpak:a.b", "foo:bar", "apt:i386", "foo:bar:bad"]) {
    assert.throws(
      () => validate({ groups: { base: [pkg] }, devices: {} }),
      /pakiet/,
    );
    assert.throws(
      () =>
        validate({
          groups: {},
          devices: { desktop: { groups: [], exclude: [pkg] } },
        }),
      /pakiet/,
    );
  }
});
test("validates device references and file contents", () => {
  assert.deepEqual(validate(profiles), profiles);
  assert.throws(() => validate({ ...profiles, groups: {} }), /base/);
  assert.throws(
    () =>
      validate({
        groups: {},
        devices: { box: { groups: [], files: { file: 123 } } },
      }),
    /files/,
  );
  assert.throws(
    () => validate({ groups: {}, devices: { "../box": { groups: [] } } }),
    /device/i,
  );
});
test("mode is optional but must be a supported string when supplied", () => {
  const withMode = (mode) => ({ groups: {}, devices: { box: { groups: [], mode } } });
  for (const mode of ["manual", "auto", "read_only"])
    assert.equal(validate(withMode(mode)).devices.box.mode, mode);
  for (const mode of [null, "", "automatic", ["auto"], true])
    assert.throws(() => validate(withMode(mode)), /mode/);
});
test("publication checks the complete candidate revision, including restores", () => {
  assert.equal(policy.autoWarning(profiles), null);
  const devices = { ...profiles.devices, safe: { groups: [], mode: "manual" },
    alpha: { groups: [], mode: "auto" }, beta: { groups: [], mode: "auto" } };
  const warning = policy.autoWarning({ ...profiles, devices });
  assert.match(warning, /alpha, beta/);
  assert.doesNotMatch(warning, /safe|desktop/);
  assert.match(warning, /Arch Linux/);
  assert.match(warning, /Flathub Verified/);
  assert.match(warning, /server/);
  assert.match(warning, /AUR i pliki/);
});
test("starter groups are opt-in, editable copies and skip existing names", () => {
  const options = policy.availableTemplates(profiles.groups);
  assert.deepEqual(Object.keys(options), [
    "server", "desktop", "development", "devops", "networking", "media", "gaming",
  ]);
  const groups = policy.availableTemplates({});
  validate({ groups, devices: {} });
  assert.ok(groups.base.includes("git"));
  for (const list of Object.values(groups)) {
    assert.ok(list.length && list.every((pkg) => !pkg.includes(":")));
  }
  options.server.push("custom");
  assert.ok(!policy.availableTemplates({}).server.includes("custom"));
  assert.deepEqual(profiles.groups, { base: ["git"] });
});
test("manual apply uses the dashboard origin and a validated device ID", () => {
  const origin = "https://packmesh.k.stepien.ovh";
  assert.equal(policy.applyCommand(origin, "Hermes"),
    "packmesh-agent sync https://packmesh.k.stepien.ovh Hermes --apply");
  assert.equal(policy.applyCommand(origin, ""), null);
  assert.equal(policy.applyCommand(origin, "box; echo bad"), null);
});
test("new fleets start with editable groups; deleting a group is permanent", () => {
  const blank = { groups: {}, devices: {} };
  assert.deepEqual(policy.dashboardProfiles(0, blank).groups, policy.availableTemplates({}));
  assert.deepEqual(policy.dashboardProfiles(1, blank).groups, {});
});

test("bulk edits preserve files and unrelated profiles and never duplicate groups", () => {
  const original = structuredClone(profiles);
  original.devices.other = { groups: [], exclude: ["vim"] };
  original.devices.spare = { groups: [] };
  const names = ["desktop", "other"];
  const next = policy.bulkEdit(original, names, "manual", "base", false);
  assert.deepEqual(next.devices.desktop, { ...profiles.devices.desktop, mode: "manual" });
  assert.deepEqual(next.devices.other, { groups: ["base"], exclude: ["vim"], mode: "manual" });
  assert.deepEqual(next.devices.spare, original.devices.spare);
  assert.deepEqual(original.devices.other.groups, []);
  const removed = policy.bulkEdit(next, names, "", "base", true);
  assert.equal(removed.devices.other.mode, "manual");
  assert.deepEqual(removed.devices.desktop.groups, []);
  assert.throws(() => policy.bulkEdit(next, [], "auto", "", false));
  assert.throws(() => policy.bulkEdit(next, names, "", "unknown", false));
});
test("a projected inventory answers the new profile without claiming a new sync", () => {
  const profiles = {groups:{tools:["git", "vim"]},devices:{pc:{groups:["tools"]}}};
  const device = {name:"pc", paired:true, revision:1, missing:["vim"], projected:true};
  assert.deepEqual(policy.compare(profiles,[device],2).map(r=>r.states[0]),["missing","present"]);
  assert.equal(policy.current({...device, paired:false},2),false);
  assert.equal(policy.current({...device, projected:false},2),false);
});

test("pairing seeds matching groups but leaves final control to the admin", () => {
  const groups = { "host-work-1": ["git"], "distro-arch-linux": ["git", "vim"],
    "hardware-laptop": ["steam"], "hardware-unknown": [], "host-other": [], base: [] };
  const pc = { groups: [], include: ["mpv"], exclude: ["steam"] };
  const fleet = { groups, devices: { pc } };
  const report = { name: "pc", paired: true, system: { hostname: "WORK-1", os: "Arch Linux", kind: "laptop" } };
  const selected = policy.initialGroups(fleet, "pc", report);
  assert.deepEqual(selected, ["host-work-1", "distro-arch-linux", "hardware-laptop"]);
  assert.deepEqual(policy.initialGroups(fleet, "pc", { ...report, paired: false }), []);
  assert.deepEqual(policy.initialGroups(fleet, "pc", { ...report, system: { kind: "unknown" } }), []);
  pc.groups = selected;
  assert.deepEqual([...policy.managed(fleet, "pc")].sort(), ["git", "mpv", "vim"]);
  pc.groups = ["base"];
  assert.deepEqual(policy.initialGroups(fleet, "pc", report), ["base"]);
});

test("local dotfiles accept IDs, not content, paths or inline collisions", () => {
  const check = (local_files) => validate({ groups: {}, devices: { pc: { groups: [], files: { rc: "x" }, local_files } } });
  check(["prefs"]);
  for (const value of [{ prefs: "text" }, ["../prefs"], ["rc"]])
    assert.throws(() => check(value), /local_files/);
});
test("JSON validates native mappings and preserves them in drafts", () => {
  const mappings = { firefox: { debian: "firefox-esr", ubuntu: "browser:i386", arch: "aur:firefox-bin" } };
  const input = validate({ ...profiles, mappings, groups: { base: ["libc6:i386"] } });
  assert.deepEqual(policy.bulkEdit(input, ["desktop"], "manual", "", false).mappings, mappings);
  for (const bad of [null, [], { git: {} }, { "aur:test": {} }, { "libc6:i386": {} }, { git: [] }, { git: { other: "git" } },
    { git: { arch: "git:i386" } }, { git: { arch: "flatpak:org.app.Example" } },
    ...["aur:git", "flatpak:org.app.git", "Git", "g", "git:-", "git:ARM", "apt:amd64", "git:invalid", "git_2", null].map(debian => ({ git: { debian } }))])
    assert.throws(() => validate({ ...profiles, mappings: bad }), /mappings/);
});
test("APT warnings describe only applicable automation", () => {
  const data = { groups: {}, devices: { box: { groups: [], mode: "auto", auto_update: true } } };
  for (const platform of ["debian", "ubuntu"]) {
    const warning = policy.autoWarning(data, [{ name: "box", platform }]);
    assert.match(warning, /APT/);
    assert.doesNotMatch(warning, /core|pacman/);
  }
});
test("APT agents before 0.16.0 need one manual update", () => {
  const box = { platform: "debian", agent_version: "0.16.0" };
  assert.match(policy.agentReport({ ...box, agent_version: "0.15.9" }), /nie aktualizuje się sama/);
  assert.doesNotMatch(policy.agentReport(box), /nie aktualizuje się sama/);
  assert.match(policy.agentReport({ ...box, update_status: "blocked" }), /zablokowane/);
});
test("APT architecture suffixes are restricted and never treated as source prefixes", () => {
  for (const arch of ["amd64", "i386", "armhf", "arm64", "armel", "ppc64el", "s390x", "riscv64", "mipsel", "mips64el"]) {
    assert.ok(policy.aptName(`libc6:${arch}`));
    for (const reserved of ["apt", "aur", "flatpak"]) assert.ok(!policy.aptName(`${reserved}:${arch}`));
  }
  assert.ok(!policy.aptName("libc6:x86-64"));
});
test("native APT suffix matches inventory and exclusions", () => {
  const p = validate({"groups":{"g":["base","libc6:i386","git:amd64","ssh"]},"devices":{"pc":{"groups":["g"],"exclude":["git","openssh-client:amd64"]}},"mappings":{"base":{"debian":"libc6:amd64"},"ssh":{"debian":"openssh-client"}}});
  assert.deepEqual([...policy.managed(p, "pc", "debian")].sort(), ["libc6", "libc6:i386"]);
});

test("profile forms localize on render and check updates only for new devices", async ctx => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  ctx.after(() => server.close());
  globalThis.window = { location: { origin: "https://example.test" } };
  ctx.after(() => { delete globalThis.window; });
  const { ProfileForm, BulkForm } = await server.ssrLoadModule("/src/ProfileForm.tsx");
  const i18n = await server.ssrLoadModule("/src/i18n.ts");
  const render = (panel, report, component = ProfileForm) =>
    renderToStaticMarkup(createElement(component, { profiles, panel, report }));
  const panel = { kind: "device" };
  assert.match(render(panel), /Dodaj urządzenie/);
  i18n.setLanguage("en");
  const form = render(panel);
  assert.match(form, /Add device/);
  assert.match(form, /Automatically update the PackMesh agent/);
  const checked = /<input(?=[^>]*name="auto_update")(?=[^>]*checked)/;
  assert.match(form, checked);
  assert.doesNotMatch(render({ ...panel, name: "desktop" }), checked);
  assert.match(render(panel, { platform: "debian", agent_version: "0.15.0" }), /auto_update.*0\.16\.0 or later/);
  assert.doesNotMatch(render(panel, { platform: "debian", agent_version: "0.16.0" }), /0\.16\.0 or later/);
  assert.match(render({ kind: "group" }), /Group template/);
  assert.match(render({ kind: "json" }), /JSON editor/);
  assert.match(render(null, null, BulkForm), /Edit multiple devices/);
});
