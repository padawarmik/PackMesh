import test from "node:test";
import assert from "node:assert/strict";
import { agentReport, autoWarning, compare, deviceFromForm, initialAutoUpdate, managed, validate } from "../src/profiles.ts";
import { compareInstalled, explicitSelection, stage } from "../src/inventory.ts";
import { rolloutBlock } from "../src/api.ts";

import { readFileSync } from "node:fs";
test("Windows scheduled polling stays inside the five-minute claim window", () => {
  const setup = readFileSync(new URL("../../packaging/windows/setup.ps1", import.meta.url), "utf8");
  assert.match(setup, /AddMinutes\(1\).*RepetitionInterval \(New-TimeSpan -Minutes 1\)/);
});
test("Chocolatey IDs are limited to 100 characters", () => {
  const profile = n => ({ ...profiles, mappings: { git: { windows: "choco:" + "a".repeat(n) } } });
  validate(profile(100));
  assert.throws(() => validate(profile(101)));
});
const profiles = {
  groups: { base: ["git", "vim", "aur:yay", "flatpak:org.app.Example", "choco:VLC", "winget:Git.Git"] },
  mappings: { git: { windows: "winget:Git.Git" }, vim: { windows: "choco:vim" } },
  devices: { box: { groups: ["base"], exclude: ["choco:vlc"] } },
};
test("Windows resolves only package manager IDs; Linux skips those IDs", () => {
  validate(profiles);
  assert.deepEqual([...managed(profiles, "box", "windows")], ["winget:Git.Git", "choco:vim"]);
  for (const os of ["arch", "debian", "ubuntu"])
    assert.deepEqual([...managed(profiles, "box", os)], ["git", "vim", ...(os === "arch" ? ["aur:yay"] : []), "flatpak:org.app.Example"]);
  for (const windows of ["git", "winget:", "choco:-arg", "registry:App", "winget:Foo Bar", "winget:a:b", "winget:App", "choco:a..b", "choco:a+", "choco:ALL", "choco:" + "a".repeat(256)])
    assert.throws(() => validate({ ...profiles, mappings: { git: { windows } } }));
});
test("Windows deduplicates, excludes and compares IDs ignoring case", () => {
  const box = { name: "box", platform: "windows", paired: true, revision: 1, missing: ["winget:GIT.git"] };
  const other = { ...box, name: "other", missing: [] };
  const devices = {
    box: { ...profiles.devices.box, include: ["winget:git.git"], exclude: ["choco:VLC", "choco:VIM"] },
    other: { groups: [], include: ["winget:git.git"] },
  };
  assert.deepEqual(compare({ ...profiles, devices }, [box, other], 1), [
    { name: "winget:Git.Git", groups: ["base"], states: ["missing", "present"] },
  ]);
});
test("inventory separates Windows sources and excludes registry entries from publishing", () => {
  const items = ["winget", "choco", "registry"].map(source => ({ source, name: "My.App", version: "1", dependency: false }));
  const peer = items.map(item => ({ ...item, name: "my.app" }));
  const rows = compareInstalled(items, peer);
  assert.deepEqual(rows.map(row => row.difference), ["same", "same", "same"]);
  const selected = explicitSelection(items, peer);
  assert.deepEqual([...selected.keys()], rows.filter(row => row.item.source !== "registry").map(row => row.key));
  const target = { kind: "group", name: "base" };
  const devices = [{ name: "box", platform: "windows" }];
  const staged = stage(profiles, target, [...selected.values()], false, devices);
  assert.deepEqual(staged.added, ["winget:My.App", "choco:My.App"]);
  assert.throws(() => stage(profiles, target, [items[2]], false));
  assert.throws(() => stage(staged.draft, target, [peer[0]], false, devices));
  assert.throws(() => stage(profiles, { kind: "device", name: "box" }, [{ ...items[1], name: "VLC" }], false, devices));
});
test("Windows updates its agent but cannot opt into Linux rollouts", () => {
  const box = { name: "box", platform: "windows", paired: true, maintenance: { starts: 1, ends: 100 } };
  const profile = { groups: [], mode: "auto", auto_update: true };
  const fleet = { groups: {}, devices: { box: profile } };
  assert.match(rolloutBlock(box, fleet, 10) ?? "", /Windows/);
  assert.equal(initialAutoUpdate(profile, box.platform), true);
  assert.equal(initialAutoUpdate({ groups: [] }, box.platform), false, "existing devices stay opted out");
  assert.match(agentReport({ ...box, agent_version: "0.13.0" }), /okna parowania/);
  assert.match(agentReport({ ...box, agent_version: "0.13.1", update_status: "waiting" }), /oczekuje/);
  const data = new FormData();
  data.set("auto_update", "on");
  assert.equal(deviceFromForm(data, profile, box.platform).auto_update, true);
  const warning = autoWarning(fleet, [box]);
  assert.match(warning, /Windows/);
  assert.doesNotMatch(warning, /pacman|APT/);
  assert.match(warning, /canary/);
});
