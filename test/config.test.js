'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const yaml = require('yaml');
const { execFileSync } = require('node:child_process');
const { fixture } = require('./helpers');
const { setup } = require('../src/system/setup');
const { loadConfig, validate } = require('../src/config');
const { verifyPassword } = require('../src/auth/password');
const { acquireLock } = require('../src/system/lock');
const { normalize, allowed } = require('../src/whatsapp/normalize');
const { message } = require('./helpers');

test('setup preserves personal config and users, writes validated generated config with hashed password', async t => {
  const { root } = await fixture(t);
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const config = await setup(root);
  const usersText = await fs.readFile(path.join(root, 'users.yml'), 'utf8');
  const users = yaml.parse(usersText);
  assert.ok(verifyPassword('1234567890', users.users.Administrator.password_hash));
  assert.ok(!verifyPassword('wrong', users.users.Administrator.password_hash));
  assert.equal(users.users.Administrator.require_password_change, true);
  assert.ok(!usersText.includes('1234567890'));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'config.json'), 'utf8')), config);
  const custom = (await fs.readFile(path.join(root, 'config.toml'), 'utf8')).replace('port = 9064', 'port = 9070');
  await fs.writeFile(path.join(root, 'config.toml'), custom);
  await setup(root);
  assert.equal(await fs.readFile(path.join(root, 'users.yml'), 'utf8'), usersText);
  assert.equal((await loadConfig(root)).website.port, 9070);
  await fs.appendFile(path.join(root, 'config.toml'), '\n[unexpected]\nenabled = true\n');
  await assert.rejects(loadConfig(root), /Unknown setting/);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'config.json'), 'utf8')).website.port, 9070);
});

test('config rejects malformed types and unsafe recovery bounds', async t => {
  const { config } = await fixture(t);
  for (const change of [
    value => { value.archive.max_uncompressed_mb = 0; }, value => { value.website.port = 70000; },
    value => { value.media.enabled = 'true'; }, value => { value.logging.filter.contacts = [3]; },
    value => { value.logging.recovery_messages_per_chat = 0; }, value => { value.application.timezone = 'UTC'; }
  ]) { const modified = structuredClone(config); change(modified); assert.throws(() => validate(modified, config)); }
});

test('filters handle incoming/outgoing, channels, status, groups, whitelist and blacklist', async t => {
  const { config } = await fixture(t);
  const direct = normalize('account-aa00', message());
  assert.equal(allowed(direct, config.logging), true);
  config.logging.filter = { enabled: true, mode: 'whitelist', contacts: ['60123@c.us'], groups: ['test@g.us'] };
  assert.equal(allowed(direct, config.logging), true);
  const group = normalize('account-aa00', message('group', { from: 'other@g.us' }));
  assert.equal(allowed(group, config.logging), false);
  config.logging.filter.mode = 'blacklist'; assert.equal(allowed(direct, config.logging), false);
  config.logging.filter.enabled = false; config.logging.outgoing = false;
  assert.equal(allowed({ ...direct, self: true }, config.logging), false);
  assert.equal(normalize('account-aa00', message('channel', { from: 'chan@newsletter' })).tag, 'GROUP_MESSAGE');
  assert.equal(normalize('account-aa00', message('status', { from: 'status@broadcast' })).category, 'status_updates');
  assert.equal(normalize('account-aa00', message('community'), { chat: { isCommunityAnnounce: true } }).category, 'community_announcements');
});

test('process lock refuses second writer and serializes simultaneous startup', async t => {
  const { root } = await fixture(t);
  const results = await Promise.allSettled([acquireLock(root), acquireLock(root)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  await assert.rejects(acquireLock(root), /Another WCL process/);
  await results.find(result => result.status === 'fulfilled').value();
  const unlock = await acquireLock(root); await unlock();
});
