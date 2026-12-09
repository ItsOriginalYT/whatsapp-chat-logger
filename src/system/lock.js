'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

async function acquireLock(root) {
  const filename = path.join(root, 'system', 'process.json');
  const guard = path.join(root, 'system', 'startup.guard');
  // Serialize stale-lock removal too. Otherwise two simultaneous starts can each
  // remove a lock the other has just replaced. A crash here fails closed.
  try { await fs.mkdir(guard); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('Startup already in progress; if stale, check processes before removing system/startup.guard');
    throw error;
  }
  try {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = await fs.open(filename, 'wx', 0o600);
      await file.writeFile(JSON.stringify({ pid: process.pid }));
      await file.sync(); await file.close();
      return async () => { await fs.unlink(filename); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let state;
      try { state = JSON.parse(await fs.readFile(filename, 'utf8')); }
      catch { throw new Error('Unreadable process lock. Check for another WCL process before removing system/process.json'); }
      if (!Number.isInteger(state.pid) || state.pid <= 0) throw new Error('Invalid process lock');
      try { process.kill(state.pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') { await fs.unlink(filename); continue; }
        throw error;
      }
      throw new Error('Another WCL process is running');
    }
  }
  throw new Error('Could not acquire process lock');
  } finally { await fs.rmdir(guard); }
}
module.exports = { acquireLock };
