'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('../storage/files');
// Browser editing is deliberately limited to a separate workspace, never source,
// configuration secrets, active journals, authentication sessions or Git internals.
class Files {
  constructor(root) { this.root = path.join(root, 'system/workspace'); }
  async resolve(relative = '') {
    if (typeof relative !== 'string' || relative.includes('\\') || relative.includes('\0') || relative.split('/').some(p => p === '..' || p === '.' || p.startsWith('.'))) throw new Error('Invalid workspace path');
    if (relative.split('/').some(p => /[<>:"|?*]/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) || /[. ]$/.test(p))) throw new Error('Invalid workspace filename');
    await fs.mkdir(this.root, { recursive: true });
    const target = path.resolve(this.root, relative), root = await fs.realpath(this.root);
    if (target !== this.root && !target.startsWith(this.root + path.sep)) throw new Error('Path escapes workspace');
    let current = this.root;
    for (const segment of relative.split('/').filter(Boolean)) {
      current = path.join(current, segment);
      try { const stat = await fs.lstat(current); if (stat.isSymbolicLink()) throw new Error('Symlinks are not allowed'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (root !== await fs.realpath(this.root)) throw new Error('Workspace changed');
    return target;
  }
  async list(relative) {
    const dir = await this.resolve(relative);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return Promise.all(entries.filter(e => !e.name.startsWith('.') && !e.isSymbolicLink()).map(async e => ({ name: e.name, directory: e.isDirectory(), size: (await fs.stat(path.join(dir, e.name))).size })));
  }
  async read(relative) { const file = await this.resolve(relative); const stat = await fs.stat(file); if (stat.size > 16 * 1024 * 1024) throw new Error('File too large for browser access'); return fs.readFile(file); }
  async write(relative, content) { if (!relative) throw new Error('File name required'); const file = await this.resolve(relative); await atomicWrite(file, content); }
  async remove(relative) { if (!relative) throw new Error('Cannot delete workspace root'); await fs.unlink(await this.resolve(relative)); }
}
module.exports = { Files };
