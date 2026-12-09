'use strict';
const path = require('node:path');
const { atomicWrite, readJson } = require('../storage/files');
const { normalize, allowed, serialized } = require('./normalize');

function timeout(promise, milliseconds = 30000) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Operation timed out')), milliseconds);
  })]).finally(() => clearTimeout(timer));
}

function defaultFactory(root, id, config) {
  const { Client, LocalAuth } = require('whatsapp-web.js');
  return new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(root, 'session', id) }),
    puppeteer: { headless: config.whatsapp.headless,
      ...(config.whatsapp.browser_path ? { executablePath: config.whatsapp.browser_path } : {}) },
    webVersionCache: { type: 'local', path: path.join(root, 'system', 'web-cache') }
  });
}

class Accounts {
  constructor({ root, config, store, media, log, onFatal, factory = defaultFactory, qr }) {
    Object.assign(this, { root, config, store, media, log, onFatal, factory });
    this.qr = qr || ((id, value) => {
      console.log(`\nLink ${id} in WhatsApp > Linked devices:`);
      require('qrcode-terminal').generate(value, { small: true });
    });
    this.filename = path.join(root, 'system', 'accounts.json');
    this.clients = new Map(); this.statuses = new Map(); this.tasks = new Set();
    this.timers = new Map(); this.chatCache = new Map(); this.closing = false;
    this.inflight = new Map();
    this.qrCodes = new Map(); this.mediaRetryTail = Promise.resolve();
    this.stateTail = Promise.resolve();
  }
  async open() {
    this.state = await readJson(this.filename, { next: 0, accounts: [] });
    this.mediaRetries = await readJson(path.join(this.root, 'system/media-retries.json'), {});
    if (!Number.isInteger(this.state.next) || this.state.next < 0 || !Array.isArray(this.state.accounts)
      || this.state.accounts.some(account => !/^account-[a-z]{2}\d{2}$/.test(account.id) || typeof account.enabled !== 'boolean')
      || new Set(this.state.accounts.map(account => account.id)).size !== this.state.accounts.length) throw new Error('Invalid account registry');
    return this;
  }
  save() {
    const data = JSON.stringify(this.state, null, 2);
    const work = this.stateTail.then(() => atomicWrite(this.filename, `${data}\n`));
    this.stateTail = work.catch(() => {});
    return work;
  }
  list() { return this.state.accounts.map(account => ({ ...account, status: this.statuses.get(account.id) || 'disconnected' })); }
  track(promise) {
    const task = Promise.resolve(promise).catch(error => {
      if (this.store.failure) this.onFatal(error);
      else this.log('error', 'WHATSAPP', `Operation failed (${error.code || error.name}); original records retained`);
    }).finally(() => this.tasks.delete(task));
    this.tasks.add(task);
    return task;
  }
  async add() {
    const number = this.state.next++;
    if (number >= 67600) throw new Error('Account ID capacity reached');
    const letters = Math.floor(number / 100);
    const id = `account-${String.fromCharCode(97 + Math.floor(letters / 26))}${String.fromCharCode(97 + letters % 26)}${String(number % 100).padStart(2, '0')}`;
    if (this.state.accounts.some(account => account.id === id)) throw new Error('Account counter collision');
    this.state.accounts.push({ id, enabled: true, lastRecoveryAt: null });
    await this.save(); this.connect(id); return id;
  }
  start() {
    for (const account of this.state.accounts) if (account.enabled) this.connect(account.id);
  }
  connect(id) {
    if (this.closing || this.clients.has(id)) return;
    const account = this.state.accounts.find(item => item.id === id);
    if (!account) throw new Error('Unknown account ID');
    clearTimeout(this.timers.get(id)); this.timers.delete(id);
    const client = this.factory(this.root, id, this.config);
    this.clients.set(id, client); this.statuses.set(id, 'connecting');
    const active = () => !this.closing && this.clients.get(id) === client;
    const on = (event, handler) => client.on(event, (...args) => {
      if (active()) this.track(Promise.resolve().then(() => handler(...args)));
    });
    on('qr', value => { this.statuses.set(id, 'awaiting_qr'); this.qrCodes.set(id, { value, expires: Date.now() + 60000 }); this.qr(id, value); });
    on('authenticated', () => { this.statuses.set(id, 'authenticated'); });
    on('ready', async () => {
      this.statuses.set(id, 'connected'); this.log('info', 'AUTH', `${id} connected`);
      this.qrCodes.delete(id);
      account.whatsappId = serialized(client.info?.wid);
      await this.recover(id, client, active);
    });
    on('auth_failure', async () => {
      this.statuses.set(id, 'authentication_failed');
      this.log('error', 'AUTH', `${id} authentication failed; reconnect manually`);
      await this.release(id, client);
    });
    on('disconnected', async () => {
      this.log('warn', 'AUTH', `${id} disconnected`);
      await this.release(id, client);
      this.schedule(id);
    });
    on('message_create', message => this.ingest(id, message));
    on('message_edit', (message, body, previousBody) => this.event(id, message, { type: 'EDITED', body, previousBody }));
    on('message_revoke_everyone', (message, previous) => this.event(id, message, { type: 'DELETED', scope: 'everyone', previousBody: previous?.body ?? null }));
    on('message_revoke_me', message => this.event(id, message, { type: 'DELETED', scope: 'self' }));
    on('message_ack', (message, ack) => this.event(id, message, { type: 'ACK', ack }));
    on('message_reaction', reaction => this.eventById(id, serialized(reaction.msgId), {
      type: 'REACTION', reactionId: serialized(reaction.id), senderId: serialized(reaction.senderId),
      reaction: reaction.reaction, timestamp: reaction.timestamp
    }));
    on('vote_update', vote => this.event(id, vote.parentMessage, {
      type: 'POLL_VOTE', voter: serialized(vote.voter), selectedOptions: vote.selectedOptions,
      timestamp: vote.interractedAtTs
    }));
    for (const [event, tag] of [['group_join', 'MEMBER_JOINED'], ['group_leave', 'MEMBER_LEFT'],
      ['group_update', 'GROUP_UPDATED'], ['group_admin_changed', 'GROUP_UPDATED']]) {
      on(event, notification => this.event(id, {
        id: notification.id || `${notification.chatId}:${notification.timestamp}`,
        from: notification.chatId, author: notification.author, timestamp: notification.timestamp
      }, { type: event === 'group_leave' && notification.type === 'remove' ? 'MEMBER_REMOVED' : tag,
        subtype: notification.type, recipientIds: notification.recipientIds || [], body: notification.body || '' }));
    }
    // Initialization may wait indefinitely for a QR scan. It must not block shutdown's
    // drain of message writes; release() closes the browser and invalidates callbacks.
    void Promise.resolve().then(() => active() ? client.initialize() : undefined).catch(async error => {
      if (!active()) return;
      this.log('error', 'AUTH', `${id} failed to initialize (${error.code || error.name}); check browser installation`);
      await this.release(id, client); this.schedule(id);
    }).catch(error => {
      this.log('error', 'AUTH', `${id} cleanup failed (${error.code || error.name})`);
    });
  }
  schedule(id) {
    if (this.closing || this.timers.has(id) || !this.state.accounts.find(item => item.id === id)?.enabled) return;
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.track(Promise.resolve().then(() => this.connect(id)));
    }, this.config.whatsapp.reconnect_seconds * 1000);
    this.timers.set(id, timer);
  }
  async release(id, client) {
    if (this.clients.get(id) !== client) return;
    // Detach first so late browser events cannot schedule a second reconnect.
    this.clients.delete(id); this.statuses.set(id, 'disconnected');
    this.qrCodes.delete(id);
    await timeout(Promise.resolve().then(() => client.destroy()), 10000).catch(() => {
      this.log('warn', 'AUTH', `${id} browser did not close cleanly`);
    });
  }
  async disconnect(id) {
    const account = this.state.accounts.find(item => item.id === id);
    if (!account) throw new Error('Unknown account ID');
    account.enabled = false; await this.save();
    clearTimeout(this.timers.get(id)); this.timers.delete(id);
    const client = this.clients.get(id); if (client) await this.release(id, client);
  }
  async reconnect(id) {
    const account = this.state.accounts.find(item => item.id === id);
    if (!account) throw new Error('Unknown account ID');
    account.enabled = true; await this.save(); this.connect(id);
  }
  ingest(id, message, options = {}) {
    const key = `${id}:${serialized(message.id)}`;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const work = this.ingestMessage(id, message, options).finally(() => this.inflight.delete(key));
    this.inflight.set(key, work);
    return work;
  }
  async ingestMessage(id, message, options = {}) {
    const conversationId = serialized(message.fromMe ? message.to : message.from);
    const chat = options.chat || this.chatCache.get(`${id}:${conversationId}`);
    const record = normalize(id, message, { ...options, chat });
    record.whatsappAccountId = serialized(this.clients.get(id)?.info?.wid) || this.state.accounts.find(account => account.id === id)?.whatsappId || null;
    if (!allowed(record, this.config.logging)) return;
    await this.store.append(record);
    if (record.hasMedia && this.config.media.enabled && !this.store.hasMedia(id, record.messageId)) {
      try {
        const media = await timeout(message.downloadMedia());
        if (!media) throw new Error('Media unavailable');
        const reference = await this.media.save(media, record);
        await this.store.append({ ...record, kind: 'event', body: '', event: { type: 'MEDIA_SAVED', ...reference } });
        await this.updateMediaRetry(id, record.messageId, false);
      } catch (error) {
        if (this.store.failure) throw error;
        await this.store.append({ ...record, kind: 'event', body: '', event: { type: 'MEDIA_FAILED', reason: error.code || error.name } });
        await this.updateMediaRetry(id, record.messageId, true);
        this.log('warn', 'MEDIA', `${id} media unavailable; message preserved, history recovery may retry`);
      }
    }
  }
  async event(id, message, event) {
    if (!this.config.logging.message_events) return;
    const conversationId = serialized(message.fromMe ? message.to : message.from);
    const record = normalize(id, message, { chat: this.chatCache.get(`${id}:${conversationId}`) });
    record.whatsappAccountId = serialized(this.clients.get(id)?.info?.wid) || this.state.accounts.find(account => account.id === id)?.whatsappId || null;
    if (!allowed(record, this.config.logging)) return;
    return this.store.append({ ...record, kind: 'event', body: '', event });
  }
  updateMediaRetry(id, messageId, failed) {
    const work = this.mediaRetryTail.then(async () => {
      const key = `${id}:${messageId}`;
      if (failed) { const previous = this.mediaRetries[key]; this.mediaRetries[key] = { accountId: id, messageId, attempts: (previous?.attempts || 0) + 1, next: Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(6, previous?.attempts || 0)) }; }
      else delete this.mediaRetries[key];
      await atomicWrite(path.join(this.root, 'system/media-retries.json'), JSON.stringify(this.mediaRetries));
    });
    this.mediaRetryTail = work.catch(() => {}); return work;
  }
  async retryMedia() {
    for (const item of Object.values(this.mediaRetries).filter(item => item.next <= Date.now()).slice(0, 20)) {
      if (this.closing) return;
      if (this.store.hasMedia(item.accountId, item.messageId)) { await this.updateMediaRetry(item.accountId, item.messageId, false); continue; }
      const client = this.clients.get(item.accountId);
      if (!client || this.statuses.get(item.accountId) !== 'connected' || item.next > Date.now()) continue;
      try { const message = await timeout(client.getMessageById(item.messageId)); if (!message) throw new Error('Unavailable'); await this.ingest(item.accountId, message, { recovered: true }); }
      catch { await this.updateMediaRetry(item.accountId, item.messageId, true); }
    }
  }
  async eventById(id, messageId, event) {
    if (!messageId) return;
    // Serialized WhatsApp message IDs contain fromMe_remote_unique-id.
    const [self, remote] = messageId.split('_');
    return this.event(id, { id: messageId, fromMe: self === 'true',
      from: remote, to: remote, timestamp: event.timestamp > 1e12 ? event.timestamp / 1000 : event.timestamp }, event);
  }
  async recover(id, client, active) {
    const chats = await timeout(client.getChats());
    let failed = 0;
    if (this.config.logging.channels && typeof client.getChannels === 'function') {
      try {
        for (const channel of await timeout(client.getChannels())) if (!chats.some(chat => serialized(chat.id) === serialized(channel.id))) chats.push(channel);
      } catch { failed++; }
    }
    if (this.config.logging.recover_missed_messages && this.config.logging.status_updates && typeof client.getBroadcasts === 'function') {
      try {
        const statuses = (await timeout(client.getBroadcasts())).flatMap(status => status.msgs || []);
        if (statuses.length) chats.push({ id: 'status@broadcast', name: 'Status updates', fetchMessages: async ({ limit }) => statuses.slice(-limit) });
      } catch { failed++; }
    }
    for (const chat of chats) this.chatCache.set(`${id}:${serialized(chat.id)}`, chat);
    if (!this.config.logging.recover_missed_messages) return;
    const selected = chats.slice(0, this.config.logging.recovery_max_chats);
    for (const chat of selected) {
      if (!active()) return;
      // Apply conversation filters before requesting history or downloading media.
      const probe = normalize(id, { id: 'filter-probe', from: serialized(chat.id) }, { chat });
      const incoming = allowed(probe, this.config.logging);
      const outgoing = allowed({ ...probe, self: true }, this.config.logging);
      if (!incoming && !outgoing) continue;
      try {
        const messages = await timeout(chat.fetchMessages({ limit: this.config.logging.recovery_messages_per_chat }));
        for (const message of messages) {
          if (!active()) return;
          await this.ingest(id, message, { recovered: true, chat });
        }
      } catch (error) { if (this.store.failure) throw error; failed++; }
    }
    const account = this.state.accounts.find(item => item.id === id);
    account.lastRecoveryAt = new Date().toISOString();
    account.lastRecoveryFailures = failed;
    account.recoveryTruncated = chats.length > selected.length;
    await this.save();
    this.log('info', 'RECOVERY', `${id}: scanned ${selected.length} chats, ${failed} failed; bounded history only`);
  }
  async close() {
    this.closing = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await Promise.all([...this.clients.entries()].map(([id, client]) => this.release(id, client)));
    while (this.tasks.size) await Promise.all([...this.tasks]);
    await this.stateTail;
    await this.mediaRetryTail;
  }
}
module.exports = { Accounts, timeout };
