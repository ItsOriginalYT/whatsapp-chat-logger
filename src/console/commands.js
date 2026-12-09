'use strict';
const { loadConfig } = require('../config');
const { statfs } = require('node:fs/promises');
const { version } = require('../../package.json');

const help = [
  'help | version | status | stats | storage status',
  'accounts list | accounts add | accounts disconnect <id> | accounts reconnect <id>',
  'config validate | config reload (disconnect all accounts first)',
  'stop | restart (start.cmd / launcher only) | clear',
  'compile | compile --snapshot | sync | update check | update install'
].join('\n');

function commandHandler(app) {
  return async input => {
    const words = String(input).trim().split(/\s+/);
    const command = words.join(' ');
    if (!command) return '';
    if (command === 'help') return help;
    if (command === 'version') return `WCL v0 — ${version}`;
    if (command === 'status') return JSON.stringify({ version, safeMode: app.safeMode,
      uptimeSeconds: Math.floor(process.uptime()), accounts: app.accounts.list(),
      website: Boolean(app.website), git: app.repository?.status || 'disabled' }, null, 2);
    if (command === 'stats') return JSON.stringify({ persistedRecords: app.store.count,
      messages: app.store.messageCount, events: app.store.eventCount }, null, 2);
    if (command === 'accounts list') return JSON.stringify(app.accounts.list(), null, 2);
    if (command === 'compile' || command === 'compile --snapshot') {
      if (!app.compiler) throw new Error('Compiler is unavailable');
      await app.compiler.tick();
      const archive = await app.compiler.compile({ snapshot: command.endsWith('--snapshot') });
      return `Verified ${archive.path}`;
    }
    if (command === 'sync') return JSON.stringify(await app.repository.sync());
    if (command === 'update check') return JSON.stringify(await app.repository.checkUpdates(), null, 2);
    if (command === 'update install') return JSON.stringify(await app.repository.installUpdate());
    if (command === 'accounts add') {
      if (app.safeMode || !app.config.whatsapp.enabled || app.flags.has('--no-whatsapp')) throw new Error('WhatsApp is disabled for this run');
      return `Added ${await app.accounts.add()}`;
    }
    if (words[0] === 'accounts' && words.length === 3 && ['disconnect', 'reconnect'].includes(words[1])) {
      if (words[1] === 'reconnect' && (app.safeMode || !app.config.whatsapp.enabled || app.flags.has('--no-whatsapp'))) throw new Error('WhatsApp is disabled for this run');
      await app.accounts[words[1]](words[2]); return 'Account updated';
    }
    if (command === 'config validate') { await loadConfig(app.root, { generate: false }); return 'Configuration is valid'; }
    if (command === 'config reload') {
      if (app.accounts.clients.size || app.accounts.tasks.size || app.accounts.timers.size) throw new Error('Disconnect all accounts before reloading configuration');
      const next = await loadConfig(app.root);
      if (JSON.stringify(next.website) !== JSON.stringify(app.config.website)) throw new Error('Website settings changed: restart to apply configuration');
      app.config = next;
      app.accounts.config = app.config; app.media.maxBytes = app.config.media.max_download_mb * 1024 * 1024;
      app.media.preview = app.config.media.preview;
      return 'Configuration reloaded; console changes take effect after restart';
    }
    if (command === 'storage status') {
      const storage = await statfs(app.root);
      return JSON.stringify({ totalBytes: storage.blocks * storage.bsize,
        availableBytes: storage.bavail * storage.bsize, automaticDeletion: false }, null, 2);
    }
    if (command === 'clear') { console.clear(); return ''; }
    if (command === 'stop') { app.requestStop('console'); return 'Stopping WCL...'; }
    if (command === 'restart') {
      if (!process.env.WCL_SUPERVISED) throw new Error('Restart requires start.cmd or node scripts/launcher.js');
      app.requestStop('restart', 75); return 'Restarting WCL...';
    }
    throw new Error('Unknown command. Type help. Commands are never passed to a shell.');
  };
}
module.exports = { commandHandler };
