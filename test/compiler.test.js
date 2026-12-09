'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture, message } = require('./helpers');
const { MessageStore } = require('../src/storage/message-store');
const { normalize } = require('../src/whatsapp/normalize');
const { Compiler } = require('../src/compiler');
const { compilationId } = require('../src/compiler/format');
const { MediaStore } = require('../src/media/store');
const { encode, decode } = require('../src/compiler/encoding');
const { dayMYT } = require('../src/system/time');
async function create(t) { const app = await fixture(t); app.store = await new MessageStore(app.root).open(); app.compiler = await new Compiler(app).open(); return app; }
test('custom compilation counter crosses all specified boundaries', () => {
  assert.equal(compilationId(0), 'aa00'); assert.equal(compilationId(99), 'aa99'); assert.equal(compilationId(100), 'ab00');
  assert.equal(compilationId(67599), 'zz99'); assert.equal(compilationId(67600), 'a-aa01');
  assert.equal(compilationId(67600 + 67598), 'a-zz99'); assert.equal(compilationId(67600 + 67599), 'b-aa01');
  assert.equal(compilationId(67600 + 26 * 67599), 'ba-aa01');
});
test('self-contained ZIP formats and media links survive rotation, snapshots and restart', async t => {
  const app = await create(t), original = normalize('account-aa00', message());
  await app.store.append(original);
  const media = new MediaStore(app.root, 1);
  const ref = await media.save({ mimetype: 'image/png', data: Buffer.from('synthetic image').toString('base64') }, original);
  await app.store.append({ ...original, kind: 'event', body: '', event: { type: 'MEDIA_SAVED', ...ref } });
  const snapshot = await app.compiler.compile({ snapshot: true });
  assert.equal((await app.store.records()).length, 2); assert.ok(snapshot.snapshot);
  const first = await app.compiler.compile(); const entries = await app.compiler.contents(first);
  const files = Object.keys(entries); assert.ok(files.includes('manifest.json')); assert.ok(files.includes('README.md')); assert.ok(files.some(f => f.endsWith('/chat.log')));
  const md = Buffer.from(entries[files.find(f => f.endsWith('/chat.md'))]).toString(); assert.match(md, /\.\.\/\.\.\/\.\.\/\.\.\/images\//);
  assert.equal((await app.store.records()).length, 0); assert.equal((await app.store.records(true)).length, 2);
  await app.store.append(normalize('account-aa00', message('next')));
  const next = await app.compiler.compile(); assert.notEqual(next.id, first.id); assert.equal(next.counts.messages, 1);
  const sameRef = { ...original, kind: 'event', event: { type: 'MEDIA_SAVED', ...ref, duplicate: true } };
  await app.store.append(sameRef);
  const third = await app.compiler.compile(); const thirdEntries = await app.compiler.contents(third);
  assert.ok(Object.keys(thirdEntries).some(f => f.startsWith('images/'))); assert.equal(third.counts.messages, 0);
  await app.store.close(); app.store = await new MessageStore(app.root).open();
  assert.equal(await app.store.append(original), false); await app.store.close();
});
test('midnight creates one empty archive, supplementary late events, and original-date recovery', async t => {
  const app = await create(t); const today = dayMYT(), yesterday = dayMYT(Date.now() - 86400000);
  app.compiler.state.nextDay = yesterday; await app.compiler.save(); await app.compiler.tick();
  assert.equal(app.compiler.state.archives.length, 1); assert.equal(app.compiler.state.archives[0].type, 'empty');
  await app.compiler.tick(); assert.equal(app.compiler.state.archives.length, 1);
  const original = normalize('account-aa00', message('late')); original.receivedAt = `${yesterday}T12:00:00+08:00`;
  await app.store.append(original); await app.compiler.tick(); assert.equal(app.compiler.state.archives[1].type, 'recovered');
  const recovered = normalize('account-aa01', message('recovered', { timestamp: 1600000000 }), { recovered: true });
  await app.store.append(recovered); await app.compiler.tick();
  assert.equal(app.compiler.state.archives[2].date, dayMYT(recovered.timestamp)); assert.equal(app.compiler.state.nextDay, today);
  await app.store.close();
});
test('failed archive retains source and pending job; retry succeeds without changing compilation ID', async t => {
  const app = await create(t), record = normalize('account-aa00', message()); await app.store.append(record);
  app.config.archive.max_uncompressed_mb = 0;
  await assert.rejects(app.compiler.compile(), /safety limit/); assert.equal((await app.store.records()).length, 1);
  const id = app.compiler.state.pending.id; app.config.archive.max_uncompressed_mb = 256;
  await app.compiler.tick(); assert.equal(app.compiler.state.archives[0].id, id); assert.equal((await app.store.records()).length, 0);
  await app.store.close();
});
test('new messages arriving during compilation are retained in the active period', async t => {
  const app = await create(t); await app.store.append(normalize('account-aa00', message('first')));
  const finish = app.compiler.finish.bind(app.compiler);
  app.compiler.finish = async job => { await app.store.append(normalize('account-aa00', message('during'))); return finish(job); };
  await app.compiler.compile(); const records = await app.store.records(); assert.equal(records.length, 1); assert.equal(records[0].messageId, 'during');
  await app.store.close();
});
test('AES-GCM archive encryption and Base64 authenticate tampering and keep keys local', async t => {
  const app = await fixture(t); app.config.encryption.enabled = true; app.config.encoding.base64.enabled = true;
  const original = Buffer.from('PK synthetic archive'); const encoded = await encode(app.root, original, app.config);
  assert.equal(encoded.extension, '.wclenc.b64'); assert.deepEqual(await decode(app.root, encoded.bytes, 'x.wclenc.b64'), original);
  const bytes = Buffer.from(encoded.bytes.toString(), 'base64'); bytes[bytes.length - 1] ^= 1;
  await assert.rejects(decode(app.root, Buffer.from(bytes.toString('base64')), 'x.wclenc.b64'));
  assert.ok((await fs.readdir(path.join(app.root, 'system/keys'))).includes('active.key'));
});

test('restart after verified archive publication finishes interrupted compaction without a duplicate archive', async t => {
  const app = await create(t); const original = normalize('account-aa00', message('interrupted')); await app.store.append(original);
  const compact = app.store.compact.bind(app.store); app.store.compact = async () => { throw new Error('Synthetic interruption'); };
  await assert.rejects(app.compiler.compile(), /interruption/); assert.equal(app.compiler.state.archives.length, 1);
  assert.equal((await app.store.records()).length, 1); app.store.compact = compact;
  app.compiler = await new Compiler(app).open(); assert.equal((await app.store.records()).length, 0); assert.equal(app.compiler.state.archives.length, 1);
  assert.equal(await app.store.append(original), false); await app.store.close();
});

test('imported compilations are discovered and advance the counter without being uploaded as new local archives', async t => {
  const app = await create(t); await app.store.append(normalize('account-aa00', message('imported')));
  const archive = await app.compiler.compile();
  app.compiler.state.archives = []; app.compiler.state.next = 0; await app.compiler.save();
  app.compiler = await new Compiler(app).open(); const found = app.compiler.state.archives.find(a => a.id === archive.id);
  assert.ok(found.imported); assert.equal(app.compiler.state.next, 1);
  const next = await app.compiler.compile(); assert.notEqual(next.id, archive.id); await app.store.close();
});
