import assert from "node:assert/strict";
import test from "node:test";
import { draftChanges } from "../src/draft.ts";

const before = {
  groups: { base: ["git", "vim"], spare: ["jq"] },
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
  assert.deepEqual(devices.map(d => [d.name, d.added, d.dropped, d.auto]), [
    ["auto", ["htop"], ["vim"], true],
    ["manual", ["htop"], ["vim"], false],
  ], "Windows skips packages without an equivalent");
  assert.deepEqual(groups.map(g => g.name), ["base"]);
});

test("switching to automatic mode also shows what is already missing", () => {
  const [manual] = changes(d => { d.devices.manual.mode = "auto"; }).devices;
  assert.deepEqual([manual.name, manual.added, manual.waiting, manual.auto], ["manual", [], ["vim"], true]);
  assert.match(manual.notes[0], /→/);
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
  assert.deepEqual([by.fresh.state, by.fresh.added], ["new", ["jq"]]);
  assert.match(by.auto.notes[0], /rc$/);
  assert.deepEqual(by.win.added, ["winget:Git.Git"]);
  assert.equal(mappings, true);
});
