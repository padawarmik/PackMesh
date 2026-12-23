import test from "node:test";
import assert from "node:assert/strict";
import { checksEnabled, deviceFromForm, followsChecks, removeGroup, setGroup, validate } from "../src/profiles.ts";

const profiles = { groups: { prod: ["git"], lab: [] }, security_checks: ["prod"], devices: {
  member: { groups: ["prod", "lab"] }, other: { groups: ["lab"] },
  off: { groups: ["prod"], security_checks: false }, on: { groups: [], security_checks: true } } };
function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("a device setting overrides its groups", () => {
  assert.deepEqual(validate(profiles), profiles);
  assert.deepEqual(Object.keys(profiles.devices).map(name => checksEnabled(profiles, name)), [true, false, false, true]);
  assert.equal(checksEnabled({ groups: {}, devices: { box: { groups: [] } } }, "box"), false);
  for (const bad of ["prod", ["typo"], { prod: true }, null])
    assert.throws(() => validate({ ...profiles, security_checks: bad }), /security_checks/);
  for (const bad of [null, "on", 1])
    assert.throws(() => validate({ ...profiles, devices: { box: { groups: [], security_checks: bad } } }), /box: .*security_checks/);
});

test("the group form changes only its own setting and omits an empty field", () => {
  assert.deepEqual(setGroup(profiles, "lab", form({ security_checks: "on" })).security_checks, ["prod", "lab"]);
  assert.deepEqual(setGroup(profiles, "prod", form({ security_checks: "on" })).security_checks, ["prod"]);
  // Servers before 0.13.1 reject the field, even when empty.
  assert.equal("security_checks" in setGroup(profiles, "prod", form({})), false);
  assert.equal("security_checks" in validate(removeGroup(profiles, "prod")), false);
});

test("the device form sets, clears or keeps the override", () => {
  const save = (values, device) => deviceFromForm(form({ mode: "auto", ...values }), device);
  assert.equal(save({ security_checks: "on" }).security_checks, true);
  assert.equal(save({ security_checks: "off" }, profiles.devices.on).security_checks, false);
  assert.equal("security_checks" in save({ security_checks: "" }, profiles.devices.on), false);
  assert.equal(save({}, profiles.devices.off).security_checks, false, "a Windows form keeps it");
});

test("only agents from 0.13.1 follow the dashboard", () => {
  for (const version of ["0.13.1", "v0.13.2", "0.14.0", "1.0.0"]) assert.equal(followsChecks(version), true, version);
  for (const version of ["0.13.0", "0.9.5", "", null, undefined]) assert.equal(followsChecks(version), false, String(version));
});
