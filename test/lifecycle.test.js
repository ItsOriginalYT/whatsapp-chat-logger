'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { fixture } = require('./helpers');
const { atomicWrite } = require('../src/storage/files');

test('safe-mode process honors a stop sent during initialization and releases its lock', { timeout: 15000 }, async t => {
  const { root } = await fixture(t);
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const application = path.resolve(__dirname, '..', 'src/system/application.js');
  const script = `require(${JSON.stringify(application)}).run(process.argv[1], new Set(['--safe-mode', '--no-web'])).catch(() => { process.exitCode = 1; });`;
  const child = spawn(process.execPath, ['-e', script, root], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  const finished = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await finished; }
  });
  let state;
  for (let attempt = 0; attempt < 400; attempt++) {
    try { state = JSON.parse(await fs.readFile(path.join(root, 'system/process.json'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    await delay(5);
  }
  assert.equal(state?.pid, child.pid);
  await atomicWrite(path.join(root, 'system/control.json'), JSON.stringify({ pid: child.pid, action: 'stop' }));
  assert.equal(await finished, 0, output);
  assert.match(output, /WhatsApp is disabled/); assert.match(output, /Stopping \(stop\)/);
  await assert.rejects(fs.access(path.join(root, 'system/process.json')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(root, 'latest.log'), 'utf8'), '');
});
