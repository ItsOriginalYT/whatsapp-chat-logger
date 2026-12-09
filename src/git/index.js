'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const exec = promisify(execFile);
class Repository {
  constructor(app) { this.app = app; this.tail = Promise.resolve(); this.status = { state: 'idle', lastSync: null, error: null }; }
  async git(args) { return (await exec('git', args, { cwd: this.app.root, timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim(); }
  run(operation) { const work = this.tail.then(operation); this.tail = work.catch(() => {}); return work; }
  async cleanExcept(allowed = []) {
    const status = await this.git(['status', '--porcelain', '-z', '--untracked-files=all']);
    if (!status) return;
    for (const item of status.split('\0').filter(Boolean)) {
      const file = item.slice(3).replace(/\\/g, '/');
      if (!item.startsWith('?? ') || !allowed.includes(file)) throw new Error('Git deferred: unrelated working-tree or staged changes');
    }
  }
  sync() { return this.run(async () => {
    const config = this.app.config.repository;
    if (this.app.safeMode || this.app.flags.has('--no-git') || !config.enabled) throw new Error('Git synchronization is disabled');
    this.status.state = 'syncing';
    try {
      const pending = this.app.compiler.state.archives.filter(a => !a.synced && !a.deleted && !a.snapshot && !a.imported);
      const paths = pending.map(a => a.path);
      await this.cleanExcept(paths);
      if (await this.git(['branch', '--show-current']) !== config.branch) throw new Error('Git branch differs from configured branch');
      await this.git(['fetch', config.remote, config.branch]);
      // Never push local development commits, even with a clean working tree.
      const outgoing = await this.git(['log', '--format=', '--name-only', `FETCH_HEAD..HEAD`]);
      if (outgoing.split('\n').filter(Boolean).some(file => !/^compilations\/(complete-compilations|EMPTY-compilations|RECOVERED-compilations)\/[\w.-]+$/.test(file))) throw new Error('Git deferred: outgoing source commits require manual approval');
      const outgoingFiles = [...new Set(outgoing.split('\n').filter(Boolean))];
      if (outgoingFiles.some(file => !this.app.compiler.state.archives.some(a => a.path === file && !a.deleted))) throw new Error('Git deferred: unrecognized outgoing archives require review');
      const incoming = await this.git(['log', '--format=', '--name-only', 'HEAD..FETCH_HEAD']);
      if (incoming.split('\n').filter(Boolean).some(file => !file.startsWith('compilations/'))) throw new Error('Git deferred: incoming application changes require update install or a manual review');
      await this.git(['merge', '--ff-only', 'FETCH_HEAD']);
      const ready = [];
      for (const archive of pending) {
        const bytes = await fs.readFile(path.join(this.app.root, archive.path));
        if (require('../compiler').digest(bytes) !== archive.sha256) throw new Error('Archive checksum changed; refusing upload');
        if (bytes.length >= config.max_file_mb * 1024 * 1024) throw new Error(`Archive ${archive.id} exceeds Git upload limit; retained locally`);
        ready.push(archive.path);
      }
      if (ready.length) {
        await this.git(['add', '--', ...ready]);
        const staged = await this.git(['diff', '--cached', '--name-only']);
        if (staged && staged.split('\n').some(file => !ready.includes(file))) throw new Error('Unexpected staged files; synchronization stopped');
        if (staged) await this.git(['commit', '-m', 'WCL: synchronize verified compilations', '--', ...ready]);
      }
      await this.git(['push', config.remote, `HEAD:refs/heads/${config.branch}`]);
      // Index changes share the compiler's queue to avoid losing a concurrent compilation.
      await this.app.compiler.run(async () => {
        for (const archive of pending) archive.synced = true;
        await this.app.compiler.save();
      });
      this.status = { state: 'idle', lastSync: new Date().toISOString(), error: null }; return this.status;
    } catch (error) {
      this.status.state = 'failed'; this.status.error = /^(Git deferred|Git branch|Archive )/.test(error.message) ? error.message : 'Synchronization failed; local archive queue retained';
      throw new Error(this.status.error);
    }
  }); }
  checkUpdates() { return this.run(async () => {
    if (this.app.safeMode || this.app.flags.has('--no-git') || !this.app.config.updates.enabled) throw new Error('Updates are disabled');
    const c = this.app.config.repository;
    await this.git(['fetch', c.remote, c.branch]);
    const head = await this.git(['rev-parse', 'FETCH_HEAD']);
    const files = (await this.git(['diff', '--name-only', 'HEAD', head])).split('\n').filter(Boolean);
    this.update = { head, remote: c.remote, branch: c.branch, files, restart: files.some(file => /^(src\/|index.js$|package(-lock)?\.json$)/.test(file)), checkedAt: new Date().toISOString() };
    return this.update;
  }); }
  installUpdate() { return this.run(async () => {
    if (this.app.safeMode || !this.app.config.updates.enabled || this.app.flags.has('--no-git')) throw new Error('Updates are disabled');
    if (!this.update) throw new Error('Check updates first');
    await this.cleanExcept();
    const c = this.app.config.repository, update = this.update;
    if (update.remote !== c.remote || update.branch !== c.branch) throw new Error('Update remote changed; check updates again');
    if (await this.git(['branch', '--show-current']) !== c.branch) throw new Error('Update branch mismatch');
    const dependencyChange = update.files.some(file => /^package(-lock)?\.json$/.test(file));
    if (dependencyChange && !this.app.config.updates.install_dependencies) throw new Error('Dependency installation is disabled; update manually or enable updates.install_dependencies');
    if (update.restart && !process.env.WCL_SUPERVISED) throw new Error('Code updates require the supervisor');
    let npm;
    if (dependencyChange) {
      const candidates = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'), '/usr/share/nodejs/npm/bin/npm-cli.js'].filter(Boolean);
      for (const candidate of candidates) { try { await fs.access(candidate); npm = candidate; break; } catch { /* next candidate */ } }
      if (!npm) throw new Error('npm entry point unavailable; install this dependency update manually');
    }
    // Apply only a fast-forward of the previously reviewed configured remote head.
    await this.git(['merge', '--ff-only', update.head]);
    if (dependencyChange) {
      // Execute npm's JS entry point directly; never construct shell commands.
      await exec(process.execPath, [npm, 'ci'], { cwd: this.app.root, windowsHide: true, timeout: 300000 });
    }
    if (update.restart) setImmediate(() => this.app.requestStop('code update', 75));
    this.update = null; return { applied: update.head, restart: update.restart };
  }); }
}
module.exports = { Repository };
