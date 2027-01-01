import test from "node:test";
import assert from "node:assert/strict";
import { api, Conflict, rolloutPlan } from "../src/api.ts";

test("API and rollout errors follow language changes without translating device names", async (t) => {
  const { setLanguage } = await import("../src/i18n.ts");
  t.after(() => setLanguage("pl"));
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const client = api();
  const fleet = { devices: [{ name: "fala", paired: false }], profiles: { devices: {} } };
  const plan = () => rolloutPlan(fleet, ["fala"], 10);
  assert.throws(plan, { message: "fala: Urządzenie niesparowane" });
  await setLanguage("en");
  assert.throws(plan, { message: "fala: Device not paired" });
  await assert.rejects(client.rollouts(), { message: "Access denied." });
  await setLanguage("pl");
  await assert.rejects(client.rollouts(), { message: "Brak uprawnień." });
});

test("publishes against the expected revision with same-origin session and exposes conflicts", async (t) => {
  const profiles = { groups: {}, devices: {} };
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 409 }),
  );
  await assert.rejects(api().publish(7, profiles), Conflict);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/profiles");
  assert.equal(opts.method, "PUT");
  assert.equal(opts.credentials, "same-origin");
  assert.equal(opts.referrerPolicy, "same-origin");
  assert.equal(opts.headers["X-PackMesh"], "1");
  assert.ok(!new Headers(opts.headers).has("authorization"));
  assert.deepEqual(JSON.parse(opts.body), { revision: 7, profiles });
});
test("revoke handles an empty response", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 204 }),
  );
  await api().revoke("desk");
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/devices/desk");
  assert.equal(opts.method, "DELETE");
});
test("any unauthorized request expires the session without leaking server text", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("private", { status: 401 }),
  );
  const expire = t.mock.fn();
  await assert.rejects(api(expire).pair("desk"), /sesj/i);
  assert.equal(expire.mock.callCount(), 1);
});
test("logout posts to the session endpoint", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 204 }),
  );
  await api().logout();
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/auth/logout");
  assert.equal(opts.method, "POST");
  assert.equal(opts.headers["X-PackMesh"], "1");
});
test("inventory uses an uncached session GET and handles expiration", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 }),
  );
  const expire = t.mock.fn();
  await assert.rejects(api(expire).inventory("a/b"), /sesj/i);
  assert.equal(expire.mock.callCount(), 1);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/devices/a%2Fb/inventory");
  assert.equal(opts.method, "GET");
  assert.equal(opts.cache, "no-store");
  assert.equal(opts.credentials, "same-origin");
});
test("one request schedules several devices and cancels a single job", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([{ id: 8, device: "pc2" }, { id: 9, device: "pc1" }]));
  const body = { starts: 11, ends: 22, devices: ["pc2", "pc1"] };
  const [job] = await api().schedule(body);
  await api().cancelRollout(job);
  const [path, opts] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/v1/admin/rollouts");
  assert.equal(opts.method, "POST");
  assert.deepEqual(JSON.parse(opts.body), body);
  assert.equal(fetch.mock.calls[1].arguments[0], "/v1/admin/rollouts/8/pc2");
  assert.equal(fetch.mock.calls[1].arguments[1].method, "DELETE");
});

test("catalog queries stay on the admin API and cannot inject extra parameters", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await assert.rejects(api().catalog("a+b&c"), /sesj/i);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/catalog?q=a%2Bb%26c");
  assert.equal(opts.mode, "same-origin");
});
test("recent rollouts use an uncached admin GET", async (t) => {
  const history = [{ id: 7, device: "a", starts: 30, ends: 90, status: "pending", snapshot: null }];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(history));
  assert.deepEqual(await api().rollouts(), history);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/rollouts");
  assert.equal(opts.method, "GET");
  assert.equal(opts.credentials, "same-origin");
  assert.equal(opts.cache, "no-store");
});
test("central windows require paired Auto devices and local approval", async () => {
  const { rolloutPlan } = await import("../src/api.ts");
  const host = { name: "a", paired: true, maintenance: { starts: 10, ends: 100 } };
  const fleet = {
    devices: [host, { ...host, name: "b", maintenance: { starts: 20, ends: 80 } }],
    profiles: { devices: { a: { mode: "auto" }, b: { mode: "auto" } } },
  };
  const plan = (now, period) => rolloutPlan(fleet, ["b", "a"], now, period);
  assert.deepEqual(plan(20), { devices: ["b", "a"], starts: 20, ends: 80 });
  assert.throws(() => plan(19), /okn/i);
  assert.throws(() => plan(80), /wygas/i);
  const period = { starts: 20, ends: 80 };
  assert.deepEqual(plan(15, period), { devices: ["b", "a"], ...period });
  assert.throws(() => plan(15, { starts: 19, ends: 80 }), /okn/i);
  assert.throws(() => plan(15, { starts: 20, ends: 81 }), /okn/i);
  assert.throws(() => plan(21, period), /przysz/i);
  assert.throws(() => rolloutPlan(fleet, ["a", "a"], 20));
  assert.throws(() => rolloutPlan(fleet, [], 20));
  host.paired = false;
  assert.throws(() => plan(20), /sparow/i);
  host.paired = true;
  fleet.profiles.devices.a.mode = "manual";
  assert.throws(() => plan(20), /Auto/);
  fleet.profiles.devices.a.mode = "auto";
  host.maintenance = null;
  assert.throws(() => plan(20), /na urządzeniu.*pełną aktualizację systemu/i);
  host.maintenance = { device: "a", public_key: "AbCd".repeat(16) };
  fleet.rollout_key = "abce".repeat(16);
  assert.throws(() => plan(20), /klucz/i);
  fleet.rollout_key = "abcd".repeat(16);
  assert.deepEqual(plan(20), { devices: ["b", "a"], starts: 20, ends: 80 });
  assert.deepEqual(rolloutPlan(fleet, ["a"], 10, period), { devices: ["a"], ...period });
  assert.equal(rolloutPlan(fleet, ["a"], 10).ends, 86410);
  assert.throws(() => rolloutPlan(fleet, ["a"], 10, { starts: 10, ends: 86411 }));
  delete host.maintenance;
  assert.throws(() => plan(20), /nieznan/i);
});