import test from "node:test";
import assert from "node:assert/strict";
import { lineDiff } from "../src/line-diff.ts";
import { draftChanges } from "../src/draft.ts";
import { assignedConfigs, removeDevice, removeGroup, setConfig, validate } from "../src/profiles.ts";

const base = () => ({
  groups: { desk: [], lab: [] }, devices: { a: { groups: ["desk"] }, b: { groups: [] }, c: { groups: ["lab"] } },
  configs: { kitty: { files: { "kitty.conf": "x" }, groups: ["desk"], devices: ["b"] } },
});

test("configs follow groups and devices, and lose deleted ones", () => {
  const names = (p, id) => assignedConfigs(p, id).map(([app]) => app);
  const p = validate(base());
  assert.deepEqual(["a", "b", "c"].map(id => names(p, id)), [["kitty"], ["kitty"], []]);
  assert.deepEqual(validate(removeGroup(p, "desk")).configs.kitty.groups, []);
  assert.deepEqual(validate(removeDevice(p, "b")).configs.kitty.devices, []);
  assert.deepEqual(p, base(), "the published profiles are not modified");
  assert.ok(!("configs" in setConfig(p, "kitty")), "older servers reject an empty field");
});

test("a changed config is listed for every device that gets it", () => {
  const next = base();
  next.configs.kitty.files["kitty.conf"] = "y";
  const { devices } = draftChanges(base(), next, []);
  assert.deepEqual(devices.map(d => [d.name, d.notes]), [["a", ["konfiguracje: kitty"]], ["b", ["konfiguracje: kitty"]]]);
});

test("automatic publishing is listed for devices in automatic mode", () => {
  const before = base(), next = base();
  before.devices.b.mode = next.devices.b.mode = "auto";
  next.configs.kitty.auto_publish = true;
  assert.deepEqual(draftChanges(before, validate(next), []).devices.map(d => [d.name, d.notes]), [["b", ["automatyczne publikowanie konfiguracji: kitty"]]]);
});

test("unsafe or unknown config fields are refused", () => {
  const config = (app, change) => ({ ...base(), configs: { [app]: { files: { a: "x" }, ...change } } });
  validate(config("kitty", {}));
  for (const [app, change] of [["packmesh", {}], ["../x", {}], ["kitty", { typo: 1 }], ["kitty", { groups: ["no"] }], ["kitty", { devices: ["no"] }], ["kitty", { auto_publish: "yes" }],
    ...["../a", "/a", "a//b", "a\\b", "a\nb", "themes/local.conf"].map(path => ["kitty", { files: { [path]: "x" } }]),
    ["kitty", { files: { a: "x", "a/b": "x" } }], ["kitty", { files: {} }], ["kitty", { files: { a: "ż".repeat(40000) } }]])
    assert.throws(() => validate(config(app, change)), `${app} ${JSON.stringify(change).slice(0, 60)}`);
});

test("the diff shows changed lines with their surroundings", () => {
  const show = (a, b) => lineDiff(a, b).map(l => "skipped" in l ? `~${l.skipped}` : l.sign + l.text);
  assert.deepEqual(show("", "a\nb"), ["+a", "+b"]);
  assert.deepEqual(show("a\nb\nc", "a\nx\nc"), [" a", "-b", "+x", " c"]);
  assert.deepEqual(show("a\nb\nc\nd", "b\nc\ne\nd"), ["-a", " b", " c", "+e", " d"]);
  const long = Array.from({ length: 20 }, (_, i) => `${i}`);
  assert.deepEqual(show(long.join("\n"), long.with(10, "x").join("\n")),
    ["~7", " 7", " 8", " 9", "-10", "+x", " 11", " 12", " 13", "~6"]);
  const big = n => Array.from({ length: 3000 }, (_, i) => `${n}${i}`).join("\n");
  assert.equal(lineDiff(big("a"), big("b")).length, 6000);
});
