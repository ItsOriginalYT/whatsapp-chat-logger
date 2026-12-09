'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const toml = require('@iarna/toml');
const { createRuntime } = require('../src/storage/files');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wcl-test-'));
  t.after(async () => {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('wcl-test-')) throw new Error('Unsafe test cleanup target');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await createRuntime(root);
  for (const file of ['config.example.toml', 'users.example.yml']) await fs.copyFile(path.resolve(__dirname, '..', file), path.join(root, file));
  const config = toml.parse(await fs.readFile(path.join(root, 'config.example.toml'), 'utf8'));
  return { root, config };
}
function message(id = 'false_60123@c.us_example', overrides = {}) {
  return { id: { _serialized: id }, timestamp: Math.floor(Date.now() / 1000),
    from: '60123@c.us', to: '60999@c.us', type: 'chat', body: 'Synthetic test message', ...overrides };
}
module.exports = { fixture, message };
