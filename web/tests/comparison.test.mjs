import { test } from "node:test";
import assert from "node:assert/strict";
import * as model from "../src/profiles.ts";
const profiles = {
  groups: {
    base: ["git", "vim", "git"],
    more: ["vim", "aur:yay"],
    unused: ["git"],
  },
  devices: {
    a: {
      groups: ["base", "more"],
      include: ["extra", "git"],
      exclude: ["aur:yay"],
    },
    b: { groups: ["base"], exclude: ["vim"] },
  },
};
const a = {
    name: "a",
    paired: true,
    revision: 7,
    last_seen: 100,
    missing: ["git"],
  },
  b = { ...a, name: "b", missing: [] };
test("comparison deduplicates managed packages and reflects assigned groups, overrides and reports", () => {
  const rows = model.compare(profiles, [a, b], 7);
  assert.deepEqual(rows, [
    { name: "git", groups: ["base"], states: ["missing", "present"] },
    { name: "extra", groups: [], states: ["present", "outside"] },
    { name: "vim", groups: ["base", "more"], states: ["present", "outside"] },
  ]);
});
test("obsolete, absent and unpaired reports never imply installation or absence", () => {
  for (const report of [
    { revision: 6 },
    { revision: null },
    { paired: false },
  ]) {
    const rows = model.compare(profiles, [{ ...a, ...report }, b], 7);
    assert.deepEqual(rows.find((r) => r.name === "git").states, [
      "unknown",
      "present",
    ]);
    assert.deepEqual(rows.find((r) => r.name === "vim").states, [
      "unknown",
      "outside",
    ]);
  }
});
