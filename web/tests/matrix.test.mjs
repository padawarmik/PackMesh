import test from "node:test";
import assert from "node:assert/strict";
import { devicePackages, matrixRows } from "../src/matrix.ts";

const profiles = {
  groups: { base: ["git", "curl"], dev: ["git", "vim"] },
  mappings: { git: { windows: "winget:Git.Git" } },
  devices: {
    a: { groups: ["base", "dev"], exclude: ["curl"] },
    b: { groups: ["base"], include: ["docker"] },
    c: { groups: ["dev"] },
  },
};
const a = { name: "a", paired: true, revision: 1, projected: true, missing: ["git", "vim"], last_seen: 100 };
const b = { ...a, name: "b", projected: false, missing: [] };
const c = { ...a, name: "c", platform: "windows", revision: 2, projected: false, missing: ["winget:git.git"] };
const fleet = { profiles, revision: 2, devices: [a, b, c] };

test("inspector and matrix use resolved profiles and the last usable report", () => {
  assert.deepEqual([...devicePackages(fleet, a)], [["git", "missing"], ["vim", "missing"]]);
  assert.equal(devicePackages(fleet, c).get("winget:Git.Git"), "missing");
  const rows = matrixRows(fleet, [a, b, c]);
  assert.deepEqual(rows.find(r => r.name === "git").states, ["missing", "unknown", "outside"]);
  assert.deepEqual(rows.find(r => r.name === "curl").states, ["outside", "unknown", "outside"]);
  assert.deepEqual(rows.filter(r => r.groups.includes("dev")).map(r => r.name), ["git", "vim", "winget:Git.Git"]);
  assert.equal(devicePackages(fleet, { ...b, revision: 2, last_seen: null }).get("git"), "unknown");
});
