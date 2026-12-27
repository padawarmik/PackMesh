import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { api } from "../src/api.ts";
import * as inventory from "../src/inventory.ts";

const item = { name: "bat", source: "pacman", version: "1:2-3", dependency: false };

test("removal posts just the exact installed identity and returns the operation number", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(42));
  assert.equal(await api().remove("lab/1", { ...item, update: "4" }), 42);
  assert.equal(fetch.mock.callCount(), 1);
  const [path, options] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/v1/admin/devices/lab%2F1/remove");
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), { name: "bat", source: "pacman", version: "1:2-3" });
});
const device = { name: "lab", platform: "arch", paired: true, removal_supported: true,
  reported_mode: "auto", connection: "online", last_seen: 100, revision: 3 };
const profile = { groups: [], mode: "auto" };
const fleet = { admin: true, devices: [device], revision: 3,
  profiles: { groups: {}, devices: { lab: profile } } };
function allowed(d = {}, p = profile, overrides = {}, seen = 100) {
  return inventory.removalFilter({ ...fleet, devices: [{ ...device, ...d }],
    profiles: { groups: {}, devices: { lab: p } }, ...overrides }, "lab", seen);
}
test("APT packages marked as dependencies need agent 0.21.0, and a reason explains each block", () => {
  const lib = { ...item, source: "apt", dependency: true };
  assert.ok(!allowed({ platform: "debian", agent_version: "0.20.0" })(lib));
  assert.ok(allowed({ platform: "debian", agent_version: "0.21.0" })(lib));
  assert.ok(!allowed({ platform: "debian", agent_version: "0.21.0" })({ ...lib, name: "systemd" }));
  assert.ok(!allowed({ agent_version: "0.21.0" })({ ...lib, source: "pacman" }));
  const block = (d, p = profile) => inventory.removalBlock({ ...fleet, devices: [{ ...device, ...d }],
    profiles: { groups: {}, devices: { lab: p } } }, "lab", 100);
  assert.equal(block({}).all, undefined);
  assert.equal(block({}).item(item), undefined);
  assert.match(block({}, { ...profile, mode: "manual" }).all, /automatycznym/);
  assert.match(block({ removal_supported: false }).all, /wersję/);
  assert.match(block({}).item({ ...item, name: "cryptsetup-initramfs" }), /systemowi/);
  assert.match(block({ platform: "windows" }).item({ ...item, name: "A.B+.x64", source: "winget" }), /ze znakiem/);
  assert.match(block({}, { ...profile, include: ["bat"] }).item(item), /profilu/);
  assert.match(block({ platform: "windows", agent_version: "0.20.0" }).item({ ...item, name: "A.B", source: "winget" }), /0\.21\.0/);
});
test("Windows only offers manager-backed, reported and unambiguous IDs", () => {
  const can = allowed({ platform: "windows" }, { ...profile, include: ["choco:git.git"] });
  const app = { ...item, name: "Vendor.App", version: "1.2", source: "winget", removable: true };
  assert.ok(can(app));
  assert.ok(can({ ...app, source: "choco", name: "vlc" }));
  for (const change of [{ removable: undefined }, { source: "registry" }, { name: "Git.Git" },
    { name: "Vendor.Tool+" }, { version: "1, 2" }, { version: "Unknown" }, { name: "Microsoft.DesktopAppInstaller" }])
    assert.ok(!can({ ...app, ...change }));
});

test("only current, idle, paired and capable Auto devices allow admin removals", () => {
  assert.ok(allowed()(item));
  for (const change of [{ paired: false }, { removal_supported: false }, { removal_supported: undefined },
    { connection: "offline" }, { revision: 1 }, { platform: "windows" }, { last_seen: null },
    { operation: { result: "running", finished_at: null } }]) assert.ok(!allowed(change)(item));
  for (const mode of ["manual", "read_only", undefined]) assert.ok(!allowed({}, { ...profile, mode })(item));
  assert.ok(!allowed({}, profile, { admin: false })(item));
  assert.ok(!allowed({}, profile, {}, 99)(item));
});
test("only explicit supported packages outside the desired set and essentials can be removed", () => {
  const canRemove = allowed();
  for (const source of ["foreign", "pacman", "flatpak", "apt"]) assert.ok(canRemove({ ...item, source }));
  for (const source of ["winget", "choco", "registry", "other"]) assert.ok(!canRemove({ ...item, source }));
  for (const name of ["packmesh-agent", "linux-lts", "base", "pacman", "glibc", "systemd", "sudo", "apt", "libc6:amd64", "dpkg", "polkit", "util-linux", "archlinux-keyring", "systemd-sysv"])
    assert.ok(!canRemove({ ...item, name }), name);
  assert.ok(!canRemove({ ...item, dependency: true }));
  const profiles = { groups: { base: ["reader", "aur:custom", "flatpak:org.app.App"] },
    devices: { lab: { ...profile, groups: ["base"], include: ["editor"] } },
    mappings: { reader: { arch: "bat", debian: "batcat" } } };
  const check = allowed({}, profile, { profiles });
  assert.ok(!check(item));
  assert.ok(!check({ ...item, name: "custom", source: "foreign" }));
  assert.ok(!check({ ...item, name: "editor" }));
  assert.ok(!check({ ...item, name: "org.app.App", source: "flatpak" }));
  assert.ok(!allowed({ platform: "debian" }, profile, { profiles })({ ...item, name: "batcat:amd64", source: "apt" }));
  profiles.devices.lab.exclude = ["reader"];
  assert.ok(allowed({}, profile, { profiles })(item));
});
test("a projected profile is not a reported Auto revision and empty versions cannot be pinned", () => {
  assert.ok(!allowed({ revision: 1, projected: true })(item));
  assert.ok(!allowed({ reported_mode: "manual" })(item));
  assert.ok(!allowed({ reported_mode: null })(item));
  assert.ok(!allowed()({ ...item, version: "" }));
});
test("the dashboard and Rust protect the same system packages", () => {
  const rust = readFileSync(new URL("../../src/protected.rs", import.meta.url), "utf8");
  const list = name => {
    const [, body] = rust.match(new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`));
    return [...body.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  };
  assert.ok(list("NAMES").length > 30);
  assert.deepEqual(inventory.protectedNames, list("NAMES"));
  assert.deepEqual(inventory.protectedPrefixes, list("PREFIXES"));
  assert.deepEqual(inventory.protectedSuffixes, list("SUFFIXES"));
});
