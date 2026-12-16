import test from "node:test";
import assert from "node:assert/strict";
import * as policy from "../src/profiles.ts";
import { validate } from "../src/profiles.ts";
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
  for (const pkg of ["-option", "aur:", "flatpak:a.b", "foo:bar"]) {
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
