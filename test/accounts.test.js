'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { fixture, message } = require('./helpers');
const { Accounts } = require('../src/whatsapp/accounts');
const { MessageStore } = require('../src/storage/message-store');
const { MediaStore } = require('../src/media/store');
const { commandHandler } = require('../src/console/commands');

class FakeClient extends EventEmitter {
  constructor() { super(); this.chats = []; this.destroyed = false; }
  async initialize() {}
  async destroy() { this.destroyed = true; }
  async getChats() { return this.chats; }
}
async function drain(accounts) { while (accounts.tasks.size) await Promise.all([...accounts.tasks]); }
async function create(t) {
  const { root, config } = await fixture(t);
  const store = await new MessageStore(root).open();
  const media = new MediaStore(root, 1), clients = new Map(), logs = [];
  let fatal = false;
  const accounts = await new Accounts({ root, config, store, media,
    factory: (_root, id) => { const client = new FakeClient(); clients.set(id, client); return client; },
    log: (...line) => logs.push(line.join(' ')), onFatal: () => { fatal = true; }, qr: () => {}
  }).open();
  t.after(async () => { await accounts.close(); await store.close(); });
  return { root, config, store, media, clients, logs, accounts, fatal: () => fatal };
}

test('two accounts retain independent sessions and controls; events never overwrite originals', async t => {
  const app = await create(t);
  const first = await app.accounts.add(), second = await app.accounts.add();
  assert.equal(first, 'account-aa00'); assert.equal(second, 'account-aa01');
  const original = message();
  app.clients.get(first).emit('message_create', original);
  app.clients.get(second).emit('message_create', original);
  app.clients.get(first).emit('message_edit', original, 'Edited synthetic', original.body);
  app.clients.get(first).emit('message_revoke_everyone', original, original);
  app.clients.get(first).emit('message_ack', original, 3);
  app.clients.get(first).emit('message_reaction', { msgId: original.id, id: 'reaction-id', senderId: '60123@c.us', reaction: '👍', timestamp: original.timestamp });
  await drain(app.accounts);
  assert.equal(app.store.messageCount, 2); assert.equal(app.store.eventCount, 4);
  await app.accounts.disconnect(first);
  assert.ok(app.clients.get(first).destroyed); assert.equal(app.clients.get(second).destroyed, false);
  assert.equal(app.accounts.clients.has(second), true);
  app.clients.get(first).emit('message_create', message('late'));
  await drain(app.accounts); assert.equal(app.store.messageCount, 2);
  await app.accounts.reconnect(first); assert.equal(app.accounts.clients.has(first), true);
  assert.ok(!app.logs.join('\n').includes(original.body)); assert.equal(app.fatal(), false);
});

test('bounded recovery records previous-day history separately, deduplicates and records failures', async t => {
  const app = await create(t);
  const id = await app.accounts.add(), client = app.clients.get(id);
  const recovered = message('recovered-id', { timestamp: 1600000000 });
  let requestedLimit;
  client.chats = [
    { id: '60123@c.us', name: 'Synthetic Contact', fetchMessages: async ({ limit }) => { requestedLimit = limit; return [recovered, recovered]; } },
    { id: 'bad@g.us', fetchMessages: async () => { throw new Error('Synthetic unavailable history'); } }
  ];
  client.emit('ready'); await drain(app.accounts);
  assert.equal(requestedLimit, 100); assert.equal(app.store.messageCount, 1);
  assert.equal(app.accounts.list()[0].lastRecoveryFailures, 1);
  client.emit('ready'); await drain(app.accounts); assert.equal(app.store.messageCount, 1);
  const recoveredFiles = await fs.readdir(path.join(app.root, 'recovery'));
  const records = (await fs.readFile(path.join(app.root, 'recovery', recoveredFiles[0]), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(records[0].conversationName, 'Synthetic Contact'); assert.equal(records[0].recovered, true);
});

test('media failures preserve messages; subsequent history delivery retries the original attachment', async t => {
  const app = await create(t);
  const id = await app.accounts.add();
  const original = message('media-test', { type: 'image', hasMedia: true, downloadMedia: async () => { throw new Error('Synthetic failure'); } });
  await app.accounts.ingest(id, original);
  assert.equal(app.store.messageCount, 1); assert.equal(app.store.hasMedia(id, 'media-test'), false);
  await app.accounts.ingest(id, { ...original, downloadMedia: async () => ({ mimetype: 'image/png', data: Buffer.from('synthetic').toString('base64') }) });
  assert.equal(app.store.messageCount, 1); assert.equal(app.store.hasMedia(id, 'media-test'), true);
  assert.equal(app.store.eventCount, 2);
});

test('simultaneous duplicate media messages create just one media event and download', async t => {
  const app = await create(t);
  const id = await app.accounts.add();
  let downloads = 0;
  const original = message('concurrent-media', { type: 'image', hasMedia: true, downloadMedia: async () => {
    downloads++; return { mimetype: 'image/png', data: Buffer.from('synthetic').toString('base64') };
  } });
  await Promise.all([app.accounts.ingest(id, original), app.accounts.ingest(id, original)]);
  assert.equal(downloads, 1); assert.equal(app.store.messageCount, 1); assert.equal(app.store.eventCount, 1);
});

test('console rejects shell input and safe mode blocks account linking and reconnection', async t => {
  const app = await create(t);
  app.safeMode = true; app.flags = new Set();
  const execute = commandHandler(app);
  await assert.rejects(execute('accounts add'), /disabled/);
  await assert.rejects(execute('powershell Remove-Item anything'), /never passed to a shell/);
  assert.match(await execute('help'), /accounts list/);
  assert.match(await execute('stats'), /persistedRecords/);
  const id = await app.accounts.add(); await app.accounts.disconnect(id);
  await assert.rejects(execute(`accounts reconnect ${id}`), /disabled/);
});

test('closing does not wait forever for an unscanned QR initialization', async t => {
  const { root, config } = await fixture(t);
  const store = await new MessageStore(root).open();
  let destroyed = false;
  const accounts = await new Accounts({ root, config, store, media: {}, log: () => {}, onFatal: () => {},
    factory: () => Object.assign(new EventEmitter(), { initialize: () => new Promise(() => {}), destroy: async () => { destroyed = true; } })
  }).open();
  await accounts.add(); await accounts.close(); await store.close(); assert.equal(destroyed, true);
});

test('ready recovery includes cached channels and available status messages without changing direct-chat classification', async t => {
  const app = await create(t); const id = await app.accounts.add(), client = app.clients.get(id);
  client.getChannels = async () => [{ id: 'sample@newsletter', name: 'Synthetic channel', isChannel: true,
    fetchMessages: async () => [message('channel-history', { from: 'sample@newsletter' })] }];
  client.getBroadcasts = async () => [{ msgs: [message('status-history', { from: 'status@broadcast', isStatus: true })] }];
  client.emit('ready'); await drain(app.accounts);
  const records = await app.store.records(true); assert.equal(records.find(r => r.messageId === 'channel-history').category, 'channels');
  assert.equal(records.find(r => r.messageId === 'status-history').category, 'status_updates');
  await app.accounts.ingest(id, message('still-direct')); assert.equal((await app.store.records()).find(r => r.messageId === 'still-direct').category, 'direct_messages');
});
