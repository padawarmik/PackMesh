import assert from "node:assert/strict";
import test from "node:test";
import { draftChanges } from "../src/draft.ts";

const before = {
  groups: { base: ["git", "vim"], spare: ["jq"], server: ["flatpak:org.app.Example"] },
  devices: {
    auto: { groups: ["base"], mode: "auto" },
    manual: { groups: ["base"], mode: "manual" },
    win: { groups: ["base"], mode: "auto" },
  },
};
const reports = [
  { name: "auto", platform: "arch", missing: [] },
  { name: "manual", platform: "debian", missing: ["vim"] },
  { name: "win", platform: "windows", missing: [] },
];
const changes = edit => {
  const after = structuredClone(before);
  edit(after);
  return draftChanges(before, after, reports);
};

test("a group change lists its effect on every device", () => {
  const { devices, groups } = changes(d => { d.groups.base = ["git", "htop"]; });
  assert.deepEqual(devices.map(d => [d.name, d.installs, d.added, d.dropped]), [
    ["auto", ["htop"], [], ["vim"]],
    ["manual", [], ["htop"], ["vim"]],
  ], "Windows skips packages without an equivalent");
  assert.deepEqual(groups.map(g => g.name), ["base"]);
});

test("switching to automatic mode also shows what is already missing", () => {
  const [manual] = changes(d => { d.devices.manual.mode = "auto"; }).devices;
  assert.deepEqual([manual.name, manual.installs, manual.added, manual.waiting], ["manual", [], [], ["vim"]]);
  assert.match(manual.notes[0], /→/);
});

test("only packages that the agent can install are announced as automatic", () => {
  const add = (extra, include) => changes(d => { Object.assign(d.devices.auto, extra, { include }); }).devices[0];
  const all = ["aur:yay", "flatpak:org.app.Other", "htop"];
  assert.deepEqual([add({}, all).installs, add({}, all).added], [["flatpak:org.app.Other", "htop"], ["aur:yay"]]);
  assert.deepEqual(add({ exclude: ["flatpak"] }, all).installs, ["htop"]);
  assert.deepEqual(add({ groups: ["base", "server"] }, all).installs, ["htop"]);
});

test("joining the server group or a maintenance window is mentioned", () => {
  const [auto] = changes(d => { d.devices.auto.groups.push("server"); }).devices;
  assert.equal(auto.notes.length, 1);
  assert.match(auto.notes[0], /server.*Flatpak/);
  const window = { timezone: "UTC", days: ["sun"], start: "02:00", end: "04:00" };
  const old = { ...before, maintenance: { spare: window } };
  const next = structuredClone(old);
  next.devices.auto.groups.push("spare");
  assert.deepEqual(draftChanges(old, next, reports).devices[0].notes, ["okno serwisowe"]);
});

test("unblocking Flatpak shows the apps that were waiting for it", () => {
  const app = "flatpak:org.app.Example";
  const device = extra => ({ groups: { base: [] }, devices: { pc: { groups: [], mode: "auto", include: [app], ...extra } } });
  const report = [{ name: "pc", platform: "arch", missing: [app] }];
  assert.deepEqual(draftChanges(device({ exclude: ["flatpak"] }), device({}), report).devices[0].waiting, [app]);
  assert.deepEqual(draftChanges(device({}), device({}), report).devices, []);
});

test("excluded, unassigned and reordered packages change no device", () => {
  assert.deepEqual(changes(d => { d.groups.base.reverse(); }), { devices: [], groups: [], mappings: false });
  const spare = changes(d => { d.groups.spare = []; });
  assert.deepEqual([spare.devices, spare.groups.length], [[], 1]);
  const excluded = changes(d => { d.groups.base.push("htop"); d.devices.auto.exclude = ["htop"]; });
  assert.deepEqual(excluded.devices.map(d => d.name), ["manual"]);
});

test("new and deleted devices, mappings and files are visible", () => {
  const { devices, mappings } = changes(d => {
    delete d.devices.manual;
    d.devices.fresh = { groups: ["spare"], mode: "auto" };
    d.devices.auto.files = { rc: "x" };
    d.mappings = { git: { windows: "winget:Git.Git" } };
  });
  const by = Object.fromEntries(devices.map(d => [d.name, d]));
  assert.equal(by.manual.state, "deleted");
  assert.deepEqual(by.manual.dropped, []);
  assert.deepEqual([by.fresh.state, by.fresh.installs, by.fresh.unknown], ["new", ["jq"], true]);
  assert.match(by.auto.notes[0], /rc$/);
  assert.deepEqual([by.win.installs, by.win.unknown], [["winget:Git.Git"], false]);
  assert.equal(mappings, true);
});
