'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const yaml = require('yaml');
const { hashPassword, verifyPassword } = require('./password');
const { atomicWrite } = require('../storage/files');
function validateUsers(data) {
  if (!data?.roles || !data.users || typeof data.roles !== 'object' || typeof data.users !== 'object') throw new Error('Invalid users document');
  const aliases = new Map();
  for (const [name, role] of Object.entries(data.roles)) {
    if (['__proto__', 'constructor', 'prototype'].includes(name.toLowerCase())) throw new Error('Reserved role name');
    if (!Array.isArray(role.permissions) || role.permissions.some(p => typeof p !== 'string') || !Array.isArray(role.aliases || [])) throw new Error('Invalid role permissions or aliases');
    for (const alias of [name, ...(role.aliases || [])]) {
      if (typeof alias !== 'string' || !alias.trim() || aliases.has(alias.toLowerCase())) throw new Error('Role/alias collision');
      aliases.set(alias.toLowerCase(), name);
    }
  }
  const names = new Set(); let administrators = 0;
  for (const [name, user] of Object.entries(data.users)) {
    if (['__proto__', 'constructor', 'prototype'].includes(name.toLowerCase())) throw new Error('Reserved user name');
    if (!name.trim() || names.has(name.toLowerCase())) throw new Error('User name collision'); names.add(name.toLowerCase());
    if (typeof user.enabled !== 'boolean' || typeof user.password_hash !== 'string' || !/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(user.password_hash)
      || !Array.isArray(user.roles) || !Array.isArray(user.permissions) || user.permissions.some(p => typeof p !== 'string')) throw new Error('Invalid user');
    if (user.roles.some(role => typeof role !== 'string' || !aliases.has(role.toLowerCase()))) throw new Error('Unknown user role');
    const permissions = [...user.permissions, ...user.roles.flatMap(role => data.roles[aliases.get(role.toLowerCase())].permissions)];
    if (user.enabled && permissions.includes('*') && !permissions.some(p => p.startsWith('!'))) administrators++;
  }
  if (!administrators) throw new Error('Keep at least one enabled Administrator with full permissions');
  return data;
}
function permitted(data, user, permission) {
  const aliases = new Map();
  for (const [name, role] of Object.entries(data.roles)) for (const alias of [name, ...(role.aliases || [])]) aliases.set(alias.toLowerCase(), name);
  const rules = [...user.permissions, ...user.roles.flatMap(role => data.roles[aliases.get(role.toLowerCase())]?.permissions || [])];
  const match = rule => rule === '*' || rule === permission || (rule.endsWith('.*') && permission.startsWith(rule.slice(0, -1)));
  return !rules.some(rule => rule.startsWith('!') && match(rule.slice(1))) && rules.some(rule => !rule.startsWith('!') && match(rule));
}
class Users {
  constructor(root) { this.file = path.join(root, 'users.yml'); this.tail = Promise.resolve(); }
  async load() { this.data = validateUsers(yaml.parse(await fs.readFile(this.file, 'utf8'))); return this; }
  find(name) { const key = Object.keys(this.data.users).find(key => key.toLowerCase() === String(name).toLowerCase()); return key ? { name: key, ...this.data.users[key] } : null; }
  authenticate(name, password) { const user = this.find(name); return user?.enabled && verifyPassword(password, user.password_hash) ? user : null; }
  can(user, permission) { return user?.enabled && permitted(this.data, user, permission); }
  public() {
    return { roles: this.data.roles, users: Object.fromEntries(Object.entries(this.data.users).map(([name, { password_hash, ...user }]) => [name, user])) };
  }
  write(operation) {
    const work = this.tail.then(async () => { const data = structuredClone(this.data); await operation(data); validateUsers(data); await atomicWrite(this.file, yaml.stringify(data)); this.data = data; });
    this.tail = work.catch(() => {}); return work;
  }
  password(name, password) {
    if (typeof password !== 'string' || password.length < 12 || password.length > 256 || password === '1234567890') throw new Error('Choose a password of 12–256 characters');
    return this.write(data => { data.users[name].password_hash = hashPassword(password); data.users[name].require_password_change = false; });
  }
  replace(value) {
    return this.write(data => {
      const users = Object.create(null);
      for (const [name, user] of Object.entries(value.users || {})) {
        const previous = this.find(name);
        const password = user.password;
        if (password !== undefined && (typeof password !== 'string' || password.length < 12 || password.length > 256)) throw new Error('New passwords must contain 12–256 characters');
        if (!previous && !password) throw new Error('New users require a password');
        users[name] = { enabled: user.enabled, roles: user.roles, permissions: user.permissions,
          require_password_change: Boolean(user.require_password_change), password_hash: password ? hashPassword(password) : previous.password_hash };
      }
      data.roles = value.roles; data.users = users;
    });
  }
}
module.exports = { Users, permitted, validateUsers };
