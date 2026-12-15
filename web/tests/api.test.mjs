import test from "node:test";
import assert from "node:assert/strict";
import { api, Conflict } from "../src/api.ts";
test("publishes against the expected revision with header-only auth and exposes conflicts", async (t) => {
  const profiles = { groups: {}, devices: {} };
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 409 }),
  );
  await assert.rejects(api("test").publish(7, profiles), Conflict);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/profiles");
  assert.equal(opts.method, "PUT");
  assert.equal(opts.headers.Authorization, "Bearer test");
  assert.deepEqual(JSON.parse(opts.body), { revision: 7, profiles });
});
test("revoke handles an empty response", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 204 }),
  );
  await api("test").revoke("desk");
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/v1/admin/devices/desk");
  assert.equal(opts.method, "DELETE");
});
