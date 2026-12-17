import test from "node:test";
import assert from "node:assert/strict";
import { api, Conflict } from "../src/api.ts";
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
test("schedule preserves canary order and loads the matching report", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ id: 8 }));
  const body = { starts: 11, ends: 22, devices: ["pc2", "pc1"] };
  const { id } = await api().schedule(body);
  await api().rollout(id);
  const [path, opts] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/v1/admin/rollouts");
  assert.equal(opts.method, "POST");
  assert.deepEqual(JSON.parse(opts.body), body);
  assert.equal(fetch.mock.calls[1].arguments[0], "/v1/admin/rollouts/8");
});

test("catalog queries stay on the admin API and cannot inject extra parameters", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await assert.rejects(api().catalog("a+b&c"), /sesj/i);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/catalog?q=a%2Bb%26c");
  assert.equal(opts.mode, "same-origin");
});
