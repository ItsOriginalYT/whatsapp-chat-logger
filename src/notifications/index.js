'use strict';
const nodemailer = require('nodemailer');
const path = require('node:path');
const { readJson, atomicWrite } = require('../storage/files');
class Notifications {
  constructor(app, factory = options => nodemailer.createTransport(options)) { this.app = app; this.tail = Promise.resolve(); this.factory = factory; }
  send(event, message) {
    const work = this.tail.then(async () => {
      const c = this.app.config.notifications.email;
      if (!c.enabled || this.app.safeMode || !c.events.includes(event)) return false;
      const file = path.join(this.app.root, 'system/notifications.json'), state = await readJson(file, {});
      if (Date.now() - (state[event] || 0) < c.throttle_seconds * 1000) return false;
      // Persist throttle before transport: a failing SMTP server cannot cause an alert storm.
      state[event] = Date.now(); await atomicWrite(file, JSON.stringify(state));
      const transport = this.factory({ host: c.host, port: c.port, secure: c.secure,
        ...(c.username ? { auth: { user: c.username, pass: c.password } } : {}), connectionTimeout: 10000, socketTimeout: 10000 });
      try { await transport.sendMail({ from: c.from, to: c.recipients, subject: `WCL: ${event}`, text: String(message) }); return true; }
      finally { transport.close(); }
    });
    this.tail = work.catch(() => {}); return work;
  }
}
module.exports = { Notifications };
