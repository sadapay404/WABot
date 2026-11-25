/**
 * Nexus-WA — structured logger.
 *
 * Zero-dependency and deliberately pino-COMPATIBLE: it exposes
 * child()/trace()/debug()/info()/warn()/error()/fatal(), so it can be handed
 * straight to `makeWASocket({ logger })` in Phase 1 without an adapter.
 */

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

const COLOR = {
  trace: '\x1b[90m',
  debug: '\x1b[36m',
  info: '\x1b[32m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  fatal: '\x1b[41;97m',
};
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';

const isTTY = process.stdout.isTTY && !process.env.CI;

/**
 * Module-level sinks, so every child logger feeds the same ring buffer that
 * powers /logs in the Telegram panel and the log tab of the dashboard.
 */
const sinks = new Set();
export function addLogSink(fn) {
  sinks.add(fn);
  return () => sinks.delete(fn);
}

/**
 * Keep Baileys diagnostics useful without serialising protocol/session data.
 * Upstream usually passes `{ err }`, not an Error directly, so merely checking
 * `instanceof Error` hid the status class that operators need to troubleshoot.
 */
export function summarizeBaileysFailure(value) {
  const error = value instanceof Error
    ? value
    : value?.err || value?.error || value?.e || value?.uploadError || null;
  const code = Number(error?.output?.statusCode || error?.statusCode || value?.statusCode || 0);
  if (Number.isInteger(code) && code >= 100 && code <= 599) return `[Baileys failure: status ${code}]`;

  const message = String(error?.message || '').toLowerCase();
  if (/timeout|timed out|abort/.test(message)) return '[Baileys failure: timeout]';
  if (/decrypt|session|pre.?key/.test(message)) return '[Baileys failure: encrypted session]';
  if (/network|socket|websocket|connection|econn|enotfound/.test(message)) return '[Baileys failure: network connection]';
  return '[Baileys details redacted]';
}

/**
 * Baileys emits these as warn/error even though they are expected on an
 * unofficial multi-device socket: the connection handler already reconnects
 * after a stream close, and one stale encrypted stanza cannot be decrypted.
 * Keep them available at debug level without making a healthy console unreadable.
 */
export function isRoutineBaileysNoise(args = []) {
  return args.some(
    (value) =>
      typeof value === 'string' &&
      /(stream errored out|transaction failed, rolling back|failed to decrypt message|no name present, ignoring presence update request)/i.test(value)
  );
}

function makeLogger(level = 'info', scope = 'nexus', bindings = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  const write = (lvl, args) => {
    // Baileys debug/info payloads can contain protocol frames and registration
    // details. The app emits its own pairing/connection messages separately,
    // so suppress library chatter while retaining concise warnings and errors.
    const isBaileys = scope.split(':').includes('baileys');
    if (isBaileys && LEVELS[lvl] < LEVELS.warn) return;

    // Do not make the console look broken for a recoverable stream reset, an
    // individual stale encrypted stanza, or an unavailable self-presence call.
    // These exact messages remain visible when the operator deliberately sets
    // LOG_LEVEL=debug; all other Baileys warnings/errors are preserved.
    const effectiveLevel =
      isBaileys && LEVELS[lvl] >= LEVELS.warn && isRoutineBaileysNoise(args)
        ? 'debug'
        : lvl;
    if (LEVELS[effectiveLevel] < threshold) return;

    const safeArgs = isBaileys
      ? args.map((arg) => (typeof arg === 'object' && arg !== null ? summarizeBaileysFailure(arg) : arg))
      : args;

    const ts = new Date().toISOString().slice(11, 23);
    const scopeTxt = scope === 'nexus' ? '' : ` ${DIM}[${scope}]${RESET}`;
    const head = `${DIM}${ts}${RESET} ${COLOR[effectiveLevel]}${effectiveLevel.toUpperCase().padEnd(5)}${RESET}${scopeTxt}`;

    let line = `${head} `;
    const extras = [];
    for (const a of safeArgs) {
      if (a instanceof Error) extras.push(a.stack || String(a));
      else if (typeof a === 'object' && a !== null) extras.push(JSON.stringify(a));
      else line += `${a} `;
    }
    const stream = LEVELS[effectiveLevel] >= LEVELS.error ? process.stderr : process.stdout;
    stream.write(`${line.trimEnd()}${extras.length ? `\n      ${extras.join('\n      ')}` : ''}\n`);

    if (sinks.size) {
      const plain = safeArgs
        .map((a) =>
          a instanceof Error ? a.message : typeof a === 'object' ? JSON.stringify(a) : String(a)
        )
        .join(' ');
      const entry = { level: effectiveLevel, scope, ts, message: plain };
      for (const sink of sinks) {
        try {
          sink(entry);
        } catch {
          /* a broken sink must never break logging */
        }
      }
    }
  };

  const logger = {};
  for (const lvl of Object.keys(LEVELS)) {
    logger[lvl] = (...args) => write(lvl, args);
  }
  logger.level = level;
  logger.child = (more) =>
    makeLogger(level, more.scope ? `${scope}:${more.scope}` : scope, { ...bindings, ...more });
  logger.bindings = bindings;
  // pino compatibility shim
  logger.isLevelEnabled = (lvl) => (LEVELS[lvl] ?? 0) >= threshold;
  return logger;
}

export function createLogger(level, scope) {
  return makeLogger(level, scope);
}

export default createLogger;
