'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const toml = require('@iarna/toml');
const { Users } = require('../auth/users');
const { Files } = require('./files');
const { loadConfig, validate, mergeDefaults } = require('../config');
const { atomicWrite } = require('../storage/files');
const { digest } = require('../compiler');
const { recordKey } = require('../storage/message-store');
function fail(code, message) { const error = new Error(message); error.status = code; throw error; }
async function body(req, maximum = 24 * 1024 * 1024) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > maximum) fail(413, 'Request too large'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { fail(400, 'Invalid JSON'); }
}
class Website {
  constructor(app) { this.app = app; this.sessions = new Map(); this.attempts = new Map(); this.files = new Files(app.root); }
  async open() {
    this.users = await new Users(this.app.root).load();
    this.server = http.createServer((req, res) => { void this.handle(req, res); });
    this.server.requestTimeout = 30000; this.server.headersTimeout = 10000;
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.app.config.website.port, this.app.config.website.host, resolve); });
    return this;
  }
  async close() { if (!this.server) return; this.server.closeIdleConnections(); await new Promise(resolve => this.server.close(resolve)); this.sessions.clear(); }
  json(res, data, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
  cookie(res, token, clear = false) {
    res.setHeader('Set-Cookie', `wcl_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${clear ? 0 : this.app.config.website.session_timeout_minutes * 60}${this.app.config.website.secure_cookie ? '; Secure' : ''}`);
  }
  async handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, 'http://localhost'), pathname = url.pathname;
      const host = new URL(`http://${req.headers.host}`).hostname;
      if (!['localhost', '[::1]', os.hostname().toLowerCase(), this.app.config.website.host].includes(host.toLowerCase()) && !net.isIP(host)) fail(403, 'Untrusted host');
      if (req.method !== 'GET' && req.headers.origin !== `http${this.app.config.website.secure_cookie ? 's' : ''}://${req.headers.host}`) fail(403, 'Invalid request origin');
      if (req.method === 'GET' && ['/', '/app.js', '/style.css'].includes(pathname)) {
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css' : 'text/javascript');
        res.end(await fs.readFile(path.join(__dirname, '../../public', file))); return;
      }
      await this.users.load();
      const data = req.method === 'GET' ? {} : await body(req, pathname === '/api/files' ? 24 * 1024 * 1024 : 1024 * 1024);
      const ip = req.socket.remoteAddress;
      if (pathname === '/api/login' && req.method === 'POST') {
        const now = Date.now();
        for (const [key, value] of this.attempts) if (value.until < now) this.attempts.delete(key);
        if (this.attempts.size > 1024) fail(429, 'Too many login attempts');
        const attempt = this.attempts.get(ip) || { count: 0, until: now + 900000 };
        attempt.count++; this.attempts.set(ip, attempt); if (attempt.count > 10) fail(429, 'Try again in 15 minutes');
        if (typeof data.password !== 'string' || data.password.length > 256) fail(401, 'Invalid username or password');
        const user = this.users.authenticate(data.username, data.password);
        if (!user) fail(401, 'Invalid username or password');
        const mustChange = user.require_password_change || require('../auth/password').verifyPassword('1234567890', user.password_hash);
        if (mustChange && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) fail(403, 'Change the initial password on localhost before LAN login');
        for (const [key, session] of this.sessions) if (session.expires < now) this.sessions.delete(key);
        if (this.sessions.size >= 1000) fail(429, 'Too many sessions');
        const token = crypto.randomBytes(32).toString('hex'), csrf = crypto.randomBytes(24).toString('hex');
        this.sessions.set(digest(token), { username: user.name, csrf, passwordHash: user.password_hash, expires: now + this.app.config.website.session_timeout_minutes * 60000, mustChange });
        this.cookie(res, token); this.json(res, { username: user.name, csrf, mustChange }); return;
      }
      const token = /(?:^|;\s*)wcl_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      const session = token && this.sessions.get(digest(token));
      const user = session && this.users.find(session.username);
      if (!session || session.expires < Date.now() || !user?.enabled || user.password_hash !== session.passwordHash) fail(401, 'Sign in required');
      if (req.method !== 'GET' && req.headers['x-csrf-token'] !== session.csrf) fail(403, 'Invalid CSRF token');
      if (pathname === '/api/me' && req.method === 'GET') { this.json(res, { username: user.name, csrf: session.csrf, mustChange: session.mustChange, permissions: this.users.public().users[user.name] }); return; }
      if (pathname === '/api/logout' && req.method === 'POST') { this.sessions.delete(digest(token)); this.cookie(res, '', true); this.json(res, { ok: true }); return; }
      if (pathname === '/api/password' && req.method === 'POST') {
        if (!this.users.authenticate(user.name, data.currentPassword)) fail(403, 'Current password is incorrect');
        await this.users.password(user.name, data.password); this.sessions.clear(); this.cookie(res, '', true); this.json(res, { ok: true }); return;
      }
      if (session.mustChange) fail(403, 'Change your initial password first');
      const check = permission => { if (!this.users.can(user, permission)) fail(403, `Permission required: ${permission}`); };
      const app = this.app;
      if (pathname === '/api/status' && req.method === 'GET') {
        check('dashboard.view'); this.json(res, { version: require('../../package.json').version, safeMode: app.safeMode, accounts: app.accounts.list(), stats: { messages: app.store.messageCount, events: app.store.eventCount }, git: app.repository.status, updates: app.repository.update || null, archives: app.compiler.state.archives.filter(a => !a.deleted).length }); return;
      }
      if (pathname === '/api/monitoring' && req.method === 'GET') { check('monitoring.view'); this.json(res, { samples: app.monitor.samples, storage: app.storageStatus, connections: app.monitor.connectionHistory || [] }); return; }
      if (pathname === '/api/accounts' && req.method === 'GET') { check('accounts.view'); this.json(res, app.accounts.list()); return; }
      if (pathname === '/api/qr' && req.method === 'GET') { check('accounts.manage'); const item = app.accounts.qrCodes?.get(url.searchParams.get('id')); this.json(res, item && item.expires > Date.now() ? { image: await require('qrcode').toDataURL(item.value, { width: 300 }) } : { image: null }); return; }
      if (pathname === '/api/archives' && req.method === 'GET') { check('compilations.view'); this.json(res, app.compiler.state.archives.filter(a => !a.deleted)); return; }
      if (pathname === '/api/archive' && req.method === 'GET') {
        check('compilations.view'); const archive = app.compiler.state.archives.find(a => a.id === url.searchParams.get('id') && !a.deleted); if (!archive) fail(404, 'Archive not found');
        const entry = url.searchParams.get('entry');
        if (url.searchParams.has('download') && !entry) { check('files.download'); const raw = await fs.readFile(path.join(app.root, archive.path)); res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', `attachment; filename="${path.basename(archive.path)}"`); res.end(raw); return; }
        const contents = await app.compiler.contents(archive);
        if (!entry) { this.json(res, Object.entries(contents).map(([name, bytes]) => ({ name, size: bytes.length }))); return; }
        if (!Object.hasOwn(contents, entry)) fail(404, 'Entry not found');
        check('files.download'); this.sendFile(res, entry, contents[entry], url.searchParams.has('download')); return;
      }
      if (pathname === '/api/messages' && req.method === 'GET') {
        check('messages.view'); const query = (url.searchParams.get('q') || '').toLowerCase(), conversation = url.searchParams.get('conversation'), account = url.searchParams.get('account'), date = url.searchParams.get('date');
        const unique = new Map((await app.store.exclusive(() => app.store.records(true))).map(r => [recordKey(r), r]));
        if (url.searchParams.get('archives') === 'true') {
          check('compilations.view');
          for (const archive of app.compiler.state.archives.filter(a => !a.deleted && (!date || a.date === date))) {
            const contents = await app.compiler.contents(archive); const records = Buffer.from(contents['records.jsonl'] || []).toString('utf8');
            for (const line of records.split('\n').filter(Boolean)) {
              const r = JSON.parse(line); delete r.mediaUrl;
              if (r.event?.type === 'MEDIA_SAVED') {
                const entry = `${String(r.event.path).startsWith('latest-images/') ? 'images' : 'attachments'}/${path.basename(String(r.event.path))}`;
                if (Object.hasOwn(contents, entry)) r.mediaUrl = `/api/archive?${new URLSearchParams({ id: archive.id, entry })}`;
              }
              unique.set(recordKey(r), r);
            }
          }
        }
        const rows = [...unique.values()].filter(r => (!account || r.accountId === account) && (!conversation || r.conversationId === conversation) && (!date || require('../system/time').dayMYT(r.timestamp) === date) && (!query || JSON.stringify(r).toLowerCase().includes(query)));
        rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0), limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
        this.json(res, { total: rows.length, rows: rows.slice(Math.max(0, rows.length - offset - limit), rows.length - offset) }); return;
      }
      if (pathname === '/api/media' && req.method === 'GET') {
        check('messages.view'); const relative = url.searchParams.get('path');
        if (!/^(latest-images|latest-attachments)\/[\w.-]+$/.test(relative || '')) fail(400, 'Invalid media path');
        check('files.download'); this.sendFile(res, relative, await fs.readFile(path.join(app.root, relative)), false); return;
      }
      if (pathname === '/api/config' && req.method === 'GET') { check('config.manage'); this.json(res, { toml: await fs.readFile(path.join(app.root, 'config.toml'), 'utf8') }); return; }
      if (pathname === '/api/config' && req.method === 'POST') {
        check('config.manage'); if (typeof data.toml !== 'string') fail(400, 'TOML required');
        const defaults = toml.parse(await fs.readFile(path.join(app.root, 'config.example.toml'), 'utf8'));
        validate(mergeDefaults(defaults, toml.parse(data.toml)), defaults);
        await atomicWrite(path.join(app.root, 'system/config-backup.toml'), await fs.readFile(path.join(app.root, 'config.toml')));
        await atomicWrite(path.join(app.root, 'config.toml'), data.toml); await loadConfig(app.root); this.json(res, { restartRequired: true }); return;
      }
      if (pathname === '/api/users' && req.method === 'GET') { check('users.manage'); this.json(res, this.users.public()); return; }
      if (pathname === '/api/users' && req.method === 'POST') { check('users.manage'); await this.users.replace(data); this.sessions.clear(); this.json(res, { ok: true }); return; }
      if (pathname === '/api/files' && req.method === 'GET') { check('files.view'); const relative = url.searchParams.get('path') || ''; if (url.searchParams.has('read')) { check('files.download'); this.sendFile(res, relative, await this.files.read(relative), url.searchParams.has('download')); } else this.json(res, await this.files.list(relative)); return; }
      if (pathname === '/api/files' && req.method === 'POST') {
        if (data.action === 'delete') { check('files.delete'); await this.files.remove(data.path); }
        else { check(data.action === 'upload' ? 'files.upload' : 'files.edit'); if (typeof data.content !== 'string') fail(400, 'File content required'); await this.files.write(data.path, Buffer.from(data.content, data.action === 'upload' ? 'base64' : 'utf8')); }
        this.json(res, { ok: true }); return;
      }
      if (pathname === '/api/logs' && req.method === 'GET') {
        check('logs.view'); const names = (await fs.readdir(path.join(app.root, 'system-logs'))).filter(n => /^[\d-]+\.jsonl$/.test(n)).sort();
        const file = names.at(-1); const text = file ? await fs.readFile(path.join(app.root, 'system-logs', file), 'utf8') : '';
        this.json(res, text.split('\n').filter(Boolean).slice(-300).map(JSON.parse)); return;
      }
      if (pathname === '/api/command' && req.method === 'POST') {
        const command = String(data.command || '').trim();
        const permission = /^(compile)( |$)/.test(command) ? 'compilations.manage' : /^sync$/.test(command) ? 'git.manage' : /^accounts (add|disconnect|reconnect)/.test(command) ? 'accounts.manage' : /^update /.test(command) ? 'updates.manage' : /^(stop|restart)$/.test(command) ? 'system.manage' : 'console.execute';
        check(permission); const result = await app.execute(command); this.json(res, { result }); return;
      }
      fail(404, 'Not found');
    } catch (error) {
      const status = error.status || (error.code === 'ENOENT' ? 404 : 400);
      if (!res.headersSent) this.json(res, { error: error.status ? error.message : 'Operation failed. Check inputs and local system logs.' }, status); else res.end();
    }
  }
  sendFile(res, name, bytes, download) {
    const ext = path.extname(name).toLowerCase();
    const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8', '.jsonl': 'text/plain; charset=utf-8' };
    res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
    if (download || !types[ext]) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(name).replace(/[^a-zA-Z0-9_.-]/g, '_')}"`);
    res.end(Buffer.from(bytes));
  }
}
module.exports = { Website };
