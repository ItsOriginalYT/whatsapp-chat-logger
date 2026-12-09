'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const toml = require('@iarna/toml');
const { atomicWrite } = require('../storage/files');

function validate(config, defaults, prefix = '') {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`Invalid section: ${prefix}`);
  for (const key of Object.keys(config)) if (!Object.hasOwn(defaults, key)) throw new Error(`Unknown setting: ${prefix}${key}`);
  for (const [key, expected] of Object.entries(defaults)) {
    const name = `${prefix}${key}`;
    const value = config[key];
    if (value === undefined) throw new Error(`Missing setting: ${name}`);
    if (Array.isArray(expected)) {
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(`Expected list of IDs: ${name}`);
    } else if (typeof expected === 'object') validate(value, expected, `${name}.`);
    else if (typeof value !== typeof expected) throw new Error(`Incorrect type: ${name}`);
  }
  if (prefix) return;
  if (config.application.timezone !== 'Asia/Kuala_Lumpur') throw new Error('This version requires timezone Asia/Kuala_Lumpur');
  if (!['whitelist', 'blacklist'].includes(config.logging.filter.mode)) throw new Error('Invalid filter mode');
  for (const [value, low, high, name] of [
    [config.website.port, 1, 65535, 'website.port'],
    [config.whatsapp.reconnect_seconds, 5, 3600, 'whatsapp.reconnect_seconds'],
    [config.logging.recovery_messages_per_chat, 1, 10000, 'logging.recovery_messages_per_chat'],
    [config.logging.recovery_max_chats, 1, 100000, 'logging.recovery_max_chats'],
    [config.media.max_download_mb, 1, 1024, 'media.max_download_mb']
  ]) if (!Number.isInteger(value) || value < low || value > high) throw new Error(`Out of range: ${name}`);
  for (const [value, low, high, name] of [
    [config.archive.max_uncompressed_mb, 1, 2048, 'archive.max_uncompressed_mb'],
    [config.archive.compression_level, 0, 9, 'archive.compression_level'],
    [config.website.session_timeout_minutes, 1, 1440, 'website.session_timeout_minutes'],
    [config.repository.retry_interval_seconds, 30, 86400, 'repository.retry_interval_seconds'],
    [config.repository.max_file_mb, 1, 99, 'repository.max_file_mb'],
    [config.updates.interval_seconds, 60, 86400, 'updates.interval_seconds'],
    [config.notifications.email.port, 1, 65535, 'notifications.email.port'],
    [config.notifications.email.throttle_seconds, 1, 86400, 'notifications.email.throttle_seconds']
  ]) if (!Number.isInteger(value) || value < low || value > high) throw new Error(`Out of range: ${name}`);
  for (const key of ['max_storage_mb', 'max_compilations', 'max_retention_days']) if (!Number.isInteger(config.storage_limits[key]) || config.storage_limits[key] < 0) throw new Error(`Invalid storage limit: ${key}`);
  if (!['warn', 'stop', 'delete_oldest'].includes(config.storage_limits.limit_action)) throw new Error('Invalid storage limit action');
  if (!config.storage_limits.protect_unsynced) throw new Error('Unsynced archive protection must remain enabled');
  const thresholds = Object.values(config.compilation.classification);
  if (thresholds.some((n, i) => !Number.isInteger(n) || n < 1 || (i && n <= thresholds[i - 1]))) throw new Error('Classification thresholds must increase');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(config.repository.remote) || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(config.repository.branch) || config.repository.branch.includes('..')) throw new Error('Invalid repository remote or branch');
  if (config.notifications.email.enabled && (!config.notifications.email.host || !config.notifications.email.from || !config.notifications.email.recipients.length)) throw new Error('Email requires host, sender and recipients');
}

function mergeDefaults(defaults, supplied) {
  const result = structuredClone(defaults);
  for (const [key, value] of Object.entries(supplied)) {
    if (!Object.hasOwn(defaults, key)) throw new Error(`Unknown setting: ${key}`);
    result[key] = value && typeof value === 'object' && !Array.isArray(value) && typeof defaults[key] === 'object'
      ? mergeDefaults(defaults[key], value) : value;
  }
  return result;
}

async function loadConfig(root, { generate = true } = {}) {
  const defaults = toml.parse(await fs.readFile(path.join(root, 'config.example.toml'), 'utf8'));
  const config = mergeDefaults(defaults, toml.parse(await fs.readFile(path.join(root, 'config.toml'), 'utf8')));
  validate(config, defaults);
  if (generate) await atomicWrite(path.join(root, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

module.exports = { loadConfig, validate, mergeDefaults };
