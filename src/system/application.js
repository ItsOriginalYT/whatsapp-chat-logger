'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { setup } = require('./setup');
const { createRuntime, readJson } = require('../storage/files');
const { createLogger } = require('./logger');
const { acquireLock } = require('./lock');
const { MessageStore } = require('../storage/message-store');
const { MediaStore } = require('../media/store');
const { Accounts } = require('../whatsapp/accounts');
const { commandHandler } = require('../console/commands');
const { startConsole } = require('../console');
const { version } = require('../../package.json');
const { Compiler } = require('../compiler');
const { Repository } = require('../git');
const { Website } = require('../website');
const { Monitor } = require('../monitoring');
const { Notifications } = require('../notifications');
const { retention } = require('../storage/retention');

async function run(root, flags) {
  await createRuntime(root);
  const unlock = await acquireLock(root);
  const app = { root, flags, safeMode: flags.has('--safe-mode') };
  let terminal, controlTimer, serviceTimer, stopPromise, serviceTask;
  const signals = [];
  let resolveStopped;
  const stopped = new Promise(resolve => { resolveStopped = resolve; });
  const writeLog = createLogger(root);
  const log = (level, component, message) => { if (level === 'error') app.errorCount = (app.errorCount || 0) + 1; writeLog(level, component, message); };
  app.requestStop = (reason, code = 0) => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      clearInterval(controlTimer); terminal?.close();
      clearInterval(serviceTimer);
      try {
        log('info', 'SYSTEM', `Stopping (${reason})`);
        await app.website?.close();
        // Drain queued console mutations before destroying clients and flushing storage.
        await terminal?.drain();
        await serviceTask;
        await app.accounts?.close();
        await app.compiler?.tail;
        await app.repository?.tail;
        await app.notifications?.tail;
        await app.store?.close();
      } catch { code = 1; console.error('Shutdown encountered a storage error; inspect local data before restart.'); }
      finally {
        for (const [signal, handler] of signals) process.removeListener(signal, handler);
        try { await unlock(); } catch { code = 1; }
        process.exitCode = code; resolveStopped();
      }
    })();
    return stopPromise;
  };
  try {
    console.log(`WhatsApp Chat Logger — WCL v0\nVersion ${version}`);
    if (flags.has('--debug')) log('debug', 'SYSTEM', `Node ${process.versions.node}, ${process.platform}/${process.arch}, PID ${process.pid}`);
    app.config = await setup(root, { interactive: process.stdin.isTTY });
    log('info', 'CONFIG', 'Validated config.toml and generated config.json');
    if (flags.has('--setup')) {
      console.log('Setup complete. Run start.cmd, open http://localhost:9064, then change the initial password and link authorized WhatsApp accounts.');
      await app.requestStop('setup complete'); return;
    }
    app.store = await new MessageStore(root).open();
    app.log = log;
    app.media = new MediaStore(root, app.config.media.max_download_mb, app.config.media.preview);
    app.accounts = await new Accounts({ root, config: app.config, store: app.store, media: app.media, log: (level, component, message) => {
      log(level, component, message);
      const event = component === 'AUTH' && message.includes('disconnected') ? 'disconnect' : component === 'RECOVERY' ? 'recovery' : null;
      if (event) void app.notifications?.send(event, message).catch(() => log('error', 'EMAIL', 'Notification failed'));
    },
      onFatal: () => { void app.requestStop('persistent storage failure', 1); } }).open();
    app.compiler = await new Compiler(app).open();
    app.repository = new Repository(app);
    app.notifications = new Notifications(app);
    app.monitor = new Monitor(app); await app.monitor.sample();
    const execute = commandHandler(app); app.execute = execute;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
      const handler = () => { void app.requestStop(signal); };
      process.on(signal, handler); signals.push([signal, handler]);
    }
    for (const event of ['uncaughtException', 'unhandledRejection']) {
      const handler = () => { void app.notifications.send('crash', 'Unexpected application error; WCL is stopping.').catch(() => {}); void app.requestStop('unexpected application error', 1); };
      process.on(event, handler); signals.push([event, handler]);
    }
    const controlFile = path.join(root, 'system', 'control.json');
    // Keep a stop request sent during setup; remove only requests for an older PID.
    const initialRequest = await readJson(controlFile, null);
    if (initialRequest && initialRequest.pid !== process.pid) await fs.unlink(controlFile);
    let polling = false;
    controlTimer = setInterval(async () => {
      if (polling || stopPromise) return;
      polling = true;
      try {
        const request = await readJson(controlFile, null);
        if (request?.pid === process.pid && ['stop', 'restart'].includes(request.action)) {
          await fs.unlink(controlFile);
          if (request.action === 'restart' && !process.env.WCL_SUPERVISED) log('warn', 'SYSTEM', 'Restart requires the launcher');
          else void app.requestStop(request.action, request.action === 'restart' ? 75 : 0);
        }
      } catch { log('warn', 'SYSTEM', 'Invalid local control request'); }
      finally { polling = false; }
    }, 500);
    if (!app.safeMode && !flags.has('--no-whatsapp') && app.config.whatsapp.enabled) app.accounts.start();
    else log('info', 'SYSTEM', 'WhatsApp is disabled for this run');
    if (app.config.website.enabled && !flags.has('--no-web')) {
      app.website = await new Website(app).open();
      log('info', 'WEB', `Listening on ${app.config.website.host}:${app.website.server.address().port}`);
    }
    let lastSync = 0, lastUpdate = 0, lastRetention = 0;
    const services = async () => {
      const attempt = async (event, operation) => { try { await operation(); } catch (error) { log('error', 'SYSTEM', `${event}: ${error.message}`); await app.notifications.send(event, `WCL event: ${event}. Inspect local system logs.`).catch(() => {}); } };
      await attempt('monitoring_failure', () => app.monitor.sample());
      if (app.safeMode || stopPromise) return;
      await attempt('compilation_failure', () => app.compiler.tick());
      await attempt('media_failure', () => app.accounts.retryMedia());
      const now = Date.now();
      if (now - lastRetention > 60000) { lastRetention = now; await attempt('storage_failure', async () => { app.storageStatus = await retention(app); }); }
      if (app.config.repository.enabled && app.config.repository.auto_push && !flags.has('--no-git') && now - lastSync > app.config.repository.retry_interval_seconds * 1000) { lastSync = now; await attempt('git_failure', () => app.repository.sync()); }
      if (app.config.updates.enabled && !flags.has('--no-git') && now - lastUpdate > app.config.updates.interval_seconds * 1000) { lastUpdate = now; await attempt('update_failure', async () => { const update = await app.repository.checkUpdates(); if (update.files.length && app.config.updates.auto_install) await app.repository.installUpdate(); }); }
    };
    const heartbeat = () => { if (serviceTask || stopPromise) return; serviceTask = services().finally(() => { serviceTask = null; }); };
    serviceTimer = setInterval(heartbeat, 10000); heartbeat();
    log('info', 'SYSTEM', 'Initialization complete');
    if (!app.accounts.list().length) console.log('No accounts linked. Type accounts add to display a QR code.');
    if (app.config.console.enabled && process.stdin.isTTY) terminal = startConsole(execute);
    await stopped;
  } catch (error) {
    console.error(error.message);
    await app.requestStop('initialization failed', 1);
  }
}
module.exports = { run };
