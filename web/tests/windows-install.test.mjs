import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as setup from '../src/windows-install.ts';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));
test('Quick Start matches the dashboard and verifies setup before elevation-only installation', () => {
  const command = setup.windowsInstall('https://fleet.example.org', 'laptop');
  assert.ok(read('README.md').toString().split('\n').includes(command));
  const digest = createHash('sha256').update(read('packaging/windows/setup.ps1')).digest('hex');
  assert.ok(command.includes(digest));
  assert.match(command, /-Verb RunAs.*Get-FileHash.*throw.*& \$file.*-UserSid.*ExitCode.*provision/);
});
test('reject unsafe PowerShell arguments and unsupported origins', () => {
  for (const origin of ['http://host', 'https://host;exit', 'https://host/path'])
    assert.equal(setup.windowsInstall(origin, 'laptop'), null);
  for (const id of ["a'b", '$(exit)', 'a'.repeat(65), 'a\n'])
    assert.equal(setup.windowsInstall('https://host', id), null);
  assert.ok(setup.windowsInstall('https://host:8443', 'PC_1-2'));
});
