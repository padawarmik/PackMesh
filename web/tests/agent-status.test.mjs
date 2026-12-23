import test from 'node:test';
import assert from 'node:assert/strict';
import { agentStatus, missingTools } from '../src/agent-status.ts';

const device = {paired: true, connection: 'online', platform: 'arch', revision: 1, last_seen: 100,
  system: {security: {status: 'disabled'}}};

test('agent state distinguishes pairing, connectivity, missing data and optional checks', () => {
  const state = changes => agentStatus({...device, ...changes}, 1);
  assert.match(state({paired: false}).label, /Sparuj/);
  assert.match(state({last_seen: null}).label, /pierwszy raport/);
  assert.match(state({connection: 'offline'}).label, /kontaktu/);
  assert.match(state({}).notes.join(' '), /0\.13\.1.*\[3\]/);
  assert.match(state({agent_version: '0.13.1'}).notes.join(' '), /ustawieniach urządzenia/);
  const local = state({agent_version: '0.13.1', system: {security: {status: 'disabled_locally'}}});
  assert.match(local.label, /na urządzeniu/);
  assert.match(local.notes.join(' '), /pierwszeństwo.*configure health panel/);
  assert.doesNotMatch(state({system: {}}).notes.join(' '), /wyłączon/i);
  assert.match(state({system: null}).notes.join(' '), /\[2\]/);
  const ok = {system: {vulnerable_packages: 1, pending_updates: 0}};
  assert.equal(state(ok).tone, 'mint');
  assert.equal(state({...ok, revision: 0, projected: true}).tone, 'amber');
  assert.equal(state({...ok, update_status: 'failed'}).tone, 'amber');
});

test('vendor patch reports are partial by design; Windows gets no Linux instructions', () => {
  for (const platform of ['windows', 'debian', 'ubuntu']) {
    const check = status => agentStatus({...device, platform, system: {security: {status}}}, 1);
    assert.equal(check('partial').tone, 'mint');
    assert.equal(check('error').tone, 'amber');
    if (platform === 'windows') assert.match(check('error').notes.join(' '), /Windows Update/);
    else assert.match(check('unsupported').notes.join(' '), /python3-apt/);
  }
});

test('only matching inventories can establish missing native packages', () => {
  const inventory = [{source:'foreign', name:'arch-audit'}, {source:'flatpak', name:'fakeroot'}];
  assert.deepEqual(missingTools(device, {last_seen:100, inventory}), ['pacman-contrib', 'fakeroot']);
  assert.equal(missingTools(device, {last_seen:99, inventory}), null);
  assert.equal(missingTools(device, {last_seen:100, inventory:null}), null);
  assert.deepEqual(missingTools({...device, platform:'ubuntu'}, {last_seen:100, inventory}), ['python3-apt']);
});
