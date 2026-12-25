import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

test("the attention filter flags problems and leaves healthy devices out", async t => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  const { issues, needsAttention } = await server.ssrLoadModule("/src/Devices.tsx");
  const system = { os: "Arch Linux", kernel: "7.3", kind: "desktop", packages: 10, pending_updates: 0, vulnerable_packages: 0 };
  const healthy = {
    name: "box", platform: "arch", paired: true, connection: "online", last_seen: 100, revision: 3,
    agent_version: "0.12.0", reported_mode: "auto", update_status: "current", missing: [], operation: null, system,
  };
  const flagged = change => needsAttention({ ...healthy, ...change }, 3);
  assert.equal(flagged({}), false);
  assert.equal(flagged({ paired: false }), true);
  assert.equal(flagged({ connection: "offline" }), true);
  assert.equal(flagged({ missing: ["vim"] }), true);
  assert.equal(flagged({ revision: 2 }), true);
  assert.deepEqual(issues({ ...healthy, problems: 2 }, 3).map(i => i.href), ["#device/box/problems"]);
  assert.equal(flagged({ system: { ...system, vulnerable_packages: 1 } }), true);
  const apt = patches => ({ platform: "debian", system: { ...system, security: { source: "apt", status: "partial", patches } } });
  assert.equal(flagged(apt([])), false);
  assert.equal(flagged(apt([{ name: "libssl3t64", fixed: "3.5.4" }])), true);
  const found = issues({ ...healthy, name: "a/b", missing: ["vim"], system: { ...system, vulnerable_packages: 2 } }, 3);
  assert.deepEqual(found.map(i => [i.tone, i.href]), [["danger", "#security/a%2Fb"], ["amber", "#device/a%2Fb"]]);
});
