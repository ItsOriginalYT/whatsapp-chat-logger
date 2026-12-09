'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
async function retention(app) {
  const c = app.config.storage_limits;
  if (!c.enabled) return { exceeded: false };
  return app.compiler.run(async () => {
    const archives = app.compiler.state.archives.filter(a => !a.deleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let bytes = archives.reduce((n, a) => n + a.bytes, 0), count = archives.length;
    const old = a => c.max_retention_days > 0 && Date.now() - Date.parse(a.createdAt) > c.max_retention_days * 86400000;
    const over = () => (c.max_storage_mb > 0 && bytes > c.max_storage_mb * 1024 * 1024) || (c.max_compilations > 0 && count > c.max_compilations);
    const exceeded = over() || archives.some(old);
    if (exceeded && c.limit_action === 'stop') setImmediate(() => app.requestStop('storage limit', 1));
    if (exceeded && c.limit_action === 'delete_oldest') for (const archive of archives) {
      if (!over() && !old(archive)) continue;
      const listed = c.wblist_list.some(dir => archive.path.startsWith(`compilations/${dir}/`));
      if (!archive.synced || (c.wblist_sys_enabled && (c.wblist_toggle ? !listed : listed))) continue;
      if (!/^compilations\/(complete-compilations|EMPTY-compilations|RECOVERED-compilations)\/[\w.-]+$/.test(archive.path)) throw new Error('Unsafe archive cleanup path');
      // No Git deletion is staged or pushed. Current data, sessions and history are never eligible.
      await fs.unlink(path.join(app.root, archive.path)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      archive.deleted = true; bytes -= archive.bytes; count--; await app.compiler.save();
    }
    return { exceeded, archiveBytes: bytes, count, action: c.limit_action };
  });
}
module.exports = { retention };
