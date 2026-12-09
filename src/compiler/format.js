'use strict';
const path = require('node:path').posix;
const { createHash } = require('node:crypto');
function slug(value) { return String(value || 'unknown').normalize('NFKC').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60) || 'unknown'; }
function folder(record) {
  const category = { direct_messages: 'direct-messages', group_messages: 'group-messages', channels: 'channels', community_announcements: 'community-announcements', status_updates: 'status-updates' }[record.category] || 'unknown';
  const id = createHash('sha256').update(record.conversationId).digest('hex').slice(0, 10);
  return `accounts/${slug(record.accountId)}/${category}/${slug(record.conversationName || record.conversationId)}-${id}`;
}
function stamp(value) { return new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour12: false }) + ' MYT'; }
function escapeMD(value) { return String(value).replace(/[\\`*_{}\[\]<>()#!|]/g, '\\$&'); }
function render(records, directory, media) {
  const plain = [], markdown = [`# ${escapeMD(records[0].conversationName || records[0].conversationId)}`];
  for (const record of records) {
    const sender = record.self ? 'Me (SELF)' : record.senderName || record.senderId || 'Unknown';
    const event = record.kind === 'event' ? `[${record.event.type}] ${JSON.stringify(record.event)}` : record.body;
    const tags = `[${record.tag}] ${record.self ? '(SELF)' : ''} ${(record.secondaryTags || []).map(t => `[${t}]`).join(' ')}`;
    plain.push(`[${stamp(record.timestamp)}] ${tags}\n${sender}: ${event}`);
    markdown.push(`**${escapeMD(stamp(record.timestamp))} — ${escapeMD(sender)}**\n\n${escapeMD(event)}`);
    if (record.event?.type === 'MEDIA_SAVED' && media[record.event.path]) {
      const reference = path.relative(directory, media[record.event.path]);
      plain.push(`[MEDIA: ${reference}]`);
      markdown.push(record.event.mimeType.startsWith('image/') ? `![media](${reference})` : `[attachment](${reference})`);
    }
  }
  return { txt: plain.join('\n\n') + '\n', log: records.map(r => `[${stamp(r.timestamp)}] ${JSON.stringify(r)}`).join('\n') + '\n', md: markdown.join('\n\n') + '\n' };
}
function compilationId(number) {
  const base = 67600;
  const inner = number < base ? number : (number - base) % 67599 + 1;
  const letters = Math.floor(inner / 100);
  const suffix = `${String.fromCharCode(97 + Math.floor(letters / 26))}${String.fromCharCode(97 + letters % 26)}${String(inner % 100).padStart(2, '0')}`;
  if (number < base) return suffix;
  let prefixNumber = Math.floor((number - base) / 67599), prefix = '';
  do { prefix = String.fromCharCode(97 + prefixNumber % 26) + prefix; prefixNumber = Math.floor(prefixNumber / 26); } while (prefixNumber);
  return `${prefix}-${suffix}`;
}
function compilationNumber(id) {
  const match = /^(?:([a-z]+)-)?([a-z]{2})(\d{2})$/.exec(id); if (!match) throw new Error('Invalid compilation ID');
  const inner = ((match[2].charCodeAt(0) - 97) * 26 + match[2].charCodeAt(1) - 97) * 100 + Number(match[3]);
  if (!match[1]) return inner;
  if (!inner) throw new Error('Invalid prefixed compilation ID');
  let prefix = 0; for (const char of match[1]) prefix = prefix * 26 + char.charCodeAt(0) - 97;
  const number = 67600 + prefix * 67599 + inner - 1; if (!Number.isSafeInteger(number)) throw new Error('Compilation counter exhausted'); return number;
}
module.exports = { slug, folder, stamp, render, compilationId, compilationNumber };
