'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { zip, unzipSync } = require('fflate');
const { atomicWrite, readJson } = require('../storage/files');
const { recordKey } = require('../storage/message-store');
const { dayMYT } = require('../system/time');
const { encode, decode } = require('./encoding');
const { render, folder, stamp, compilationId, compilationNumber } = require('./format');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

class Compiler {
  constructor(app) { this.app = app; this.root = app.root; this.tail = Promise.resolve(); }
  async open() {
    this.stateFile = path.join(this.root, 'system/compilations.json');
    this.state = await readJson(this.stateFile, { next: 0, nextDay: dayMYT(), archives: [], completed: [], pending: null });
    if (!Number.isSafeInteger(this.state.next) || this.state.next < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(this.state.nextDay) || !Array.isArray(this.state.archives) || !Array.isArray(this.state.completed)) throw new Error('Invalid compilation state; source data retained');
    for (const archive of this.state.archives) this.state.next = Math.max(this.state.next, compilationNumber(archive.id) + 1);
    // Include previous alpha logs in midnight catch-up.
    const records = await this.app.store.exclusive(() => this.app.store.records());
    const dates = records.filter(r => !r.recovered).map(r => dayMYT(r.receivedAt)).sort();
    if (!this.state.archives.length && dates.length && dates[0] < this.state.nextDay) this.state.nextDay = dates[0];
    await this.discover(); await this.save();
    await this.app.store.compact(new Set(this.state.completed));
    return this;
  }
  save() { return atomicWrite(this.stateFile, JSON.stringify(this.state)); }
  run(operation) { const work = this.tail.then(operation); this.tail = work.catch(() => {}); return work; }
  compile(options = {}) { return this.run(() => this.compilePeriod(options)); }
  async compilePeriod({ date = dayMYT(), recovered = false, snapshot = false, daily = false, supplement = false } = {}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid compilation date');
    if (this.state.pending) await this.finish(this.state.pending);
    const completed = new Set(this.state.completed);
    const selected = await this.app.store.exclusive(async () => (await this.app.store.records()).filter(record => {
      const isOldRecovered = record.recovered && dayMYT(record.timestamp) < dayMYT(record.receivedAt);
      return !completed.has(recordKey(record)) && (recovered ? isOldRecovered && dayMYT(record.timestamp) === date : !isOldRecovered && dayMYT(record.receivedAt) === date);
    }));
    if (recovered && !selected.length) return null;
    const id = compilationId(this.state.next++);
    const type = recovered || supplement ? 'recovered' : selected.some(r => r.kind === 'message') || selected.length ? 'complete' : 'empty';
    const local = new Date(Date.now() + 8 * 3600000).toISOString();
    const time = daily || recovered ? '2359' : local.slice(11, 16).replace(':', '');
    const prefix = type === 'recovered' ? 'RECOVERED-' : type === 'empty' ? 'EMPTY-' : '';
    const [year, month, day] = date.split('-');
    const base = `${prefix}${day}-${month}-${year}-${time}-myt_${id}-${String(crypto.randomInt(10000)).padStart(4, '0')}`;
    const job = { id, date, type, snapshot, daily, base, createdAt: new Date().toISOString(), records: selected };
    this.state.pending = job; await this.save(); return this.finish(job);
  }
  async finish(job) {
    const config = this.app.config, selected = job.records;
    const context = await this.app.store.exclusive(() => this.app.store.records(true));
    const byMessage = new Set(selected.map(r => `${r.accountId}:${r.messageId}`));
    const selectedKeys = new Set(selected.map(recordKey));
    const records = context.filter(r => byMessage.has(`${r.accountId}:${r.messageId}`) && (r.kind === 'message' || r.event?.type === 'MEDIA_SAVED' || selectedKeys.has(recordKey(r))));
    const entries = {}, media = {}, missing = [];
    let bytes = 0;
    const add = (name, content) => {
      content = Buffer.from(content); bytes += content.length;
      if (bytes > config.archive.max_uncompressed_mb * 1024 * 1024) throw new Error('Archive exceeds memory safety limit; source and pending job retained. Increase archive.max_uncompressed_mb or compile smaller periods.');
      entries[name] = content;
    };
    for (const record of records) if (record.event?.type === 'MEDIA_SAVED') {
      const source = record.event.path;
      if (!/^(latest-images|latest-attachments)\/[a-zA-Z0-9_.-]+$/.test(source)) throw new Error('Invalid source media reference');
      if (media[source]) continue;
      const target = `${source.startsWith('latest-images') ? 'images' : 'attachments'}/${path.basename(source)}`;
      try {
        const content = await fs.readFile(path.join(this.root, source));
        if (digest(content) !== record.event.hash) throw new Error('Media hash mismatch');
        add(target, content); media[source] = target;
        if (record.event.preview && /^latest-images\/[\w.-]+$/.test(record.event.preview)) {
          try { add(`images/${path.basename(record.event.preview)}`, await fs.readFile(path.join(this.root, record.event.preview))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; missing.push(source); }
    }
    const conversations = new Map();
    for (const record of records) { const dir = folder(record); if (!conversations.has(dir)) conversations.set(dir, []); conversations.get(dir).push(record); }
    for (const [dir, messages] of conversations) {
      messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.receivedAt.localeCompare(b.receivedAt));
      const formats = render(messages, dir, media);
      for (const [format, content] of Object.entries(formats)) add(`${dir}/chat.${format}`, content);
    }
    const originals = selected.filter(r => r.kind === 'message');
    const counts = { messages: originals.length, text: 0, stickers: 0, images: 0, gifs: 0, attachments: 0,
      reactions: 0, edits: 0, deletions: 0, recovered: originals.filter(r => r.recovered).length,
      self: originals.filter(r => r.self).length, uniqueMedia: Object.keys(media).length,
      duplicateMediaReferences: selected.filter(r => r.event?.duplicate).length, failedMedia: selected.filter(r => r.event?.type === 'MEDIA_FAILED').length + missing.length };
    for (const r of originals) { if (r.isGif) counts.gifs++; else if (r.messageType === 'sticker') counts.stickers++; else if (r.messageType === 'image') counts.images++; else if (r.hasMedia) counts.attachments++; else counts.text++; }
    for (const r of selected) { if (r.event?.type === 'EDITED') counts.edits++; if (r.event?.type === 'DELETED') counts.deletions++; if (r.event?.type === 'REACTION') counts.reactions++; }
    const limits = config.compilation.classification;
    const classification = !counts.messages ? 'No messages compiled.' : counts.messages >= limits.very_large ? 'Very large compilation!' : counts.messages >= limits.large ? 'Large compilation.' : counts.messages >= limits.medium ? 'Medium compilation.' : 'Small compilation.';
    const stat = await fs.statfs(this.root);
    const system = { version: require('../../package.json').version, node: process.version, os: `${os.type()} ${os.release()}`, architecture: os.arch(), cpu: os.cpus()[0]?.model, installedRAM: os.totalmem(), availableRAM: os.freemem(), availableStorage: stat.bavail * stat.bsize, systemUptime: os.uptime(), appUptime: process.uptime() };
    const received = selected.map(r => r.receivedAt).sort();
    const manifest = { schemaVersion: 1, id: job.id, type: job.type, date: job.date, snapshot: job.snapshot, timezone: 'Asia/Kuala_Lumpur', createdAt: job.createdAt,
      start: received[0] || `${job.date}T00:00:00+08:00`, end: received.at(-1) || `${job.date}T23:59:59+08:00`,
      accounts: new Set(records.map(r => r.accountId)).size, conversations: conversations.size, counts, missingMedia: missing, system,
      selectedKeys: [...selectedKeys], files: Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, { sha256: digest(value), size: value.length }])) };
    add('records.jsonl', records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''));
    manifest.files['records.jsonl'] = { sha256: digest(entries['records.jsonl']), size: entries['records.jsonl'].length };
    add('manifest.json', JSON.stringify(manifest, null, 2));
    add('README.md', `# WhatsApp Chat Log of ${job.date.split('-').reverse().join('-')}, ${new Date(job.createdAt).toLocaleTimeString('en-US', { timeZone: 'Asia/Kuala_Lumpur', hour: 'numeric', minute: '2-digit' })}\n\n${classification}\n\ncompiled and logged on NodeJS (${process.version})\n\n${counts.messages} messages compiled:\n\n- ${counts.text} text messages\n- ${counts.stickers} stickers\n- ${counts.images} images\n- ${counts.gifs} gifs\n\nCompilation ID: ${job.id}\n\nType: ${job.type}${job.snapshot ? ' snapshot' : ''}\n\nLogging start: ${stamp(manifest.start)}\n\nLogging end: ${stamp(manifest.end)}\n\nCreated: ${stamp(job.createdAt)}\n\nCounts: ${JSON.stringify(counts)}\n\nAccounts: ${manifest.accounts}; conversations: ${manifest.conversations}\n\nStatus: verified; missing media: ${missing.length}\n\n## System Information\n\n${Object.entries(system).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n`);
    const zipBytes = Buffer.from(await new Promise((resolve, reject) => zip(entries, { level: config.archive.compression_level }, (error, value) => error ? reject(error) : resolve(value))));
    const unpacked = this.unpack(zipBytes);
    for (const [name, content] of Object.entries(entries)) if (!unpacked[name] || digest(unpacked[name]) !== digest(content)) throw new Error('ZIP integrity check failed');
    const encoded = await encode(this.root, zipBytes, config);
    const directory = { complete: 'complete-compilations', empty: 'EMPTY-compilations', recovered: 'RECOVERED-compilations' }[job.type];
    const relative = `compilations/${directory}/${job.base}${encoded.extension}`;
    await atomicWrite(path.join(this.root, relative), encoded.bytes);
    // Verify the actual final on-disk representation before clearing any active record.
    const disk = await decode(this.root, await fs.readFile(path.join(this.root, relative)), relative);
    if (digest(disk) !== digest(zipBytes)) throw new Error('Final archive verification failed');
    const archive = { id: job.id, path: relative, date: job.date, type: job.type, snapshot: job.snapshot, createdAt: job.createdAt, bytes: encoded.bytes.length, sha256: digest(encoded.bytes), counts, synced: false, deleted: false };
    this.state.archives.push(archive);
    if (!job.snapshot) this.state.completed = [...new Set([...this.state.completed, ...selectedKeys])];
    if (job.daily) this.state.nextDay = dayMYT(new Date(`${job.date}T00:00:00+08:00`).getTime() + 86400000);
    this.state.pending = null; await this.save();
    if (!job.snapshot) await this.app.store.compact(selectedKeys);
    this.app.log?.('info', 'COMPILER', `Verified compilation ${job.id} (${counts.messages} messages)`);
    return archive;
  }
  unpack(zip) {
    let total = 0; const max = this.app.config.archive.max_uncompressed_mb * 1024 * 1024;
    return unzipSync(zip, { filter: file => {
      total += file.originalSize;
      if (total > max || !file.name || file.name.includes('..') || file.name.startsWith('/') || file.name.includes('\\')) throw new Error('Unsafe or oversized ZIP');
      return true;
    } });
  }
  async contents(archive) {
    if (!/^compilations\/(complete-compilations|EMPTY-compilations|RECOVERED-compilations)\/[a-zA-Z0-9_.-]+$/.test(archive.path)) throw new Error('Invalid archive path');
    const stat = await fs.stat(path.join(this.root, archive.path));
    if (stat.size > this.app.config.archive.max_uncompressed_mb * 2 * 1024 * 1024) throw new Error('Archive exceeds configured read limit');
    const raw = await fs.readFile(path.join(this.root, archive.path));
    if (archive.sha256 && digest(raw) !== archive.sha256) throw new Error('Archive checksum differs from verified state');
    return this.unpack(await decode(this.root, raw, archive.path));
  }
  async discover() {
    let changed = false;
    for (const directory of ['complete-compilations', 'EMPTY-compilations', 'RECOVERED-compilations']) {
      for (const name of await fs.readdir(path.join(this.root, 'compilations', directory))) {
        const match = /^(?:EMPTY-|RECOVERED-)?(\d{2})-(\d{2})-(\d{4})-\d{4}-myt_([a-z-]+\d{2})-\d{4}\.(?:zip|wclenc)(?:\.b64)?$/.exec(name);
        if (!match) continue;
        const relative = `compilations/${directory}/${name}`;
        if (this.state.archives.some(a => a.path === relative) || (this.state.pending && name.startsWith(this.state.pending.base + '.'))) continue;
        if (this.state.archives.some(a => a.id === match[4])) { this.app.log?.('warn', 'COMPILER', 'An imported archive has a duplicate compilation ID; manual review required'); continue; }
        let manifest, locked = false;
        try { const contents = await this.contents({ path: relative }); manifest = JSON.parse(Buffer.from(contents['manifest.json']).toString()); if (manifest.id !== match[4] || !Number.isSafeInteger(manifest.counts?.messages) || manifest.counts.messages < 0) throw new Error('Invalid imported manifest'); }
        catch { if (!name.includes('.wclenc')) { this.app.log?.('warn', 'COMPILER', 'An invalid imported ZIP was skipped'); continue; } locked = true; }
        let synced = false;
        try { await require('node:util').promisify(require('node:child_process').execFile)('git', ['ls-files', '--error-unmatch', '--', relative], { cwd: this.root, windowsHide: true }); synced = true; } catch { /* Imported local file stays protected from cleanup. */ }
        const raw = await fs.readFile(path.join(this.root, relative)), stat = await fs.stat(path.join(this.root, relative));
        const type = directory.startsWith('EMPTY') ? 'empty' : directory.startsWith('RECOVERED') ? 'recovered' : 'complete';
        this.state.archives.push({ id: match[4], path: relative, date: `${match[3]}-${match[2]}-${match[1]}`, type, snapshot: false, createdAt: stat.mtime.toISOString(), bytes: raw.length, sha256: digest(raw), counts: manifest?.counts || { messages: 0 }, synced, deleted: false, imported: true, locked });
        this.state.next = Math.max(this.state.next, compilationNumber(match[4]) + 1); changed = true;
      }
    }
    if (changed) await this.save();
  }
  async tick(now = Date.now()) {
    if (!this.app.config.archive.enabled) return;
    return this.run(async () => {
      await this.discover();
      if (this.state.pending) await this.finish(this.state.pending);
      const today = dayMYT(now);
      // Bound each tick so a long outage never monopolizes the process.
      for (let n = 0; this.state.nextDay < today && n < 7; n++) {
        await this.compilePeriod({ date: this.state.nextDay, daily: true });
      }
      const completed = new Set(this.state.completed);
      const pending = (await this.app.store.exclusive(() => this.app.store.records())).filter(r => !completed.has(recordKey(r)));
      const dates = [...new Set(pending.filter(r => r.recovered && dayMYT(r.timestamp) < dayMYT(r.receivedAt)).map(r => dayMYT(r.timestamp)))];
      for (const date of dates) await this.compilePeriod({ date, recovered: true });
      const late = [...new Set(pending.filter(r => !(r.recovered && dayMYT(r.timestamp) < dayMYT(r.receivedAt)) && dayMYT(r.receivedAt) < this.state.nextDay && dayMYT(r.receivedAt) < today).map(r => dayMYT(r.receivedAt)))];
      for (const date of late) await this.compilePeriod({ date, supplement: true });
    });
  }
}
module.exports = { Compiler, digest };
