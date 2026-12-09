'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fixture } = require('./helpers');
const { createRuntime } = require('../src/storage/files');
const { MessageStore } = require('../src/storage/message-store');
const { Compiler } = require('../src/compiler');
const { Repository } = require('../src/git');
const { retention } = require('../src/storage/retention');
const { Notifications } = require('../src/notifications');
function git(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
async function create(t) {
  const app = await fixture(t), temp = app.root;
  const remote = path.join(temp, 'remote.git'), seed = path.join(temp, 'seed'), work = path.join(temp, 'work');
  await fs.mkdir(seed); git(seed, 'init', '--quiet', '-b', 'default'); git(seed, 'config', 'user.name', 'Synthetic Test'); git(seed, 'config', 'user.email', 'test@example.invalid');
  await fs.writeFile(path.join(seed, 'README.md'), 'Synthetic repository');
  await fs.writeFile(path.join(seed, '.gitignore'), '/system/\n/system-logs/\n/latest.log\n/recovery/\n/session/\n/latest-images/\n/latest-attachments/\n');
  git(seed, 'add', '.'); git(seed, 'commit', '--quiet', '-m', 'Synthetic initial state'); git(temp, 'init', '--bare', '--quiet', remote);
  git(seed, 'remote', 'add', 'origin', remote); git(seed, 'push', '--quiet', 'origin', 'default'); git(temp, 'clone', '--quiet', '-b', 'default', remote, work);
  git(work, 'config', 'user.name', 'Synthetic Test'); git(work, 'config', 'user.email', 'test@example.invalid');
  app.root = work; app.safeMode = false; app.flags = new Set(); app.config.repository.enabled = true; app.config.updates.enabled = true;
  await createRuntime(work); app.store = await new MessageStore(work).open(); app.compiler = await new Compiler(app).open(); app.repository = new Repository(app);
  return { app, remote, seed, work };
}
test('synchronization defers development changes and pushes only verified archives to a local bare remote', async t => {
  const { app, remote, work } = await create(t);
  const archive = await app.compiler.compile();
  await fs.writeFile(path.join(work, 'private-development.txt'), 'Synthetic source');
  await assert.rejects(app.repository.sync(), /unrelated/); assert.equal(archive.synced, false);
  await fs.unlink(path.join(work, 'private-development.txt'));
  await app.repository.sync(); assert.equal(archive.synced, true);
  const remoteFiles = git(remote, 'ls-tree', '-r', '--name-only', 'default');
  assert.match(remoteFiles, /compilations\/EMPTY-compilations/); assert.ok(!remoteFiles.includes('system/')); assert.ok(!remoteFiles.includes('latest.log'));
  await app.store.close();
});
test('a failed push leaves a persistent retry queue and does not recommit the archive', async t => {
  const { app, work } = await create(t), archive = await app.compiler.compile();
  git(work, 'config', 'remote.origin.pushurl', path.join(work, 'nonexistent-remote'));
  await assert.rejects(app.repository.sync(), /queue retained/); assert.equal(archive.synced, false);
  const first = git(work, 'rev-parse', 'HEAD');
  git(work, 'config', '--unset', 'remote.origin.pushurl'); await app.repository.sync();
  assert.equal(git(work, 'rev-parse', 'HEAD'), first); assert.equal(archive.synced, true);
  await app.store.close();
});
test('outgoing source commits are never pushed automatically; update checks distinguish archive/docs changes', async t => {
  const { app, work, seed } = await create(t);
  await fs.writeFile(path.join(seed, 'README.md'), 'Synthetic documentation update'); git(seed, 'add', 'README.md'); git(seed, 'commit', '--quiet', '-m', 'Docs'); git(seed, 'push', '--quiet', 'origin', 'default');
  const update = await app.repository.checkUpdates(); assert.equal(update.restart, false); await app.repository.installUpdate();
  assert.equal(await fs.readFile(path.join(work, 'README.md'), 'utf8'), 'Synthetic documentation update');
  await fs.writeFile(path.join(work, 'source.js'), '// Synthetic unapproved source'); git(work, 'add', 'source.js'); git(work, 'commit', '--quiet', '-m', 'Unapproved development');
  await assert.rejects(app.repository.sync(), /source commits/); await app.store.close();
});

test('archive synchronization never applies an incoming application update', async t => {
  const { app, work, seed } = await create(t);
  await fs.writeFile(path.join(seed, 'index.js'), '// Synthetic incoming code'); git(seed, 'add', 'index.js'); git(seed, 'commit', '--quiet', '-m', 'Code'); git(seed, 'push', '--quiet', 'origin', 'default');
  await assert.rejects(app.repository.sync(), /incoming application changes/);
  await assert.rejects(fs.access(path.join(work, 'index.js')), { code: 'ENOENT' });
  const update = await app.repository.checkUpdates(); assert.equal(update.restart, true); await app.store.close();
});

test('email throttling is persistent and notifications use an injected synthetic transport', async t => {
  const app = await fixture(t); app.safeMode = false; app.config.notifications.email.enabled = true;
  let sent = 0; const factory = () => ({ sendMail: async mail => { assert.match(mail.subject, /crash/); sent++; }, close: () => {} });
  assert.equal(await new Notifications(app, factory).send('crash', 'Synthetic event'), true);
  assert.equal(await new Notifications(app, factory).send('crash', 'Synthetic duplicate'), false); assert.equal(sent, 1);
  app.safeMode = true; assert.equal(await new Notifications(app, factory).send('disconnect', 'Synthetic event'), false);
});
test('retention never removes unsynced archives or live data, and email is inert by default', async t => {
  const { app } = await create(t);
  const first = await app.compiler.compile(), second = await app.compiler.compile();
  app.config.storage_limits.max_compilations = 1; app.config.storage_limits.limit_action = 'delete_oldest';
  await retention(app); assert.equal(first.deleted, false); assert.equal(second.deleted, false);
  first.synced = true; await retention(app); assert.equal(first.deleted, true); assert.equal(second.deleted, false);
  await fs.access(path.join(app.root, second.path)); await fs.access(path.join(app.root, 'latest.log'));
  assert.equal(await new Notifications(app).send('crash', 'Synthetic event'), false); await app.store.close();
});
