'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { dayMYT } = require('./time');

function createLogger(root, { quiet = false } = {}) {
  return (level, component, message) => {
    const timestamp = new Date().toISOString();
    const clean = String(message).replace(/[\x00-\x1f\x7f\x1b]/g, ' ');
    const line = JSON.stringify({ timestamp, level, component, message: clean });
    // System logs never receive message bodies, media, passwords, or QR payloads.
    fs.appendFileSync(path.join(root, 'system-logs', `${dayMYT()}.jsonl`), `${line}\n`, { mode: 0o600, flush: true });
    if (!quiet) console.log(`[${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })}] [${component}] ${clean}`);
  };
}
module.exports = { createLogger };
