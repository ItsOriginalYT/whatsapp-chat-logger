'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture, message } = require('./helpers');
const { MessageStore } = require('../src/storage/message-store');
const { normalize } = require('../src/whatsapp/normalize');
const { dayMYT } = require('../src/system/time');
const { MediaStore, mediaNumber } = require('../src/media/store');

test('concurrent messages deduplicate by account and survive restart, while edits remain events', async t => {
  const { root } = await fixture(t);
  let store = await new MessageStore(root).open();
  const original = normalize('account-aa00', message());
  const edits = ['one', 'two'].map(body => ({ ...original, kind: 'event', body: '', event: { type: 'EDITED', body } }));
  const results = await Promise.all([store.append(original), store.append(original),
    store.append({ ...original, accountId: 'account-aa01' }), ...edits.map(edit => store.append(edit))]);
  assert.deepEqual(results, [true, false, true, true, true]);
  await store.close();
  store = await new MessageStore(root).open();
  assert.equal(store.count, 4); assert.equal(store.messageCount, 2); assert.equal(store.eventCount, 2);
  assert.equal(await store.append(original), false);
  const records = (await fs.readFile(path.join(root, 'latest.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(records[0].body, 'Synthetic test message');
  assert.equal(records[3].event.body, 'two'); await store.close();
});

test('MYT recovered messages use original date and keep deduplication after restart', async t => {
  const { root } = await fixture(t);
  assert.equal(dayMYT('2026-12-07T16:00:00Z'), '2026-12-08');
  let store = await new MessageStore(root).open();
  const record = normalize('account-aa00', message('recovered', { timestamp: 1600000000 }), { recovered: true });
  await store.append(record); await store.close();
  assert.match(await fs.readFile(path.join(root, 'recovery', `${dayMYT(record.timestamp)}.jsonl`), 'utf8'), /RECOVERED/);
  assert.equal(await fs.readFile(path.join(root, 'latest.log'), 'utf8'), '');
  store = await new MessageStore(root).open(); assert.equal(await store.append(record), false); await store.close();
});

test('torn UTF-8 tail is quarantined, valid tail is completed, interior corruption fails closed', async t => {
  const { root } = await fixture(t);
  const filename = path.join(root, 'latest.log');
  const original = normalize('account-aa00', message());
  await fs.writeFile(filename, `${JSON.stringify(original)}\n{"body":"incomplete`);
  let store = await new MessageStore(root).open();
  assert.equal(store.count, 1); await store.close();
  assert.equal((await fs.readdir(path.join(root, 'system'))).filter(file => file.startsWith('torn-')).length, 1);
  await fs.writeFile(filename, JSON.stringify(original));
  store = await new MessageStore(root).open(); await store.close();
  assert.ok((await fs.readFile(filename, 'utf8')).endsWith('\n'));
  await fs.writeFile(filename, `bad-json\n${JSON.stringify(original)}\n`);
  await assert.rejects(new MessageStore(root).open(), /Corrupt complete record/);
  assert.match(await fs.readFile(filename, 'utf8'), /^bad-json/);
});

test('failed write poisons queue, preventing later writes after a potentially partial record', async t => {
  const { root } = await fixture(t);
  const store = await new MessageStore(root).open();
  await fs.rename(path.join(root, 'latest.log'), path.join(root, 'saved.log'));
  await fs.mkdir(path.join(root, 'latest.log'));
  await assert.rejects(store.append(normalize('account-aa00', message())));
  assert.ok(store.failure); assert.equal(store.count, 0);
  await assert.rejects(store.append(normalize('account-aa00', message('second'))));
  await assert.rejects(store.close());
});

test('media hashes deduplicate within a MYT day, preserve original names, and survive restart', async t => {
  const { root } = await fixture(t);
  let media = new MediaStore(root, 1);
  const record = normalize('account-aa00', message('image', { type: 'image' }));
  const input = { data: Buffer.from('synthetic image').toString('base64'), mimetype: 'image/png', filename: '../untrusted.png' };
  const [first, second] = await Promise.all([media.save(input, record), media.save({ ...input, filename: 'different.png' }, record)]);
  assert.equal(first.path, second.path); assert.equal(second.duplicate, true);
  assert.equal(second.originalFilename, 'different.png'); assert.ok(!first.path.includes('..'));
  media = new MediaStore(root, 1);
  assert.equal((await media.save(input, record)).path, first.path);
  const next = await media.save(input, { ...record, timestamp: new Date(new Date(record.timestamp).getTime() + 86400000).toISOString() });
  assert.notEqual(next.path, first.path);
  assert.equal((await fs.readFile(path.join(root, first.path))).toString(), 'synthetic image');
  assert.equal(mediaNumber(0), 'aa000'); assert.equal(mediaNumber(999), 'aa999'); assert.equal(mediaNumber(1000), 'ab000');
  await assert.rejects(media.save({ data: Buffer.alloc(1024 * 1024 + 1).toString('base64') }, record), /limit|oversized/);
});

test('PNG previews preserve original WebP bytes and generate a separate image', async t => {
  const { root } = await fixture(t);
  const bytes = await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#42dab3' } }).webp().toBuffer();
  const record = normalize('account-aa00', message('sticker', { type: 'sticker' }));
  const media = new MediaStore(root, 1, { enabled: true });
  const ref = await media.save({ mimetype: 'image/webp', data: bytes.toString('base64') }, record);
  assert.ok(ref.preview.endsWith('-preview.png')); assert.deepEqual(await fs.readFile(path.join(root, ref.path)), bytes);
  assert.equal((await require('sharp')(await fs.readFile(path.join(root, ref.preview))).metadata()).format, 'png');
});
