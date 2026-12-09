'use strict';
function serialized(value) { return typeof value === 'string' ? value : value?._serialized || null; }
function categoryFor(message, chat = {}) {
  const id = serialized(chat.id) || serialized(message.fromMe ? message.to : message.from) || '';
  if (message.isStatus || id === 'status@broadcast') return 'status_updates';
  if (chat.isChannel || id.endsWith('@newsletter')) return 'channels';
  if (chat.isCommunityAnnounce || message._data?.isCommunityAnnounce) return 'community_announcements';
  if (chat.isGroup || id.endsWith('@g.us')) return 'group_messages';
  if (id.endsWith('@c.us') || id.endsWith('@lid')) return 'direct_messages';
  return 'unknown_messages';
}
const tags = { direct_messages: 'DIRECT_MESSAGE', group_messages: 'GROUP_MESSAGE', channels: 'GROUP_MESSAGE',
  community_announcements: 'COMMUNITY_ANNOUNCEMENT', status_updates: 'STATUS_UPDATE', unknown_messages: 'UNKNOWN_MESSAGE' };

function normalize(accountId, message, { recovered = false, chat } = {}) {
  const messageId = serialized(message.id);
  if (!messageId) throw new Error('Message has no stable ID');
  const conversationId = serialized(chat?.id) || serialized(message.fromMe ? message.to : message.from) || 'unknown';
  const category = categoryFor(message, chat);
  const seconds = Number(message.timestamp);
  const timestamp = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString();
  return {
    schemaVersion: 1, kind: 'message', accountId, messageId, timestamp,
    receivedAt: new Date().toISOString(), recovered, self: Boolean(message.fromMe),
    conversationId, conversationName: chat?.name || null, category, tag: tags[category],
    senderId: serialized(message.author) || serialized(message.from),
    senderPhone: (serialized(message.author) || serialized(message.from) || '').endsWith('@c.us')
      ? (serialized(message.author) || serialized(message.from)).split('@')[0] : null,
    senderName: message._data?.notifyName || null,
    messageType: message.type || 'unknown', body: String(message.body || ''),
    hasMedia: Boolean(message.hasMedia), isGif: Boolean(message.isGif),
    mentionedIds: (message.mentionedIds || []).map(serialized).filter(Boolean),
    forwarded: Boolean(message.isForwarded), forwardingScore: message.forwardingScore || 0,
    hasQuotedMessage: Boolean(message.hasQuotedMsg),
    secondaryTags: [message.hasQuotedMsg && 'REPLY', message.isForwarded && 'FORWARDED',
      message.type === 'poll_creation' && 'POLL', recovered && 'RECOVERED'].filter(Boolean),
    quotedMessageId: message._data?.quotedStanzaID || null,
    ack: message.ack ?? null, vCards: message.vCards || [],
    location: message.location ? { latitude: message.location.latitude, longitude: message.location.longitude,
      description: message.location.description || '' } : null,
    pollName: message.pollName || null, pollOptions: message.pollOptions || null
  };
}

function allowed(record, config) {
  if (!config[record.self ? 'outgoing' : 'incoming'] || !config[record.category]) return false;
  const filter = config.filter;
  if (!filter.enabled) return true;
  const group = ['group_messages', 'channels', 'community_announcements'].includes(record.category);
  const list = group ? filter.groups : filter.contacts;
  const match = list.includes(record.conversationId) || (!group && list.includes(record.senderId));
  return filter.mode === 'whitelist' ? match : !match;
}
module.exports = { normalize, allowed, serialized, categoryFor };
