import test from 'node:test';
import assert from 'node:assert/strict';

import { getMemoryDb } from '../src/database/index.js';
import { createLogger } from '../src/core/logger.js';
import { MessageCache } from '../src/core/messageCache.js';
import { MessageInbox } from '../src/core/messageInbox.js';
import { ContactStore } from '../src/core/contactStore.js';
import { PendingPrompts } from '../src/core/pendingPrompts.js';
import { normalize } from '../src/core/message.js';
import receivePlugin from '../src/plugins/receive.js';

const quiet = createLogger('fatal');
const SELF = '15550009999@s.whatsapp.net';
const OWNER = '15550001111@s.whatsapp.net';
const PN = '923001234567@s.whatsapp.net';
const LID = '123456789012345@lid';
const BOB = '15550002222@s.whatsapp.net';

function store(cache, { id, chat = LID, alt = PN, text = '', media = null, viewOnce = false, ts = Date.now() }) {
  let inner = media
    ? { [Object.keys(media)[0]]: { ...media[Object.keys(media)[0]], ...(text ? { caption: text } : {}) } }
    : { conversation: text };
  if (viewOnce) inner = { viewOnceMessageV2: { message: inner } };
  const raw = {
    key: { id, remoteJid: chat, remoteJidAlt: alt, fromMe: false },
    messageTimestamp: Math.floor(ts / 1_000),
    message: inner,
  };
  cache.store(raw, normalize(raw), SELF);
  return raw;
}

function context({ args, db, inbox, contacts, replies, sent, config, prompts = null }) {
  let reads = 0;
  const socket = {
    async readMessages() { reads++; },
    async sendMessage(jid, content) { sent.push({ jid, content }); },
  };
  return {
    args,
    sender: OWNER,
    jid: OWNER,
    isGroup: false,
    config,
    db,
    socket,
    bot: { messageInbox: inbox, contacts, prompts, selfJid: SELF },
    reply: async (text) => replies.push(String(text)),
    send: async (jid, content) => sent.push({ jid, content }),
    readCount: () => reads,
  };
}

function testConfig() {
  return { safety: { ownerJids: [OWNER] }, scheduler: { timezone: 'Asia/Karachi' } };
}

test('.receive phone selector reports text, voice notes and view-once media only to the private control chat', async () => {
  const db = await getMemoryDb();
  const cache = new MessageCache(db, quiet);
  const contacts = new ContactStore(db, quiet);
  contacts.upsert({ id: PN, name: 'Ayesha' });
  const now = Date.UTC(2026, 9, 10, 10, 0);
  store(cache, { id: 'R-TEXT', text: 'Please bring the documents.', ts: now });
  store(cache, {
    id: 'R-VOICE', text: '', ts: now + 1_000,
    media: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 9, fileLength: 2048 } },
  });
  store(cache, {
    id: 'R-VO', text: 'Look at this', ts: now + 2_000, viewOnce: true,
    media: { imageMessage: { mimetype: 'image/jpeg', fileLength: 4096 } },
  });
  store(cache, {
    id: 'R-LARGE', text: 'Large file', ts: now + 3_000,
    media: { documentMessage: { mimetype: 'application/pdf', fileName: 'large.pdf', fileLength: 17 * 1024 * 1024 } },
  });
  db.prepare(
    `INSERT INTO view_once(stanza_id, session_jid, chat_jid, kind, media_path, captured_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('R-VO', SELF, LID, 'image', '/local/view-once.jpg', now + 2_000);

  const downloads = [];
  const inbox = new MessageInbox({
    db,
    cache,
    mediaStore: { read: (p) => p === '/local/view-once.jpg' ? Buffer.from('archived-view-once') : null },
    socket: {},
    logger: quiet,
    downloader: async (raw) => { downloads.push(raw.key.id); return Buffer.from(`media:${raw.key.id}`); },
  });
  const replies = [];
  const sent = [];
  const ctx = context({ args: ['03001234567', '4'], db, inbox, contacts, replies, sent, config: testConfig() });
  await receivePlugin.execute(ctx);

  const report = replies.join('\n');
  assert.match(report, /Ayesha/);
  assert.match(report, /Please bring the documents/);
  assert.match(report, /voice note/);
  assert.match(report, /View-once media · unavailable/);
  assert.match(report, /exceed 16 MB/);
  assert.doesNotMatch(report, /Read-only cache lookup|cached inbound message/);
  assert.equal(sent.length, 1, 'only the voice note is attached; view-once and large media are skipped');
  assert.deepEqual(downloads, ['R-VOICE'], 'oversized media is rejected before download; archived view-once bytes use local storage');
  assert.ok(sent.every((item) => item.jid === OWNER), 'no message is sent to the source chat');
  assert.equal(sent.find((item) => item.content.audio)?.content.ptt, true);
  assert.ok(!sent.some((item) => item.content.image), 'view-once media is never forwarded by .receive');
  assert.equal(ctx.readCount(), 0, 'the receiver never invokes readMessages');
});

test('.receive all-chat output is chronological, compact, and never exposes a raw group JID', async () => {
  const db = await getMemoryDb();
  const cache = new MessageCache(db, quiet);
  const contacts = new ContactStore(db, quiet);
  contacts.upsert({ id: PN, name: 'Ayesha' });
  const group = '120363000000000000@g.us';
  const now = Date.UTC(2026, 9, 10, 10, 0);
  store(cache, { id: 'ALL-1', chat: BOB, alt: null, text: 'First message.', ts: now });
  store(cache, { id: 'ALL-2', chat: group, alt: null, text: 'Community reply.', ts: now + 1_000 });
  store(cache, { id: 'ALL-3', chat: PN, alt: null, text: 'Third message.', ts: now + 2_000 });
  const ownCommunityReply = {
    key: { id: 'ALL-OWN', remoteJid: group, participant: SELF, fromMe: true },
    messageTimestamp: Math.floor((now + 3_000) / 1_000),
    message: { conversation: 'My own community reply.' },
  };
  cache.store(ownCommunityReply, normalize(ownCommunityReply), SELF);
  assert.equal(db.prepare('SELECT from_me FROM message_cache WHERE id = ?').get('ALL-OWN').from_me, 1);
  // Pre-direction legacy group rows are deliberately unknown rather than
  // guessed inbound, so an old own group reply cannot leak into .receive.
  store(cache, { id: 'ALL-UNKNOWN', chat: group, alt: null, text: 'Unverified legacy direction.', ts: now + 4_000 });
  db.prepare('UPDATE message_cache SET from_me = -1 WHERE id = ?').run('ALL-UNKNOWN');
  const inbox = new MessageInbox({ db, cache, mediaStore: null, socket: {}, logger: quiet });
  const replies = [];
  const ctx = context({ args: [], db, inbox, contacts, replies, sent: [], config: testConfig() });

  await receivePlugin.execute(ctx);
  const report = replies.at(-1);
  assert.match(report, /📥 \*Recent messages\*/);
  assert.match(report, /All chats · 3 cached item\(s\) · oldest → newest/);
  assert.match(report, /\*1\. \+15550002222\*/);
  assert.match(report, /\*2\. Group chat\*/);
  assert.match(report, /\*3\. Ayesha\*/);
  assert.ok(report.indexOf('First message.') < report.indexOf('Community reply.'));
  assert.ok(report.indexOf('Community reply.') < report.indexOf('Third message.'));
  assert.doesNotMatch(report, /120363000000000000@g\.us|My own community reply\.|Unverified legacy direction\.|cached inbound message|Read-only cache lookup/);
});

test('.receive accepts an exact multiword persistent name and requires an owner choice for partial names without read receipts', async () => {
  const db = await getMemoryDb();
  const cache = new MessageCache(db, quiet);
  const contacts = new ContactStore(db, quiet);
  const khan = '923001234561@s.whatsapp.net';
  const noor = '923001234562@s.whatsapp.net';
  contacts.upsertMany([{ id: khan, name: 'Ayesha Khan' }, { id: noor, name: 'Ayesha Noor' }]);
  contacts.setManualName(khan, 'Ayesha Family');
  store(cache, { id: 'FAMILY', chat: khan, alt: null, text: 'Exact persistent-name message.' });
  store(cache, { id: 'NOOR', chat: noor, alt: null, text: 'Noor message.' });
  const inbox = new MessageInbox({ db, cache, mediaStore: null, socket: {}, logger: quiet });
  const replies = [];
  const sent = [];

  const exact = context({ args: ['Ayesha', 'Family', '5'], db, inbox, contacts, replies, sent, config: testConfig() });
  await receivePlugin.execute(exact);
  assert.match(replies.at(-1), /Exact persistent-name message/);
  assert.equal(exact.readCount(), 0);

  const prompts = new PendingPrompts();
  const ambiguous = context({ args: ['Ayesha', '5'], db, inbox, contacts, replies, sent, config: testConfig(), prompts });
  await receivePlugin.execute(ambiguous);
  assert.match(replies.at(-1), /Saved contact matches/);
  assert.ok(prompts.peek(OWNER), 'partial saved name must wait for an owner selection');
  assert.equal(ambiguous.readCount(), 0);

  const pending = prompts.take(OWNER);
  await pending.onReply({ text: '2', reply: async (text) => replies.push(String(text)) });
  assert.match(replies.at(-1), /Noor message/);
  assert.equal(ambiguous.readCount(), 0, 'the choice flow never invokes readMessages');
});

test('.receive unread reports chat-level state without labeling cached previews as individually unread', async () => {
  const db = await getMemoryDb();
  const cache = new MessageCache(db, quiet);
  const contacts = new ContactStore(db, quiet);
  let mediaReads = 0;
  const inbox = new MessageInbox({
    db, cache, mediaStore: null, socket: {}, logger: quiet,
    downloader: async () => { mediaReads++; return Buffer.from('image'); },
  });
  const now = Date.UTC(2026, 9, 10, 10, 0);
  store(cache, { id: 'U-OLD', chat: BOB, alt: null, text: 'Already read earlier.', ts: now });
  store(cache, { id: 'U-1', chat: BOB, alt: null, text: 'Cached preview one.', ts: now + 1_000 });
  store(cache, {
    id: 'U-2', chat: BOB, alt: null, text: 'Cached preview two.', ts: now + 2_000,
    media: { imageMessage: { mimetype: 'image/jpeg', fileLength: 1024 } },
  });
  inbox.syncChats([
    { id: BOB, unreadCount: 2 },
    { id: PN, unreadCount: -1 },
    { id: OWNER, unreadCount: 0 },
    { id: '15550003333@s.whatsapp.net' },
  ]);

  const replies = [];
  const sent = [];
  const ctx = context({ args: ['unread'], db, inbox, contacts, replies, sent, config: testConfig() });
  await receivePlugin.execute(ctx);
  const report = replies.join('\n');

  assert.match(report, /2 unread/);
  assert.match(report, /Cached preview one/);
  assert.match(report, /Cached preview two/);
  assert.doesNotMatch(report, /Already read earlier/);
  assert.match(report, /chat-level; previews are not individually verified/);
  assert.match(report, /text-only · media skipped/);
  assert.match(report, /unknown unread state/);
  assert.doesNotMatch(report, /showing .*latest cached inbound|exact unread message IDs/);
  assert.equal(sent.length, 0, 'unread mode never forwards media without an exact unread message ID');
  assert.equal(mediaReads, 0);
  assert.equal(ctx.readCount(), 0);
});

test('.receive ignores unknown and zero unread states rather than inferring from recent cache rows', async () => {
  const db = await getMemoryDb();
  const cache = new MessageCache(db, quiet);
  const inbox = new MessageInbox({ db, cache, mediaStore: null, socket: {}, logger: quiet });
  store(cache, { id: 'NOT-UNREAD', chat: BOB, alt: null, text: 'Just recently cached.' });
  inbox.syncChats([{ id: BOB, unreadCount: -1 }, { id: PN, unreadCount: 0 }]);
  const replies = [];
  const ctx = context({ args: ['unread'], db, inbox, contacts: null, replies, sent: [], config: testConfig() });

  await receivePlugin.execute(ctx);
  assert.match(replies.at(-1), /No chats have a positive synced unread count/);
  assert.match(replies.at(-1), /unknown count; they were not treated as unread/);
  assert.doesNotMatch(replies.at(-1), /Just recently cached/);
  assert.equal(ctx.readCount(), 0);
});
