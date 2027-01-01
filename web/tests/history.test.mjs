import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { groupRows, toCsv } from "../src/findings.ts";

const row = (name, severity, extra) => ({ name, severity, device: "box", cves: [], tracked: true, source: "Arch", version: "1", ...extra });

test("packages group their CVEs; only unfixable minor findings may be folded", () => {
  const groups = groupRows([
    row("zlib", "High", { cves: ["CVE-1"] }),
    row("libtiff", "High", { cves: ["CVE-2"] }), row("libtiff", "Low", { cves: ["CVE-3"] }),
    row("libtiff", "Low", { cves: ["CVE-3"], device: "lab" }),
    row("openjpeg2", "Low", { cves: ["CVE-4"] }), row("vim", "Low", { cves: ["CVE-5"], fixed: "2" }),
    row("libtiff", "Unknown", { tracked: false, source: "Debian APT", fixed: "2" }),
  ]);
  assert.deepEqual(groups.map(g => [g.name, g.source, g.severity, g.rows.length, g.cves, g.devices, g.minor]), [
    ["libtiff", "Arch", "High", 3, 2, ["box", "lab"], false], ["zlib", "Arch", "High", 1, 1, ["box"], false],
    ["openjpeg2", "Arch", "Low", 1, 1, ["box"], true], ["vim", "Arch", "Low", 1, 1, ["box"], false],
    ["libtiff", "Debian APT", "Unknown", 1, 0, ["box"], false],
  ]);
});

test("CSV quotes values and neutralizes formulas", () => {
  const csv = toCsv([row('=HYPERLINK("x")', "High", { cves: ["CVE-1", "CVE-2"], fixed: null })]).split("\r\n");
  assert.equal(csv[1], `"High","CVE-1 CVE-2","'=HYPERLINK(""x"")","Arch","1","box",""`);
  assert.equal(csv.length, 3);
});

test("refreshing keeps loaded pages and revision gaps are named", async t => {
  const server = await createServer({
    root: new URL("../", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  const { joinFailures, mergePage } = await server.ssrLoadModule("/src/Operations.tsx");
  const { revisionRows } = await server.ssrLoadModule("/src/Revisions.tsx");
  const range = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => ({ id: from - i }));
  const ids = rows => rows.map(op => op.id);
  assert.deepEqual(ids(mergePage(range(102, 53), range(100, 1))), ids(range(102, 1)));
  assert.deepEqual(ids(mergePage(range(200, 151), range(100, 1))), ids(range(200, 151)), "no overlap starts over");
  assert.deepEqual(ids(mergePage(range(3, 1), range(100, 1))), [3, 2, 1]);
  const op = (id, device, result = "apply_failed", action = "scheduled") => ({ id, device, result, action, actor: "agent" });
  assert.deepEqual(joinFailures([op(9, "a"), op(8, "b"), op(7, "a"), op(6, "a", "ok"), op(5, "a"), op(4, "a", "apply_failed", "cli"),
    op(3, "b", "ok"), op(2, "b", "ok")]).map(ids), [[9, 7], [8], [6], [5], [4], [3], [2]], "only an unbroken run of one failure is joined");
  assert.deepEqual(revisionRows([39, 6, 5, 40, 39]), [
    { id: 40, skipped: undefined }, { id: 39, skipped: [7, 38] }, { id: 6, skipped: undefined }, { id: 5, skipped: undefined },
  ]);
});
