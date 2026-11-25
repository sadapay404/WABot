#!/usr/bin/env node
/**
 * Preserve Baileys' unavailable view-once fanout as an observable marker.
 *
 * Recent WhatsApp servers can send `view_once_unavailable_fanout` to a
 * web-class companion instead of an encrypted one-time payload. Baileys rc14
 * drops that marker through its failed-decryption route before application
 * `messages.upsert` listeners run. This pinned patch does two narrow things:
 *
 * 1. marks both unavailable forms as `key.isViewOnce` while decoding, so the
 *    normal receive route emits a marker rather than a generic ciphertext stub;
 * 2. retains a receiver-level fallback for the legacy ciphertext-stub route,
 *    ACKing and upserting just the marker without attempting placeholder resend.
 *
 * A marker has no media bytes, message key, or reconstructable content. This
 * is observability only: it does not recover withheld photos, video, audio, or
 * text and does not alter WhatsApp's view-once policy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BAILEYS = path.join(ROOT, 'node_modules/@whiskeysockets/baileys');
const EXPECTED_VERSION = '7.0.0-rc14';

if (!fs.existsSync(path.join(BAILEYS, 'package.json'))) {
  console.log('[nexus] Baileys not installed; skipping view-once marker patch.');
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(path.join(BAILEYS, 'package.json'), 'utf8'));
if (pkg.version !== EXPECTED_VERSION) {
  throw new Error(
    `[nexus] view-once marker patch expects Baileys ${EXPECTED_VERSION}; found ${pkg.version}. ` +
      'Review the dependency source before changing the pinned version.'
  );
}

function patch(relativePath, marker, before, after, label) {
  const target = path.join(BAILEYS, relativePath);
  const source = fs.readFileSync(target, 'utf8');
  if (source.includes(marker)) {
    console.log(`[nexus] Baileys view-once marker patch already applied: ${label}.`);
    return;
  }
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + before.length) >= 0) {
    throw new Error(`[nexus] Could not apply view-once marker patch: ${label} source changed.`);
  }
  fs.writeFileSync(target, source.slice(0, first) + after + source.slice(first + before.length));
  console.log(`[nexus] Applied Baileys view-once marker patch: ${label}.`);
}

patch(
  'lib/Utils/decode-wa-message.js',
  "attrs.type === 'view_once_unavailable_fanout'",
  `                    if (tag === 'unavailable' && attrs.type === 'view_once') {
                        fullMessage.key.isViewOnce = true; // TODO: remove from here and add a STUB TYPE
                    }`,
  `                    if (tag === 'unavailable' &&
                        (attrs.type === 'view_once' || attrs.type === 'view_once_unavailable_fanout')) {
                        // Nexus-WA: retain both server fanout forms as a safe
                        // marker. The payload remains unavailable by design.
                        fullMessage.key.isViewOnce = true;
                    }`,
  'decoder marker'
);

patch(
  'lib/Socket/messages-recv.js',
  'Nexus-WA: upsert unavailable view-once marker',
  `                        if (unavailableType === 'bot_unavailable_fanout' ||
                            unavailableType === 'hosted_unavailable_fanout' ||
                            unavailableType === 'view_once_unavailable_fanout') {
                            logger.debug({ msgId: msg.key.id, unavailableType }, 'skipping placeholder resend for excluded unavailable type');
                            acked = true;
                            return sendMessageAck(node);
                        }`,
  `                        if (unavailableType === 'bot_unavailable_fanout' ||
                            unavailableType === 'hosted_unavailable_fanout') {
                            logger.debug({ msgId: msg.key.id, unavailableType }, 'skipping placeholder resend for excluded unavailable type');
                            acked = true;
                            return sendMessageAck(node);
                        }
                        if (unavailableType === 'view_once_unavailable_fanout') {
                            // Nexus-WA: upsert unavailable view-once marker. Do
                            // not request a placeholder resend: WhatsApp did not
                            // send a payload for this companion in the first place.
                            msg.key.isViewOnce = true;
                            delete msg.messageStubType;
                            delete msg.messageStubParameters;
                            cleanMessage(msg, authState.creds.me.id, authState.creds.me.lid);
                            await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify');
                            logger.debug({ msgId: msg.key.id, unavailableType }, 'upserted unavailable view-once marker');
                            acked = true;
                            return sendMessageAck(node);
                        }`,
  'receiver fallback'
);
