import { resolveRecipient } from '../core/scheduleWizard.js';
import { isGroupJid, isNewsletterJid, jidToPhone, normalizeJid } from '../core/jid.js';
import { describeMedia, mediaIcon } from '../lib/media.js';
import { dateTime12, DEFAULT_TZ } from '../lib/display.js';

const DEFAULT_COUNT = 5;
const MAX_RECENT = 50;
const MAX_UNREAD = 100;
const MAX_UNREAD_CHATS = 50;
const MAX_MEDIA_FORWARD = 5;
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 320;

const OTHER_TYPES = {
  contact: 'contact card',
  contacts: 'contact cards',
  location: 'location',
  live_location: 'live location',
  reaction: 'reaction',
  poll: 'poll',
  poll_vote: 'poll vote',
  event: 'event',
  group_invite: 'group invitation',
  interactive: 'interactive response',
  system: 'system message',
  unknown: 'other message',
};

function chatLabel(ctx, jid, alias = null) {
  const normalized = normalizeJid(jid);
  const primary = ctx.bot?.contacts?.displayName(normalized);
  const alternate = alias ? ctx.bot?.contacts?.displayName(alias) : null;
  const named = primary?.source && primary.source !== 'jid'
    ? primary.name
    : alternate?.source && alternate.source !== 'jid'
      ? alternate.name
      : null;

  // Group subjects are not retained in message_cache. A bare numeric group JID
  // is an implementation detail, not a useful label in an owner-facing report.
  if (isGroupJid(normalized)) return named || 'Group chat';
  if (isNewsletterJid(normalized)) return named || 'Channel';
  if (named) return named;
  const phone = jidToPhone(normalized) || jidToPhone(alias);
  return phone ? `+${phone}` : 'Direct chat';
}

function timestampLabel(epoch, timeZone) {
  return dateTime12(epoch, timeZone || DEFAULT_TZ);
}

function compact(value, max = MAX_TEXT) {
  const text = String(value || '').replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function bytesLabel(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size <= 0) return null;
  return size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function mediaDetails(record) {
  const kind = String(record?.kind || 'unknown');
  const label = ['image', 'video', 'audio', 'document', 'sticker'].includes(kind)
    ? `${mediaIcon(kind)} ${describeMedia(record)}`
    : `▫️ ${OTHER_TYPES[kind] || kind.replaceAll('_', ' ')}`;
  const parts = [label];
  if (record.media_seconds != null && Number(record.media_seconds) > 0) {
    parts.push(`${Math.floor(Number(record.media_seconds))}s`);
  }
  const size = bytesLabel(record.media_bytes);
  if (size) parts.push(size);
  return parts.join(' · ');
}

function describeRecord(record, index, timeZone, { chat = null, showChat = false } = {}) {
  const lines = [`*${index + 1}.${showChat && chat ? ` ${chat}` : ''}*`, `🕒 ${timestampLabel(record.ts, timeZone)}`];
  if (record.has_media) lines.push(mediaDetails(record));
  if (record.view_once) lines.push('🔒 View-once media · unavailable');
  if (record.text) lines.push(`📝 ${compact(record.text)}`);
  else if (!record.has_media) lines.push('📝 _No readable content retained_');
  return lines;
}

function mediaCaption(record, chatName, timeZone) {
  return `${chatName} · ${timestampLabel(record.ts, timeZone)} · ${describeMedia(record)}`;
}

function mediaContent(record, buffer, inbox, caption) {
  const mime = record.media_mimetype || 'application/octet-stream';
  const raw = inbox.cache?.getRaw?.(record.id);
  const inner = raw?.message || {};
  const filename = inner.documentMessage?.fileName || 'received-document';
  const safeFilename = String(filename).replace(/[\\/\0]/g, '_').slice(0, 100);
  switch (record.kind) {
    case 'image': return { image: buffer, caption };
    case 'video': return { video: buffer, caption };
    case 'audio': return { audio: buffer, mimetype: mime, ptt: /ogg|opus/i.test(mime) };
    case 'sticker': return { sticker: buffer };
    default: return { document: buffer, mimetype: mime, fileName: safeFilename, caption };
  }
}

function parseCount(value, fallback, maximum) {
  if (value == null || value === '') return fallback;
  if (!/^\d+$/.test(String(value))) return null;
  const n = Number(value);
  return n >= 1 && n <= maximum ? n : null;
}

function usage() {
  return [
    '📥 *Receive*',
    '',
    '`.receive [count]` — latest cached messages',
    '`.receive <phone | saved name> [count]` — one direct chat',
    '`.receive unread [count]` — chat-level unread preview',
    'Add `--text-only` to skip media retrieval.',
  ].join('\n');
}

async function sendOwnerReport(ctx, text, attachments = []) {
  const report = await ctx.reply(text);
  for (const item of attachments) {
    // Keep every retrieved file visually attached to this one result summary,
    // rather than as a detached media row beside the owner's command.
    const options = report?.key ? { quoted: report } : {};
    if (typeof ctx.send === 'function') await ctx.send(ctx.jid, item.content, options);
    else await ctx.socket.sendMessage(ctx.jid, item.content, options);
  }
}

async function retrieveAttachments(ctx, items, textOnly) {
  if (textOnly) return { attachments: [], unavailable: 0, capped: 0, tooLarge: 0 };
  const inbox = ctx.bot.messageInbox;
  const attachments = [];
  let unavailable = 0;
  let capped = 0;
  let tooLarge = 0;
  let attempted = 0;
  for (const item of items) {
    const record = item.record;
    if (record.view_once) continue; // rendered as unavailable in the summary
    if (!record.has_media) continue;
    if (Number(record.media_bytes) > MAX_MEDIA_BYTES) {
      tooLarge++;
      item.mediaNote = `_Media exceeds the ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB per-file limit; it was not retrieved._`;
      continue;
    }
    if (attempted >= MAX_MEDIA_FORWARD) {
      capped++;
      continue;
    }
    attempted++;
    const buffer = await inbox.readMedia(record);
    if (!buffer?.length) {
      unavailable++;
      item.mediaNote = '_Media bytes are not available in the local cache/archive._';
      continue;
    }
    if (buffer.length > MAX_MEDIA_BYTES) {
      tooLarge++;
      item.mediaNote = `_Media exceeds the ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB per-file limit; it was not attached._`;
      continue;
    }
    attachments.push({
      content: mediaContent(
        record,
        buffer,
        inbox,
        mediaCaption(record, item.chatLabel, ctx.config?.scheduler?.timezone || 'Asia/Karachi')
      ),
    });
    item.mediaNote = '_Media attached below._';
  }
  return { attachments, unavailable, capped, tooLarge };
}

function formatResults({ title, subtitle, items, timeZone, unread = false, unknown = 0, omitted = 0, omittedMessages = 0, media = {}, showChat = false }) {
  const lines = [title, subtitle];
  if (unread) lines.push('', '_Unread counts are chat-level; previews are not individually verified._');

  let index = 0;
  for (const item of items) {
    const records = item.records || [item.record];
    lines.push('');
    if (item.chatHeader) lines.push(`👁️ *${item.chatLabel}* · ${item.unreadCount} unread`);

    if (!records.length) {
      lines.push('_No cached preview._');
      continue;
    }

    for (const record of records) {
      lines.push(...describeRecord(record, index++, timeZone, {
        chat: item.chatLabel,
        showChat: showChat && !item.chatHeader,
      }));
      const note = item.mediaNotes?.get(record.id);
      if (note) lines.push(note);
      lines.push('');
    }
  }

  const notices = [];
  if (unknown) notices.push(`${unknown} chat(s) have an unknown unread state`);
  if (omitted) notices.push(`${omitted} chat(s) omitted`);
  if (omittedMessages) notices.push(`${omittedMessages} more unread message(s) not previewed`);
  if (media?.unavailable) notices.push(`${media.unavailable} media item(s) unavailable`);
  if (media?.capped) notices.push(`${media.capped} media item(s) omitted after the ${MAX_MEDIA_FORWARD}-file cap`);
  if (media?.tooLarge) notices.push(`${media.tooLarge} media item(s) exceed ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB`);
  if (media?.textOnly) notices.push('text-only · media skipped');
  if (notices.length) lines.push(`_⚠️ ${notices.join(' · ')}_`);

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function directTargetAndCount(args) {
  const tokens = [...args];
  if (!tokens.length) return { target: '', count: DEFAULT_COUNT };
  const last = tokens.at(-1);
  // A trailing valid count belongs to the command only if a target precedes it;
  // keeping all prior tokens makes owner-saved multiword names first-class.
  if (tokens.length > 1 && /^\d+$/.test(String(last))) {
    return { target: tokens.slice(0, -1).join(' ').trim(), count: parseCount(last, DEFAULT_COUNT, MAX_RECENT) };
  }
  return { target: tokens.join(' ').trim(), count: DEFAULT_COUNT };
}

function formatContactChoices(query, matches) {
  const rows = matches.slice(0, 8);
  return [
    `*${rows.length === 1 ? 'Closest saved contact match' : 'Saved contact matches'} for “${query}”*`,
    ...rows.map((item, index) => `${index + 1}. ${item.label}${item.phone ? ` (+${item.phone})` : ''}`),
    'Reply with a number from this list to inspect that cached chat.',
  ].join('\n');
}

async function receiveDirect(ctx, requested, count, timeZone, textOnly) {
  const inbox = ctx.bot?.messageInbox;
  if (!inbox) return ctx.reply('The read-only message inbox is not active in this mode.');
  const matches = inbox.findChats(requested.jid);
  if (!matches.length) return ctx.reply('No cached inbound messages were found for that direct chat.');
  if (matches.length > 1) {
    return ctx.reply('That contact matches more than one cached chat identity. Use `.receive <full WhatsApp JID> <count>` to select the exact chat.');
  }

  const chat = matches[0];
  const records = inbox.messages(chat.chat_jid, { altJid: chat.chat_jid_alt, limit: count });
  if (!records.length) return ctx.reply('No cached inbound messages were found for that direct chat.');
  const label = chatLabel(ctx, chat.chat_jid, chat.chat_jid_alt);
  const items = records.map((record, index) => ({ record, chatLabel: label, index }));
  const retrieved = await retrieveAttachments(ctx, items, textOnly);
  const mediaNotes = new Map(items.filter((item) => item.mediaNote).map((item) => [item.record.id, item.mediaNote]));
  const reportItems = records.map((record) => ({ record, chatLabel: label, mediaNotes }));
  const report = formatResults({
    title: `📥 *${label}*`,
    subtitle: `${records.length} cached item(s) · oldest → newest`,
    items: reportItems,
    timeZone,
    media: { ...retrieved, textOnly },
  });
  return sendOwnerReport(ctx, report, retrieved.attachments);
}

function askForContactChoice(ctx, choice, count, timeZone, textOnly, reply = ctx.reply) {
  const matches = (choice.matches || []).slice(0, 8);
  if (!matches.length) return reply(`No saved contact matches “${choice.query}”.`);
  const prompts = ctx.bot?.prompts;
  if (!prompts) return reply(`${formatContactChoices(choice.query, matches)}\n\nRun .receive again with an exact saved name or phone number.`);

  const waitForChoice = async ({ text, reply: nextReply }) => {
    const index = /^\d+$/.test(String(text || '').trim()) ? Number(text) - 1 : -1;
    const selected = matches[index];
    if (!selected) {
      prompts.set(ctx.jid, { kind: 'receive-contact-choice', ownerOnly: true, sender: ctx.sender, onReply: waitForChoice });
      return nextReply(`Reply with a number from 1 to ${matches.length}, or run .receive again with an exact saved name/phone number.`);
    }
    return receiveDirect({ ...ctx, reply: nextReply }, { status: 'resolved', jid: selected.jid }, count, timeZone, textOnly);
  };

  prompts.set(ctx.jid, { kind: 'receive-contact-choice', ownerOnly: true, sender: ctx.sender, onReply: waitForChoice });
  return reply(formatContactChoices(choice.query, matches));
}

export default {
  name: 'receive',
  aliases: ['recieve'],
  category: 'privacy',
  description: 'Inspect cached inbound messages without intentionally marking chats read',
  usage: '.receive [count] | .receive <phone|saved name> [count] | .receive unread [max]',
  ownerOnly: true,
  async execute(ctx) {
    const inbox = ctx.bot?.messageInbox;
    if (!inbox) return ctx.reply('The read-only message inbox is not active in this mode.');

    const args = [...(ctx.args || [])];
    const textOnly = args.some((arg) => ['--text-only', '--no-media'].includes(String(arg).toLowerCase()));
    const filtered = args.filter((arg) => !['--text-only', '--no-media'].includes(String(arg).toLowerCase()));
    const timeZone = ctx.config?.scheduler?.timezone || 'Asia/Karachi';

    if (String(filtered[0] || '').toLowerCase() === 'unread') {
      const cap = parseCount(filtered[1], MAX_UNREAD, MAX_UNREAD);
      if (!cap) return ctx.reply(usage());
      const totalUnreadChats = inbox.unreadChatCount();
      const states = inbox.unreadChats({ limit: MAX_UNREAD_CHATS });
      const selected = states;
      const items = [];
      let remaining = cap;
      let omittedMessages = 0;
      for (const [stateIndex, state] of selected.entries()) {
        const unreadCount = Number(state.unread_count);
        if (remaining <= 0) {
          omittedMessages += selected.slice(stateIndex).reduce((sum, row) => sum + Number(row.unread_count || 0), 0);
          break;
        }
        const amount = Math.min(unreadCount, remaining);
        if (amount <= 0) continue;
        remaining -= amount;
        omittedMessages += unreadCount - amount;
        const records = inbox.messages(state.chat_jid, { limit: amount });
        const label = chatLabel(ctx, state.chat_jid);
        items.push({
          chatHeader: true,
          chatLabel: label,
          unreadCount,
          records,
        });
      }
      if (!items.length) {
        const unknown = inbox.unknownUnreadCount();
        return ctx.reply(unknown
          ? `No chats have a positive synced unread count. ${unknown} chat(s) have an unknown count; they were not treated as unread.`
          : 'WhatsApp has no positive synced unread counts available.');
      }

      const flat = items.flatMap((item) => item.records.map((record) => ({ record, chatLabel: item.chatLabel })));
      // A chat-level unread count does not tell us which cached message IDs are
      // unread. Keep unread previews text-only; explicit phone selection may
      // forward locally available media for inspection.
      const retrieved = await retrieveAttachments(ctx, flat, true);
      const report = formatResults({
        title: '📥 *Unread chat preview*',
        subtitle: `${items.length} chat(s) · ${flat.length} cached item(s)`,
        items,
        timeZone,
        unread: true,
        unknown: inbox.unknownUnreadCount(),
        omitted: Math.max(0, totalUnreadChats - selected.length),
        omittedMessages,
        media: { ...retrieved, textOnly: true },
      });
      return sendOwnerReport(ctx, report, retrieved.attachments);
    }

    // `.receive` or `.receive 10`: the latest cached messages across all chats.
    if (filtered.length === 0 || /^\d{1,2}$/.test(String(filtered[0]))) {
      const count = parseCount(filtered[0], DEFAULT_COUNT, MAX_RECENT);
      if (!count) return ctx.reply(usage());
      const records = inbox.recent({ limit: count });
      if (!records.length) return ctx.reply('No cached inbound messages yet.');
      const items = records.map((record) => ({
        record,
        chatLabel: chatLabel(ctx, record.chat_jid, record.chat_jid_alt),
      }));
      const retrieved = await retrieveAttachments(ctx, items, textOnly);
      const mediaNotes = new Map(items.filter((item) => item.mediaNote).map((item) => [item.record.id, item.mediaNote]));
      const report = formatResults({
        title: '📥 *Recent messages*',
        subtitle: `All chats · ${records.length} cached item(s) · oldest → newest`,
        items: items.map((item) => ({ ...item, mediaNotes })),
        timeZone: ctx.config?.scheduler?.timezone || DEFAULT_TZ,
        media: { ...retrieved, textOnly },
        showChat: true,
      });
      return sendOwnerReport(ctx, report, retrieved.attachments);
    }

    const target = directTargetAndCount(filtered);
    if (!target.target || !target.count) return ctx.reply(usage());
    const requested = resolveRecipient(target.target, ctx.bot?.contacts);
    if (requested.status === 'ambiguous') {
      return askForContactChoice(ctx, requested, target.count, timeZone, textOnly);
    }
    if (requested.status !== 'resolved' ||
        !(requested.jid.endsWith('@s.whatsapp.net') || requested.jid.endsWith('@lid'))) {
      return ctx.reply('Enter one direct WhatsApp phone number (Pakistani `03…` is accepted) or saved contact name.');
    }
    return receiveDirect(ctx, requested, target.count, timeZone, textOnly);
  },
};
