import test from "node:test";
import assert from "node:assert/strict";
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
      /package/,
    );
    assert.throws(
      () =>
        validate({
          groups: {},
          devices: { desktop: { groups: [], exclude: [pkg] } },
        }),
      /package/,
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
