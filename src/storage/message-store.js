'use strict';
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const readline = require('node:readline');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { dayMYT } = require('../system/time');
const { atomicWrite } = require('./files');

function recordKey(record) {
  const base = `${record.accountId}:${record.kind}:${record.messageId}`;
  return record.kind === 'message' ? base : `${base}:${createHash('sha256').update(JSON.stringify(record.event)).digest('hex')}`;
}

class MessageStore {
  constructor(root) {
    this.root = root; this.keys = new Set(); this.mediaComplete = new Set();
    this.tail = Promise.resolve(); this.closed = false; this.failure = null; this.count = 0;
    this.messageCount = 0; this.eventCount = 0;
  }
  async open() {
    const latest = path.join(this.root, 'latest.log');
    await fs.appendFile(latest, '', { mode: 0o600 });
    const recovered = (await fs.readdir(path.join(this.root, 'recovery'))).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name));
    const history = path.join(this.root, 'system/history.jsonl');
    await fs.appendFile(history, '', { mode: 0o600 });
    for (const file of [history, latest, ...recovered.map(name => path.join(this.root, 'recovery', name))]) {
      await this.repairTail(file);
      const lines = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
      for await (const line of lines) {
        if (!line) continue;
        let record;
        try { record = JSON.parse(line); }
        catch { throw new Error(`Corrupt complete record in ${path.basename(file)}; original data retained`); }
        if (!record.accountId || !record.messageId || !['message', 'event'].includes(record.kind)) throw new Error(`Invalid record in ${path.basename(file)}`);
        this.remember(record);
      }
    }
    return this;
  }
  async repairTail(file) {
    const handle = await fs.open(file, 'r+');
    try {
      const { size } = await handle.stat();
      if (!size) return;
      const last = Buffer.alloc(1); await handle.read(last, 0, 1, size - 1);
      if (last[0] === 10) return;
      // Find only the incomplete final record, even for very large journals.
      let position = size, start = 0;
      while (position > 0) {
        const length = Math.min(65536, position); position -= length;
        const block = Buffer.alloc(length); await handle.read(block, 0, length, position);
        const index = block.lastIndexOf(10);
        if (index !== -1) { start = position + index + 1; break; }
      }
      const bytes = Buffer.alloc(size - start); await handle.read(bytes, 0, bytes.length, start);
      let valid = false;
      try { JSON.parse(bytes.toString('utf8')); valid = true; } catch { /* torn record */ }
      if (valid) { await handle.write(Buffer.from('\n'), 0, 1, size); await handle.sync(); }
      else {
        await atomicWrite(path.join(this.root, 'system', `torn-${randomUUID()}.bin`), bytes);
        await handle.truncate(start); await handle.sync();
      }
    } finally { await handle.close(); }
  }
  remember(record) {
    const key = recordKey(record);
    if (!this.keys.has(key)) {
      this.keys.add(key); this.count++;
      if (record.kind === 'message') this.messageCount++; else this.eventCount++;
    }
    if (record.kind === 'event' && record.event.type === 'MEDIA_SAVED') this.mediaComplete.add(`${record.accountId}:${record.messageId}`);
  }
  hasMessage(accountId, messageId) { return this.keys.has(`${accountId}:message:${messageId}`); }
  hasMedia(accountId, messageId) { return this.mediaComplete.has(`${accountId}:${messageId}`); }
  exclusive(operation) {
    const work = this.tail.then(() => { if (this.failure) throw this.failure; return operation(); });
    this.tail = work.catch(() => {}); return work;
  }
  async journalFiles(includeHistory = false) {
    const recovered = (await fs.readdir(path.join(this.root, 'recovery'))).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name));
    return [...(includeHistory ? ['system/history.jsonl'] : []), 'latest.log', ...recovered.map(name => `recovery/${name}`)];
  }
  async records(includeHistory = false) {
    const unique = new Map();
    for (const file of await this.journalFiles(includeHistory)) {
      const lines = readline.createInterface({ input: createReadStream(path.join(this.root, file)), crlfDelay: Infinity });
      for await (const line of lines) if (line) { const record = JSON.parse(line); unique.set(recordKey(record), record); }
    }
    return [...unique.values()];
  }
  compact(keys) {
    return this.exclusive(async () => {
      for (const relative of await this.journalFiles()) {
        const file = path.join(this.root, relative), text = await fs.readFile(file, 'utf8');
        const removed = [], kept = [];
        for (const line of text.split('\n').filter(Boolean)) (keys.has(recordKey(JSON.parse(line))) ? removed : kept).push(line);
        if (!removed.length) continue;
        const history = await fs.open(path.join(this.root, 'system/history.jsonl'), 'a', 0o600);
        try { await history.writeFile(removed.join('\n') + '\n'); await history.sync(); } finally { await history.close(); }
        await atomicWrite(file, kept.length ? kept.join('\n') + '\n' : '');
      }
    });
  }
  append(record) {
    if (this.closed) return Promise.reject(new Error('Message store is closed'));
    const work = this.tail.then(async () => {
      if (this.failure) throw this.failure;
      const key = recordKey(record);
      if (this.keys.has(key)) return false;
      const date = dayMYT(record.timestamp);
      const relative = record.recovered && date < dayMYT(record.receivedAt) ? `recovery/${date}.jsonl` : 'latest.log';
      const handle = await fs.open(path.join(this.root, relative), 'a', 0o600);
      try { await handle.writeFile(`${JSON.stringify(record)}\n`); await handle.sync(); }
      finally { await handle.close(); }
      this.remember(record);
      return true;
    });
    // Once a write fails, stop appending behind a possibly torn line until restart.
    this.tail = work.catch(error => { this.failure = error; });
    return work;
  }
  async close() { this.closed = true; await this.tail; if (this.failure) throw this.failure; }
}
module.exports = { MessageStore, recordKey };
