import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("dashboard links a local SVG icon allowed by the server CSP", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
  const icon = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");
  assert.match(icon, /<svg [^>]*viewBox=/);
  const app = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(app, /<img src="\/favicon\.svg" alt="" \/>/);
});
