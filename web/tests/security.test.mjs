import test from 'node:test';
import assert from 'node:assert/strict';
import { findings, groupRows } from '../src/findings.ts';

test('shares CVEs across devices but keeps package-specific fixes, unknown scans and legacy flags distinct', async () => {
  const targets = ['alpha', 'beta', 'legacy', 'gone', 'stale'].map(name => ({name, last_seen: 4, count: 1}));
  const { rows, unavailable } = await findings(targets, async name => {
    if (name === 'gone') throw Error('offline');
    const item = {name: 'vim', version: '1', update: '2', vulnerable: true};
    if (name !== 'legacy') item.advisories = [{cve: 'CVE-2023-0433', severity: 'High', fixed: name === 'alpha' ? '3' : null}];
    return {last_seen: name === 'stale' ? 5 : 4, inventory: [item, {name: 'clean'}]};
  });
  assert.deepEqual(unavailable.sort(), ['gone', 'stale']);
  assert.deepEqual(rows.map(r => [r.device, r.cve, r.severity, r.fixed]), [
    ['alpha', 'CVE-2023-0433', 'High', '3'], ['beta', 'CVE-2023-0433', 'High', null],
    ['legacy', undefined, 'Unknown', undefined],
  ]);
});

test('groups a large number of kernel vulnerabilities quickly', () => {
  const rows = Array.from({length: 200_000}, (_, i) => ({ severity: i ? 'Unknown' : 'High', name: 'linux', device: `d${i % 9}`,
    cves: [`CVE-2026-${i}`], tracked: true, source: 'Debian' }));
  const started = performance.now();
  const [group, ...rest] = groupRows(rows);
  assert.ok(performance.now() - started < 3000);
  assert.deepEqual([rest.length, group.severity, group.cves, group.devices.length], [0, 'High', 200_000, 9]);
});
