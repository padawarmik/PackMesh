import test from "node:test";
import assert from "node:assert/strict";
import * as inventory from "../src/inventory.ts";
const git = { name: "git", version: "1", source: "pacman", dependency: false };
const local = { ...git, name: "local", source: "foreign", dependency: true };
const app = { ...git, name: "org.test.App", source: "flatpak" };
test("compare the installed union by source and name, preserving unknown vs absent", () => {
  const rows = inventory.compareInstalled(
    [git, local],
    [{ ...git, version: "2" }, app, { ...local, source: "pacman" }],
  );
  assert.equal(rows.length, 3);
  assert.equal(inventory.compareInstalled([git], [{ ...git, dependency: true }])[0].difference, "dependency");
  assert.equal(rows[0].difference, "version");
  assert.equal(rows[0].right.version, "2");
  assert.equal(rows.find((r) => r.left === local).right.source, "pacman");
  assert.equal(rows.find((r) => r.left === local).difference, "source");
  assert.equal(
    inventory.compareInstalled([git], null)[0].difference,
    "unknown",
  );
  assert.equal(inventory.compareInstalled([git], [])[0].difference, "absent");
  assert.equal(
    inventory.compareInstalled(null, [git])[0].difference,
    "unknown",
  );
  assert.equal(inventory.compareInstalled([git], [git])[0].difference, "same");
  const newer = { ...git, version: "2" };
  assert.equal(inventory.compareInstalled([git], [newer], true)[0].difference, "same");
  assert.equal(inventory.compareInstalled([git], [{ ...newer, source: "foreign" }], true)[0].difference, "source");
  assert.equal(inventory.compareInstalled([git], [], true)[0].difference, "absent");
});
const profiles = {
  groups: { base: ["git"] },
  devices: {
    desk: {
      groups: ["base"],
      files: { dot: "keep" },
      include: ["vim"],
      exclude: ["blocked"],
    },
  },
};
test("stage unique package identifiers only, requiring explicit foreign mapping", () => {
  const target = { kind: "device", name: "desk" };
  const items = [git, local, app, app];
  assert.throws(() => inventory.stage(profiles, target, items, false), /AUR/);
  const result = inventory.stage(profiles, target, items, true);
  assert.deepEqual(result.draft.devices.desk, {
    ...profiles.devices.desk,
    include: ["vim", "git", "aur:local", "flatpak:org.test.App"],
  });
  assert.deepEqual(profiles.devices.desk.include, ["vim"]);
  assert.throws(
    () =>
      inventory.stage(profiles, target, [{ ...git, name: "blocked" }], false),
    /wyklucz/i,
  );
  assert.throws(() =>
    inventory.stage(profiles, target, [{ ...git, name: "aur:local" }], false),
  );
});
test("group review preserves exclusions, shows exceptions and never replaces an existing group", () => {
  const target = { kind: "group", name: "base" };
  const result = inventory.stage(
    profiles,
    target,
    [git, app, { ...git, name: "blocked" }],
    false,
  );
  assert.deepEqual(result.added, ["flatpak:org.test.App", "blocked"]);
  assert.deepEqual(result.draft.groups.base, ["git", ...result.added]);
  assert.deepEqual(result.draft.devices, profiles.devices);
  assert.deepEqual(result.exceptions, ["desk: blocked"]);
  assert.throws(() => inventory.stage(profiles, target, [git], false));
  assert.throws(() =>
    inventory.stage(profiles, { kind: "new", name: "base" }, [app], false),
  );
  const created = inventory.stage(
    profiles,
    { kind: "new", name: "tools" },
    [git],
    false,
  );
  assert.deepEqual(created.draft.groups.tools, ["git"]);
  assert.deepEqual(created.draft.devices, profiles.devices);
});

test("explicit import skips dependencies and group suggestions require matching sources", () => {
  const foreign = { ...local, dependency: false };
  const installed = [git, foreign, app, { ...local, name: "dependency" }];
  const items = [...inventory.explicitSelection(installed).values()];
  assert.deepEqual(items, [git, foreign, app]);
  const target = { kind: "device", name: "desk" };
  assert.throws(() => inventory.stage(profiles, target, items, false), /AUR/);
  const draft = inventory.stage(profiles, target, items, true).draft;
  assert.deepEqual(draft.devices.desk.include, ["vim", "git", "aur:local", "flatpak:org.test.App"]);
  const peer = [{ ...git, version: "2" }, { ...app, dependency: true }, { ...foreign, source: "pacman" }];
  assert.deepEqual([...inventory.explicitSelection(installed, peer).values()], [git]);
});
test("APT imports use native names, retain multiarch and respect mapped exclusions", () => {
  const apt = { ...git, source: "apt", update: "2" };
  const lib = { ...apt, name: "libc6:i386", dependency: true };
  assert.deepEqual([...inventory.explicitSelection([apt, lib]).keys()], ["git"]);
  const target = { kind: "device", name: "desk" };
  const mappings = { git: { ubuntu: "blocked", debian: "git-core" } };
  const staged = platform => inventory.stage({ ...profiles, mappings }, target, [apt, lib], false, [{name:"desk", platform}]);
  assert.deepEqual(staged("debian").draft.devices.desk.include, ["vim", "git", "libc6:i386"]);
  assert.deepEqual(staged("debian").draft.mappings, mappings);
  assert.deepEqual(staged("debian").changes, ["desk: git → git-core"]);
  assert.throws(() => staged("ubuntu"), /blocked/);
  for (const name of ["Git", "aur:yay", "lib:-", "git:bad:arch"])
    assert.throws(() => inventory.stage(profiles, target, [{ ...apt, name }], false));
});
test("source and dependency filters match the same side of an installed comparison", () => {
  const apt = { ...git, source: "apt", dependency: true, update: "2" };
  const [row] = inventory.compareInstalled([git], [apt]);
  assert.equal(row.difference, "source");
  assert.equal(row.right.update, "2");
  assert.ok(inventory.matchesFilter(row, "apt", "dependency"));
  assert.ok(!inventory.matchesFilter(row, "apt", "direct"));
});
