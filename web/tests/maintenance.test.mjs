import test from "node:test";
import assert from "node:assert/strict";
import { api, rolloutPlan } from "../src/api.ts";
import { setGroup, removeGroup, validate } from "../src/profiles.ts";

const window = { timezone: "Europe/Warsaw", days: ["sun"], start: "02:00", end: "04:00" };
const profiles = { groups: { prod: ["git"], lab: [] }, maintenance: { prod: window }, devices: { a: { groups: ["prod"], mode: "auto" } } };
function form(values, days = []) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  for (const day of days) data.append("days", day);
  return data;
}
const fields = { packages: "git vim", timezone: "UTC", start: "23:00", end: "01:00" };

test("group maintenance requires a known group, days and distinct 24-hour times", () => {
  assert.deepEqual(validate(profiles), profiles);
  for (const bad of [{ days: [] }, { days: ["sunday"] }, { days: "sun" }, { start: "2:00" }, { start: "24:00" },
    { start: "04:00" }, { timezone: "" }, { extra: 1 }])
    assert.throws(() => validate({ ...profiles, maintenance: { prod: { ...window, ...bad } } }), /maintenance\.prod/, JSON.stringify(bad));
  assert.throws(() => validate({ ...profiles, maintenance: { typo: window } }), /maintenance\.typo/);
  assert.throws(() => validate({ ...profiles, maintenance: [] }), /maintenance/);
});

test("the group form sets, replaces and clears only its own window", () => {
  const added = setGroup(profiles, "lab", form(fields, ["mon", "tue"]));
  assert.deepEqual(added.maintenance, { prod: window, lab: { timezone: "UTC", days: ["mon", "tue"], start: "23:00", end: "01:00" } });
  assert.deepEqual(added.groups.lab, ["git", "vim"]);
  assert.deepEqual(profiles.groups.lab, []);
  // An empty field would stop an older server from reading the profile.
  assert.equal("maintenance" in setGroup(profiles, "prod", form(fields)), false);
});

test("deleting a group removes its window and memberships", () => {
  const next = validate(removeGroup(profiles, "prod"));
  assert.deepEqual(next, { groups: { lab: [] }, devices: { a: { groups: [], mode: "auto" } } });
});

test("rollouts outside the next group window are rejected before submission", async (t) => {
  const key = "ab".repeat(32);
  const host = { name: "a", paired: true, maintenance: { device: "a", public_key: key }, next_window: [100, 200] };
  const fleet = { rollout_key: key, devices: [host], profiles };
  assert.deepEqual(rolloutPlan(fleet, ["a"], 10, { starts: 50, ends: 150 }), { devices: ["a"], starts: 50, ends: 150 });
  assert.throws(() => rolloutPlan(fleet, ["a"], 10, { starts: 50, ends: 100 }), /a: .*okn/i);
  host.next_window = null;
  assert.throws(() => rolloutPlan(fleet, ["a"], 10), /a: .*wspólnego/i);
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 412 }));
  await assert.rejects(api().schedule({ starts: 1, ends: 2, devices: ["a"] }), /okn.* grup/i);
});

test("package changes page backwards through the admin API", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  await api().changes("a b");
  await api().changes("a b", 7);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [
    "/v1/admin/devices/a%20b/changes", "/v1/admin/devices/a%20b/changes?before=7"]);
});
