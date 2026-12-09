'use strict';
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readJson, atomicWrite } = require('../storage/files');
function cpuTotals() { return os.cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((n, t) => n + t, 0) }), { idle: 0, total: 0 }); }
class Monitor {
  constructor(app) { this.app = app; this.samples = []; this.started = Date.now(); this.previous = process.cpuUsage(); this.last = process.hrtime.bigint(); this.systemCPU = cpuTotals(); }
  async sample() {
    const now = process.hrtime.bigint(), cpu = process.cpuUsage(), disk = await fs.statfs(this.app.root);
    const usage = Math.min(100, (cpu.user - this.previous.user + cpu.system - this.previous.system) / (Number(now - this.last) / 1000) * 100 / Math.max(1, os.availableParallelism()));
    this.previous = cpu; this.last = now;
    const systemCPU = cpuTotals(), elapsed = systemCPU.total - this.systemCPU.total;
    const systemCPUPercent = elapsed > 0 ? 100 * (1 - (systemCPU.idle - this.systemCPU.idle) / elapsed) : 0;
    this.systemCPU = systemCPU;
    const sample = { time: new Date().toISOString(), cpuPercent: usage, ramUsed: os.totalmem() - os.freemem(), ramTotal: os.totalmem(), processRAM: process.memoryUsage().rss,
      diskAvailable: disk.bavail * disk.bsize, diskTotal: disk.blocks * disk.bsize, appUptime: process.uptime(), systemUptime: os.uptime(), messages: this.app.store.messageCount,
      events: this.app.store.eventCount, accounts: this.app.accounts.list(), systemCPUPercent,
      uniqueMedia: this.app.store.mediaComplete.size, pendingMedia: Object.keys(this.app.accounts.mediaRetries || {}).length,
      errors: this.app.errorCount || 0, archiveBytes: this.app.compiler.state.archives.filter(a => !a.deleted).reduce((n, a) => n + a.bytes, 0) };
    const historyFile = path.join(this.app.root, 'system/connection-history.json');
    this.connectionHistory ||= await readJson(historyFile, []);
    let changed = false;
    for (const account of sample.accounts) {
      const last = this.connectionHistory.findLast(item => item.accountId === account.id);
      if (!last || last.status !== account.status) { this.connectionHistory.push({ time: sample.time, accountId: account.id, status: account.status }); changed = true; }
    }
    if (changed) { this.connectionHistory = this.connectionHistory.slice(-1000); await atomicWrite(historyFile, JSON.stringify(this.connectionHistory)); }
    const previous = this.samples.at(-1);
    sample.messagesPerMinute = previous ? Math.max(0, sample.messages - previous.messages) * 60000 / Math.max(1, Date.parse(sample.time) - Date.parse(previous.time)) : 0;
    this.samples.push(sample); if (this.samples.length > 720) this.samples.shift(); return sample;
  }
}
module.exports = { Monitor };
