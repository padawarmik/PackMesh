import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { outdatedAgent, outdatedAgentNote } from "../src/profiles.ts";

const system = { os: "Arch Linux", kernel: "7.3", kind: "desktop", packages: 10, pending_updates: 0, vulnerable_packages: 14 };
const device = {
  name: "box", platform: "arch", paired: true, connection: "online", last_seen: 100, revision: 3,
  agent_version: "0.14.0", reported_mode: "auto", update_status: "current", missing: [], operation: null, system,
};

test("only a known older version counts as outdated", () => {
  for (const version of ["0.12.0", "v0.13.9", "0.14.0"]) assert.equal(outdatedAgent(version, "0.14.1"), true, version);
  for (const version of ["0.14.1", "0.15.0", "1.0.0", "", "dev", null, undefined])
    assert.equal(outdatedAgent(version, "0.14.1"), false, String(version));
  const note = platform => outdatedAgentNote({ agent_version: "0.12.0", platform }, "0.14.0");
  assert.match(note("arch"), /v0\.14\.0.*automatycznie/);
  for (const platform of ["debian", "ubuntu", "windows"]) assert.doesNotMatch(note(platform), /automatycznie/);
  assert.match(outdatedAgentNote({ agent_version: "0.16.0", platform: "ubuntu" }, "0.17.0"), /automatycznie/);
  assert.equal(outdatedAgentNote(device, "0.14.0"), null);
});

test("offline devices, empty profiles, counts and canary results say what is known", async t => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  const { Card, DeviceSummary, Reports, status, tone } = await server.ssrLoadModule("/src/Devices.tsx");
  const { Inspector } = await server.ssrLoadModule("/src/Inspector.tsx");
  const { OperationList } = await server.ssrLoadModule("/src/Operations.tsx");
  const render = (component, props) => renderToStaticMarkup(createElement(component, props));
  const fleet = (d, groups = ["base"]) => ({ admin: true, server_version: "0.14.0", revision: 3, devices: [d], operations: [],
    profiles: { groups: { base: ["git"] }, devices: { box: { groups } } } });
  const card = (d, groups) => render(Card, { device: d, fleet: fleet(d, groups) });

  assert.equal(status(device, 3), "Bez braków");
  assert.match(card(device), /Bez braków/);
  assert.match(card(device), /Podatne pakiety: 14/);
  assert.doesNotMatch(card(device), /stary agent/);
  assert.doesNotMatch(card({ ...device, agent_version: "0.12.0", unmanaged: 3 }), /stary agent|Poza profilem/, "one problem per row");
  assert.match(card(device, []), /flex muted.*Pusty profil/);
  const inspector = (d, groups) => render(Inspector, { fleet: fleet(d, groups), devices: [d], search: "" }).split("inspector-detail")[1];
  assert.match(inspector({ ...device, agent_version: "0.12.0", unmanaged: 3 }), /stary agent.*Podatne pakiety: 14.*Poza profilem: 3/);
  assert.match(inspector(device, []), /Przypisz grupę/);

  const offline = { ...device, connection: "offline" };
  assert.equal(tone(offline, 3), "muted");
  for (const html of [card(offline), render(Reports, { fleet: fleet(offline) }), render(DeviceSummary, { device: offline, fleet: fleet(offline) })]) {
    assert.match(html, /Brak aktualnych danych/);
    assert.doesNotMatch(html, /Bez braków/);
  }
  assert.match(render(DeviceSummary, { device, fleet: fleet(device, []), settings() {} }), /Pusty profil.*nie zawiera pakietów.*Uzupełnij profil/);

  const mode = extra => render(DeviceSummary, { device: { ...device, reported_mode: null, ...extra }, fleet: fleet(device) });
  for (const waiting of [{}, { revision: null, last_seen: null, agent_version: null }]) {
    assert.match(mode(waiting), /Oczekuje na raport/);
    assert.doesNotMatch(mode(waiting), /Starsze agenty|Brak potwierdzenia/);
  }
  assert.match(mode({ agent_version: null }), /Starsze agenty.*Brak potwierdzenia/);
  const failed = mode({ operation: { id: 1, action: "sync", finished_at: "2026-12-24T01:00:00Z", result: "apply_failed" } });
  assert.match(failed, /Brak potwierdzenia/);
  assert.doesNotMatch(failed, /Starsze agenty|Oczekuje na raport/);

  const canary = result => render(OperationList, { operations: [{ id: 908, device: "box", actor: "server", action: "agent canary",
    canary_version: "0.14.0", requested_at: "2026-12-23T10:00:00Z", started_at: null, finished_at: null, result }] });
  for (const [result, color, label] of [["selected", "muted", "czeka na agenta"], ["offered", "muted", "Czeka na potwierdzenie"],
    ["confirmed", "mint", "Potwierdzono"], ["failed", "danger", "Nie powiodło się"]]) {
    assert.match(canary(result), new RegExp(`Próbna aktualizacja agenta 0\\.14\\.0.*pill ${color}">[^<]*${label}`));
  }
});
