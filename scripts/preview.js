'use strict';
// An isolated synthetic workspace for browser QA. Never uses real config or sessions.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { setup } = require('../src/system/setup');
const { MessageStore } = require('../src/storage/message-store');
const { normalize } = require('../src/whatsapp/normalize');
const { Compiler } = require('../src/compiler');
const { Repository } = require('../src/git');
const { Monitor } = require('../src/monitoring');
const { Website } = require('../src/website');
const { commandHandler } = require('../src/console/commands');
async function createDemo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wcl-preview-'));
  for (const name of ['config.example.toml', 'users.example.yml']) await fs.copyFile(path.join(__dirname, '..', name), path.join(root, name));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const config = await setup(root); config.website.host = '127.0.0.1'; config.website.port = 0;
  const app = { root, config, safeMode: true, flags: new Set(), log: () => {} };
  app.store = await new MessageStore(root).open();
  const conversations = [['60123456789@c.us', 'Avery', 'The files are ready for review.'], ['120000000@g.us', 'Project notes', 'Let’s keep the next release focused and reliable.']];
  for (const [id, name, text] of conversations) for (let n = 0; n < 4; n++) {
    const message = { id: `${id}:${n}`, timestamp: Math.floor(Date.now() / 1000) - (8 - n) * 60, from: id, to: id, fromMe: n % 2 === 1, type: 'chat', body: n === 3 ? '<script>window.untrustedContentExecuted=true</script>' : text };
    await app.store.append(normalize('account-aa00', message, { chat: { id, name, isGroup: id.endsWith('@g.us') } }));
  }
  app.compiler = await new Compiler(app).open(); await app.compiler.compile({ snapshot: true });
  app.repository = new Repository(app); app.accounts = { list: () => [{ id: 'account-aa00', enabled: false, status: 'disconnected', lastRecoveryAt: null }] };
  app.monitor = new Monitor(app); await app.monitor.sample();
  app.execute = commandHandler(app); app.website = await new Website(app).open();
  const close = async () => {
    await app.website.close(); await app.compiler.tail; await app.store.close();
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('wcl-preview-')) throw new Error('Unsafe preview cleanup');
    await fs.rm(root, { recursive: true, force: true });
  };
  return { app, url: `http://127.0.0.1:${app.website.server.address().port}`, close };
}
if (require.main === module) createDemo().then(demo => {
  console.log(`Synthetic preview: ${demo.url}\nLogin: Administrator / 1234567890 (must change in this temporary workspace)`);
  const close = () => { void demo.close().then(() => process.exit(0)); }; process.on('SIGINT', close); process.on('SIGTERM', close);
});
module.exports = { createDemo };
