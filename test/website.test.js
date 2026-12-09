'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fixture, message } = require('./helpers');
const { setup } = require('../src/system/setup');
const { MessageStore } = require('../src/storage/message-store');
const { normalize } = require('../src/whatsapp/normalize');
const { Compiler } = require('../src/compiler');
const { Repository } = require('../src/git');
const { Website } = require('../src/website');
const { Users, permitted } = require('../src/auth/users');
const { Files } = require('../src/website/files');
async function create(t) {
  const app = await fixture(t); execFileSync('git', ['init', '--quiet'], { cwd: app.root }); await setup(app.root);
  app.config.website.host = '127.0.0.1'; app.config.website.port = 0; app.safeMode = true; app.flags = new Set();
  app.store = await new MessageStore(app.root).open(); app.compiler = await new Compiler(app).open(); app.repository = new Repository(app); app.accounts = { list: () => [] }; app.monitor = { samples: [] };
  app.execute = async command => command; app.website = await new Website(app).open();
  const url = `http://127.0.0.1:${app.website.server.address().port}`; let cookie = '', csrf = '';
  const request = async (endpoint, value, extra = {}) => {
    const response = await fetch(url + '/api/' + endpoint, { method: value === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, Origin: url, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...extra }, ...(value !== undefined ? { body: JSON.stringify(value) } : {}) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  };
  const login = async (password = '1234567890', username = 'Administrator') => { const response = await request('login', { username, password }); const data = await response.json(); csrf = data.csrf; return { response, data }; };
  return { app, request, login, close: async () => { await app.website.close(); await app.store.close(); } };
}
test('authentication, forced password change, CSRF, sessions and message/archive endpoints', async t => {
  const { app, request, login, close } = await create(t);
  try {
    assert.equal((await request('messages')).status, 401);
    const initial = await login(); assert.ok(initial.data.mustChange); assert.equal((await request('status')).status, 403);
    assert.equal((await request('password', { currentPassword: '1234567890', password: 'New-test-password-2026' }, { 'X-CSRF-Token': 'wrong' })).status, 403);
    assert.equal((await request('password', { currentPassword: '1234567890', password: 'New-test-password-2026' })).status, 200);
    assert.equal((await request('status')).status, 401); await login('New-test-password-2026');
    assert.equal((await request('status')).status, 200);
    const original = normalize('account-aa00', message()); await app.store.append(original);
    const ref = await new (require('../src/media/store').MediaStore)(app.root, 1).save({ mimetype: 'image/png', data: Buffer.from('Synthetic archive media').toString('base64') }, original);
    await app.store.append({ ...original, kind: 'event', event: { type: 'MEDIA_SAVED', ...ref } });
    const archive = await app.compiler.compile();
    await fs.unlink(path.join(app.root, ref.path));
    const messages = await (await request('messages?archives=true')).json(); assert.equal(messages.total, 2);
    const mediaMessage = messages.rows.find(r => r.event?.type === 'MEDIA_SAVED'); assert.match(mediaMessage.mediaUrl, /^\/api\/archive\?/);
    const restored = await request(mediaMessage.mediaUrl.slice('/api/'.length)); assert.equal(await restored.text(), 'Synthetic archive media');
    const entries = await (await request('archive?id=' + archive.id)).json(); assert.ok(entries.some(e => e.name === 'manifest.json'));
    assert.equal((await request('files', { action: 'edit', path: '../users.yml', content: 'no' })).status, 400);
    assert.equal((await request('files', { action: 'edit', path: 'notes.txt', content: '<script>untrusted</script>' })).status, 200);
    const file = await request('files?read=1&path=notes.txt'); assert.match(file.headers.get('content-type'), /text\/plain/);
    assert.equal((await request('command', { command: 'status' }, { Origin: 'https://evil.example' })).status, 403);
  } finally { await close(); }
});
test('role aliases, direct denials, session invalidation and read-only backend enforcement', async t => {
  const { app, request, login, close } = await create(t);
  try {
    await app.website.users.password('Administrator', 'New-test-password-2026'); const data = app.website.users.public();
    data.users.Reader = { enabled: true, roles: ['User'], permissions: ['files.*', '!files.edit'], password: 'Reader-password-2026' };
    await app.website.users.replace(data);
    const user = app.website.users.find('reader'); assert.equal(permitted(app.website.users.data, user, 'files.edit'), false); assert.equal(permitted(app.website.users.data, user, 'files.download'), true);
    await login('Reader-password-2026', 'Reader'); assert.equal((await request('status')).status, 200);
    assert.equal((await request('files', { action: 'edit', path: 'bad.txt', content: 'bad' })).status, 403);
    assert.equal((await request('command', { command: 'stop' })).status, 403);
    assert.equal((await request('config')).status, 403); assert.equal((await request('users')).status, 403);
    await app.website.users.password('Reader', 'Changed-reader-password-2026'); assert.equal((await request('me')).status, 401);
    const collision = app.website.users.public(); collision.roles.Default.aliases.push('ADMIN'); await assert.rejects(app.website.users.replace(collision), /collision/);
  } finally { await close(); }
});
test('workspace rejects traversal and links to protected directories', async t => {
  const { root } = await fixture(t); const files = new Files(root);
  await assert.rejects(files.resolve('../users.yml')); await assert.rejects(files.resolve('folder/../../config.toml')); await assert.rejects(files.resolve('x\\..\\file'));
  await files.write('folder/test.txt', Buffer.from('safe')); assert.equal((await files.read('folder/test.txt')).toString(), 'safe');
  await assert.rejects(files.remove(''));
  await assert.rejects(files.resolve('file.txt:hidden')); await assert.rejects(files.resolve('CON.txt'));
  if (process.platform !== 'win32') { await fs.symlink(path.dirname(root), path.join(files.root, 'linked')); await assert.rejects(files.read('linked/file')); }
});

test('initial password is refused over a non-loopback interface', async t => {
  const address = Object.values(require('node:os').networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal)?.address;
  if (!address) { t.skip('No LAN interface available'); return; }
  const { app, close } = await create(t);
  await app.website.close(); app.config.website.host = '0.0.0.0'; app.website = await new Website(app).open();
  try {
    const url = `http://${address}:${app.website.server.address().port}`;
    const response = await fetch(url + '/api/login', { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Administrator', password: '1234567890' }) });
    assert.equal(response.status, 403); assert.match((await response.json()).error, /localhost/);
  } finally { await close(); }
});
