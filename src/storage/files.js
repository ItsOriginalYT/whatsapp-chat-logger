'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function atomicWrite(filename, data) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); }
  finally { await handle.close(); }
  try { await fs.rename(temporary, filename); }
  catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
}

async function readJson(filename, fallback) {
  try { return JSON.parse(await fs.readFile(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function createRuntime(root) {
  for (const directory of ['system', 'system-logs', 'session', 'recovery',
    'latest-images', 'latest-attachments', 'compilations/complete-compilations',
    'compilations/EMPTY-compilations', 'compilations/RECOVERED-compilations']) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }
}

module.exports = { atomicWrite, readJson, createRuntime };
