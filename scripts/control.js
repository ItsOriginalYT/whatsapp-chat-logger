'use strict';
const path = require('node:path');
const { readJson, atomicWrite } = require('../src/storage/files');
async function main() {
  const action = process.argv[2];
  if (!['stop', 'restart'].includes(action)) throw new Error('Expected stop or restart');
  const root = path.resolve(__dirname, '..');
  const state = await readJson(path.join(root, 'system', 'process.json'), null);
  if (!Number.isInteger(state?.pid) || state.pid <= 0) throw new Error('No WCL process lock found');
  process.kill(state.pid, 0);
  await atomicWrite(path.join(root, 'system', 'control.json'), JSON.stringify({ pid: state.pid, action }));
  console.log(`Requested ${action}. WCL will finish pending writes before stopping.`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
