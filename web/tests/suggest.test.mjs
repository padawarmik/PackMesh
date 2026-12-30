import test from "node:test";
import assert from "node:assert/strict";
import { commonPackages, groupDraft, suggestGroups } from "../src/suggest.ts";
import { validate } from "../src/profiles.ts";

const item = (name, source = "pacman", more = {}) => ({ name, source, version: "1", dependency: false, ...more });
const names = groups => Object.fromEntries([...groups].map(([id, items]) => [id, items.map(p => p.name)]));

test("suggestions prefer the fleet's own groups, then known package names", () => {
  const items = [item("steam"), item("visual-studio-code-bin", "foreign"), item("special"), item("mystery"),
    item("org.videolan.VLC", "flatpak"), item("Git.Git", "winget"), item("k9s")];
  const { groups, rest } = suggestGroups(items, { groups: { mine: ["special", "k9s"], gaming: [] }, devices: {} });
  assert.deepEqual(names(groups), { mine: ["special", "k9s"], gaming: ["steam"],
    development: ["visual-studio-code-bin"], media: ["org.videolan.VLC"], base: ["Git.Git"] });
  assert.deepEqual(rest.map(p => p.name), ["mystery"]);
  // Names that JavaScript objects inherit are not packages.
  assert.equal(suggestGroups([item("constructor")], { groups: {}, devices: {} }).rest.length, 1);
});

const profiles = {
  groups: { gaming: ["lutris"], base: ["git"] },
  devices: { desk: { groups: ["base"], exclude: ["blocked"] }, other: { groups: ["gaming"] }, win: { groups: ["gaming"] } },
};
const devices = [{ name: "desk", platform: "arch" }, { name: "other", platform: "arch" }, { name: "win", platform: "windows" }];

test("inventory entries that cannot be installed by name are left out", () => {
  const odd = [item("Microsoft.VCRedist.2015+.x64", "winget"), item("Some Program", "registry"), item("Git.Git", "winget")];
  const { groups, rest } = suggestGroups(odd, { groups: {}, devices: {} });
  assert.deepEqual(names(groups), { base: ["Git.Git"] });
  assert.deepEqual(rest, []);
  assert.deepEqual(commonPackages([odd, odd], 2).map(p => p.name), ["Git.Git"]);
});

test("a computer is not proposed for the server group, which changes how it is managed", () => {
  const items = [item("btop"), item("htop")];
  const fleet = { groups: { server: ["htop"] }, devices: { pc: { groups: [] }, box: { groups: ["server"] } } };
  assert.deepEqual(names(suggestGroups(items, fleet, "pc").groups), { tools: ["btop", "htop"] });
  assert.deepEqual(names(suggestGroups(items, fleet, "box").groups), { server: ["btop", "htop"] });
  const both = { ...fleet, groups: { server: ["htop"], work: ["htop"] } };
  assert.deepEqual(names(suggestGroups([item("htop")], both, "pc").groups), { work: ["htop"] });
});

test("one draft extends groups, creates new ones and assigns them", () => {
  const picks = new Map([["gaming", [item("steam")]], ["base", [item("git")]], ["tools", [item("paru", "foreign"), item("blocked")]]]);
  assert.throws(() => groupDraft(profiles, picks, ["desk"], false, devices), /AUR/);
  const { draft, added } = groupDraft(profiles, picks, ["desk"], true, devices);
  validate(draft);
  assert.deepEqual(draft.groups, { gaming: ["lutris", "steam"], base: ["git"], tools: ["aur:paru", "blocked"] });
  assert.deepEqual(draft.devices.desk, { groups: ["base", "gaming", "tools"], exclude: ["blocked"] });
  assert.deepEqual(added, [["gaming", ["steam"]], ["tools", ["aur:paru", "blocked"]]]);
  assert.deepEqual(profiles.groups.gaming, ["lutris"], "the published profile is not modified");
  assert.deepEqual(groupDraft(profiles, picks, [], true, devices).draft.devices, profiles.devices);
});

test("a draft without any change or without a group name is refused", () => {
  assert.throws(() => groupDraft(profiles, new Map([["base", [item("git")]]]), ["desk"], false, devices));
  assert.throws(() => groupDraft(profiles, new Map([[" ", [item("vim")]]]), [], false, devices));
  assert.throws(() => groupDraft(profiles, new Map(), [], false, devices));
});

test("common packages count devices with an explicit installation from the same source", () => {
  const a = [item("git"), item("vim"), item("lib", "pacman", { dependency: true }), item("local", "foreign")];
  const b = [item("git"), item("vim", "pacman", { dependency: true }), item("lib"), item("local")];
  const c = [item("git"), item("vim"), item("App", "registry")];
  assert.deepEqual(commonPackages([a, b, c], 3).map(p => p.name), ["git"]);
  assert.deepEqual(commonPackages([a, b, c], 2).map(p => p.name), ["git", "vim"]);
  assert.equal(commonPackages([a, b, c], 1).length, 5);
});
