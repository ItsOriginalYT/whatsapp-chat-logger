'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const readline = require('node:readline/promises');
const { Writable } = require('node:stream');
const yaml = require('yaml');
const { hashPassword } = require('../auth/password');
const { loadConfig } = require('../config');
const { atomicWrite, createRuntime } = require('../storage/files');

async function exists(file) { try { await fs.access(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }

async function setup(root, { interactive = false } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or newer is required');
  execFileSync('git', ['--version'], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, stdio: 'pipe' });
  await createRuntime(root);
  const configuration = path.join(root, 'config.toml');
  if (!await exists(configuration)) await fs.copyFile(path.join(root, 'config.example.toml'), configuration, fs.constants.COPYFILE_EXCL);
  const usersFile = path.join(root, 'users.yml');
  if (!await exists(usersFile)) {
    let password = '1234567890';
    if (interactive && process.stdin.isTTY) {
      process.stdout.write('Set Administrator password (10+ characters; blank keeps the initial default): ');
      // Suppress terminal echo, including readline's own redraws.
      const silent = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
      const prompt = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
      try {
        for (;;) {
          const input = await prompt.question('');
          process.stdout.write('\n');
          if (!input || input.length >= 10) { password = input || password; break; }
          process.stdout.write('Password must contain at least 10 characters. Try again: ');
        }
      } finally { prompt.close(); }
    }
    const users = yaml.parse(await fs.readFile(path.join(root, 'users.example.yml'), 'utf8'));
    users.users.Administrator.password_hash = hashPassword(password);
    users.users.Administrator.require_password_change = password === '1234567890';
    await atomicWrite(usersFile, yaml.stringify(users));
  }
  return loadConfig(root);
}
module.exports = { setup, exists };
