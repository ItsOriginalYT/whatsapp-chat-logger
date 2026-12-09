'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');
const { atomicWrite } = require('../storage/files');
const MAGIC = Buffer.from('WCLENC1\n');
async function encode(root, bytes, config) {
  let extension = '.zip';
  if (config.encryption.enabled) {
    const dir = path.join(root, 'system/keys'); await fs.mkdir(dir, { recursive: true });
    const active = path.join(dir, 'active.key');
    let key;
    try { key = await fs.readFile(active); }
    catch (error) { if (error.code !== 'ENOENT') throw error; key = randomBytes(32); await atomicWrite(active, key); }
    if (key.length !== 32) throw new Error('Encryption key must contain 32 bytes');
    const id = createHash('sha256').update(key).digest('hex').slice(0, 16);
    await atomicWrite(path.join(dir, `${id}.key`), key);
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
    const header = Buffer.concat([MAGIC, Buffer.from(id), nonce]); cipher.setAAD(header);
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    bytes = Buffer.concat([header, cipher.getAuthTag(), encrypted]); extension = '.wclenc';
  }
  if (config.encoding.base64.enabled) { bytes = Buffer.from(bytes.toString('base64')); extension += '.b64'; }
  return { bytes, extension };
}
async function decode(root, bytes, filename) {
  if (filename.endsWith('.b64')) bytes = Buffer.from(bytes.toString('utf8'), 'base64');
  if (bytes.subarray(0, 8).equals(MAGIC)) {
    const id = bytes.subarray(8, 24).toString('ascii');
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error('Invalid encrypted archive key ID');
    const key = await fs.readFile(path.join(root, 'system/keys', `${id}.key`));
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(24, 36));
    decipher.setAAD(bytes.subarray(0, 36)); decipher.setAuthTag(bytes.subarray(36, 52));
    bytes = Buffer.concat([decipher.update(bytes.subarray(52)), decipher.final()]);
  }
  return bytes;
}
module.exports = { encode, decode };
