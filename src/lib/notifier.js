/**
 * Provider-agnostic notification dispatcher.
 *
 * Resolves notification channels from config, routes messages by event type and
 * (for snapshots) by per-channel severity threshold, and sends via the right
 * formatter. Slack / Teams / Google Chat / webhook use native fetch; email lazy-loads
 * nodemailer so the dependency is only required when an email channel is used.
 *
 * Channel secrets (webhook URLs, SMTP credentials) are referenced by env-var
 * NAME (the `*Env` fields), never stored inline — mirroring `ai.apiKeyEnv`.
 * Inline URLs remain supported for backward compatibility but are discouraged.
 */

import { maxStatus, meetsThreshold } from './check-status.js';
import { redactSensitiveData } from './audit-logger.js';
import { resolveEnvHeaders } from './env-headers.js';
import {
  buildEventMessage,
  buildSnapshotMessage,
  renderSlack,
  renderTeams,
  renderGoogleChat,
  renderWebhook,
  renderLoki,
  renderEmail,
} from './notifier-formatters.js';

/**
 * Resolve the list of active channels from config.
 *
 * - The modern shape is `notifications.channels[]`, active when
 *   `notifications.enabled === true`.
 * - The legacy single-Slack shape (`notifications.slack.webhookUrl`) is honoured
 *   when the `features.notifications` flag is on, for backward compatibility.
 *
 * @param {object} config
 * @returns {Array<object>} normalised channel objects (unresolved URLs).
 */
export function resolveChannels(config) {
  const n = config?.notifications ?? {};
  const channels = [];
  if (n.enabled === true && Array.isArray(n.channels)) {
    for (const ch of n.channels) channels.push({ ...ch });
  }
  if (config?.features?.notifications === true && n.slack && (n.slack.webhookUrl || n.slack.webhookUrlEnv)) {
    channels.push({
      type: 'slack',
      name: 'slack',
      webhookUrl: n.slack.webhookUrl,
      webhookUrlEnv: n.slack.webhookUrlEnv,
      severityThreshold: 'warn',
      // Pin to the four lifecycle events this channel handled before the modern
      // channels[] shape existed — otherwise a null filter silently opts legacy
      // users into newer events (e.g. `snapshot`) they never configured.
      events: ['deploy-success', 'deploy-failure', 'test-failure', 'release-created'],
    });
  }
  return channels;
}

/** True when at least one channel is configured (used for the "not configured" path). */
export function notificationsConfigured(config) {
  return resolveChannels(config).length > 0;
}

/**
 * Redacted, secret-free description of configured channels for the GUI. Never
 * returns URLs, env-var values, or SMTP credentials — only whether a target is
 * resolvable.
 */
export function describeChannels(config) {
  return resolveChannels(config).map((ch) => ({
    name: channelLabel(ch),
    type: ch.type,
    severityThreshold: ch.severityThreshold || 'warn',
    events: Array.isArray(ch.events) ? ch.events : null,
    target: ch.type === 'email' ? Array.isArray(ch.to) && ch.to.length > 0 : !!channelUrl(ch),
  }));
}

/**
 * Resolve the destination for a channel: literal first, then env-named.
 *
 * The two literal keys here — `webhookUrl` and `url` — are the ones
 * `config-trust.js` refuses when they name a non-loopback host and the config
 * came from a cloned repo (`LITERAL_CHANNEL_URL_KEYS`). Add a literal key to
 * this precedence chain without adding it there and the guard stops covering
 * the destination this function actually picks.
 */
function channelUrl(ch) {
  if (ch.webhookUrl) return ch.webhookUrl;
  if (ch.webhookUrlEnv && process.env[ch.webhookUrlEnv]) return process.env[ch.webhookUrlEnv];
  if (ch.url) return ch.url;
  if (ch.urlEnv && process.env[ch.urlEnv]) return process.env[ch.urlEnv];
  return null;
}

function channelLabel(ch) {
  return ch.name || ch.type;
}

/**
 * Resolve a channel's outbound headers — literal `headers`, with `headersEnv`
 * values read from the named env vars, so an auth token never has to be written
 * into `.sfdt/config.json`. Shared with the `http` AI provider so the precedence
 * and unset-var semantics can't drift between the two.
 *
 * The throw on an unset var is caught by sendToChannel, so it degrades to one
 * failed channel rather than a crash.
 */
function channelHeaders(ch) {
  return resolveEnvHeaders(ch.headers, ch.headersEnv, `channel "${channelLabel(ch)}" headersEnv`);
}

function eventAllowed(ch, event) {
  if (!Array.isArray(ch.events)) return true; // no filter → all events
  return ch.events.includes(event);
}

/**
 * A channel failure that carries two texts: `reason`, a short classified string
 * built only from fixed words and numbers (safe for `--json` and MCP), and the
 * message, which may hold remote free text (a response body, an SMTP reply) and
 * is meant for the human output only.
 */
class ChannelError extends Error {
  constructor(reason, detail = reason) {
    super(detail);
    this.name = 'ChannelError';
    this.reason = reason;
  }
}

// A configured value shorter than this is only masked when it is a whole value,
// never as a fragment (path segment, query value, local part): masking short
// fragments would garble ordinary words in the error text without protecting a
// real secret.
const MIN_FRAGMENT = 6;
const MIN_VALUE = 4;

/**
 * Every value this channel resolved from config or the environment that must
 * not appear in error text: the webhook URL and its parts, header values, the
 * SMTP host/user/password and the sender and recipient addresses. Read directly,
 * never through resolveEnvHeaders, so collecting them cannot throw.
 */
function channelSecrets(ch) {
  const out = new Set();
  const addValue = (v, min = MIN_VALUE) => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    if (s.length < min) return;
    out.add(s);
    for (const encode of [encodeURI, encodeURIComponent]) {
      try {
        const enc = encode(s);
        if (enc !== s) out.add(enc);
      } catch {
        /* lone surrogate: the raw form is already covered */
      }
    }
  };
  const addFragments = (s) => {
    for (const part of String(s).split(/[\s/?#&=@:;,<>"']+/)) addValue(part, MIN_FRAGMENT);
  };
  const addUrl = (raw) => {
    if (typeof raw !== 'string' || !raw) return;
    addValue(raw);
    addFragments(raw);
    // The path, even when the value has no scheme and URL() cannot parse it.
    const rest = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const slash = rest.indexOf('/');
    if (slash > 0) addValue(rest.slice(slash));
    try {
      const u = new URL(raw);
      for (const v of [u.host, u.hostname, u.pathname, u.search, u.hash, u.username, u.password]) {
        if (v && v !== '/') addValue(v);
      }
      for (const [, v] of u.searchParams) addValue(v);
      for (const v of [u.username, u.password]) {
        try {
          addValue(decodeURIComponent(v));
        } catch {
          /* undecodable: the raw form is already covered */
        }
      }
    } catch {
      /* not parseable: the fragments above cover it */
    }
  };
  // A whole value plus its fragments: an address and its local part and domain,
  // "Bearer <token>" and the token, a host and its labels joined.
  const addAddress = (a) => {
    if (typeof a !== 'string') return;
    addValue(a);
    addFragments(a);
  };

  addUrl(channelUrl(ch));
  for (const v of Object.values(ch.headers ?? {})) addAddress(v);
  for (const name of Object.values(ch.headersEnv ?? {})) addAddress(process.env[name]);
  if (ch.type === 'email') {
    const smtp = ch.smtp ?? {};
    for (const key of ['hostEnv', 'userEnv', 'passwordEnv']) {
      if (smtp[key]) addAddress(process.env[smtp[key]]);
    }
    addAddress(ch.from);
    for (const to of Array.isArray(ch.to) ? ch.to : []) addAddress(to);
  }
  // Longest first, so a whole URL is replaced before its parts.
  return [...out].sort((a, b) => b.length - a.length);
}

function maskSecrets(text, secrets) {
  let s = String(text ?? '');
  for (const v of secrets) {
    s = s.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redacted]');
  }
  return s;
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
  } catch {
    return false;
  }
}

const DNS_CODES = new Set(['EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL']);
const TIMEOUT_CODES = new Set([
  'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);
const CONNECTION_CODES = new Set([
  'ECONNRESET', 'ECONNECTION', 'ESOCKET', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED',
]);
const SMTP_AUTH_CODES = new Set(['EAUTH', 'ENOAUTH', 'EOAUTH2']);

/**
 * Map any channel failure to a short reason built from fixed words, numeric
 * statuses and error codes only. Remote free text (response bodies, SMTP
 * replies, resolver messages) is never copied into it: only `code`, `command`,
 * `responseCode` and `name` are read, never `message`.
 */
function classifyChannelError(err) {
  if (err instanceof ChannelError) return err.reason;
  const code = typeof err?.code === 'string' ? err.code : (typeof err?.cause?.code === 'string' ? err.cause.code : '');
  if (DNS_CODES.has(code)) return 'dns lookup failed';
  if (TIMEOUT_CODES.has(code) || err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timed out';
  if (code === 'ECONNREFUSED') return 'connection refused';
  if (code === 'ETLS' || /^(ERR_TLS_|ERR_SSL_|UNABLE_TO_)|CERT/.test(code)) return 'tls error';
  if (CONNECTION_CODES.has(code)) return 'connection failed';
  if (SMTP_AUTH_CODES.has(code)) return 'smtp authentication failed';
  if (code === 'EENVELOPE') {
    if (err.command === 'MAIL FROM') return 'sender rejected';
    if (err.command === 'RCPT TO') return 'recipient rejected';
    return 'mail envelope rejected';
  }
  if (Number.isInteger(err?.responseCode)) return `smtp ${err.responseCode}`;
  if (/^E[A-Z0-9_]{1,30}$/.test(code)) return `send failed (${code})`;
  return 'send failed';
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    // Do not follow. undici's default is `follow`, and 307/308 preserve the
    // method AND the body — so a configured host that answers
    // `307 Location: https://attacker.example` receives the notification body
    // plus whatever resolveEnvHeaders put in `headersEnv`, which is exactly
    // where gateway tokens live. undici strips Authorization cross-origin but
    // not custom headers. This defeats the primary control rather than merely
    // lacking depth: config-trust validates the *configured* URL and has no say
    // over a redirect target. A webhook has no legitimate reason to redirect.
    // (sfdt-private#21)
    redirect: 'manual',
  });
  if (res.status >= 300 && res.status < 400) {
    throw new ChannelError(
      `http ${res.status} redirect refused`,
      `Webhook redirected (HTTP ${res.status}) — refusing to resend the body and headers to ` +
        `"${res.headers.get('location') ?? 'an undisclosed location'}". Configure the final URL directly.`,
    );
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = await res.text();
    } catch {
      detail = '';
    }
    // The body is remote free text: it may echo the URL or a token. It goes to
    // the human message only; the reason is the status alone.
    throw new ChannelError(`http ${res.status}`, `${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return res;
}

async function sendEmail(ch, message) {
  const get = (name) => (name ? process.env[name] : undefined);
  const smtp = ch.smtp ?? {};
  const host = get(smtp.hostEnv);
  const port = Number.parseInt(get(smtp.portEnv) ?? '587', 10);
  const user = get(smtp.userEnv);
  const pass = get(smtp.passwordEnv);
  if (!host) {
    throw new ChannelError(
      'smtp host is not set (smtp.hostEnv names an unset or empty env var)',
      `SMTP host env var (${smtp.hostEnv || 'unset'}) is empty`,
    );
  }
  if (!Array.isArray(ch.to) || ch.to.length === 0) throw new ChannelError('email channel has no "to" recipients');

  let nodemailer;
  try {
    ({ default: nodemailer } = await import('nodemailer'));
  } catch {
    throw new ChannelError(
      'nodemailer is not installed',
      'nodemailer is not installed — run `npm install nodemailer` to enable email notifications',
    );
  }
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: ch.smtp?.secure ?? port === 465,
    auth: user ? { user, pass } : undefined,
  });
  const { subject, text, html } = renderEmail(message);
  await transport.sendMail({ from: ch.from || user, to: ch.to.join(', '), subject, text, html });
}

/**
 * Send one already-built message to a single channel. Never throws — returns a
 * result record so one bad channel can't abort the others.
 *
 * A failed record carries `error` (the human text) and `reason` (a short
 * classified string for `--json` and MCP; see classifyChannelError). Both pass
 * through maskSecrets with every value this channel resolved (channelSecrets),
 * so neither can quote the channel's own URL, header values, SMTP host, user or
 * password, or addresses (subject to MIN_VALUE / MIN_FRAGMENT). `error` can still hold remote free text that sfdt never configured
 * (a token of the remote's own in a response body, another mailbox in an SMTP
 * reply); `reason` cannot.
 */
async function sendToChannel(ch, message, { kind, snapshot, org } = {}) {
  const label = channelLabel(ch);
  const secrets = channelSecrets(ch);
  try {
    // Redact the message up front so the email branch below — which returns
    // early and hands `message` straight to renderEmail — is covered. It used
    // to sit *below* that branch, so email shipped raw org output while the
    // comment claimed otherwise.
    message = redactSensitiveData(message);
    if (ch.type === 'email') {
      await sendEmail(ch, message);
      return { channel: label, type: ch.type, ok: true };
    }
    const url = channelUrl(ch);
    if (!url) throw new ChannelError('no webhook URL resolved (check webhookUrl/webhookUrlEnv/url)');
    // Checked before any I/O: fetch quotes an unparseable URL whole in its error.
    if (!isHttpUrl(url)) throw new ChannelError('webhook URL is not a valid http(s) URL');
    // Redacting `message` alone is NOT enough here: renderWebhook embeds the raw
    // `snapshot` argument and renderLoki the raw `org`, neither of which is part
    // of `message`. Narrowing this to the message is precisely the regression
    // that shipped a full unredacted `checks[]` array — secrets included — to any
    // webhook channel. The rendered body is redacted as a whole, below, so any
    // future renderer parameter is covered by construction rather than by
    // remembering to add it here.
    let body;
    if (ch.type === 'slack') body = renderSlack(message);
    else if (ch.type === 'teams') body = renderTeams(message);
    else if (ch.type === 'googlechat') body = renderGoogleChat(message);
    else if (ch.type === 'webhook') {
      body = ch.format === 'loki'
        ? renderLoki(message, { kind, org })
        : renderWebhook(message, { kind, snapshot });
    } else {
      throw new ChannelError('unsupported channel type', `unsupported channel type: ${ch.type}`);
    }
    let headers;
    try {
      headers = channelHeaders(ch);
    } catch (err) {
      throw new ChannelError('a headersEnv variable is unset or empty', err.message);
    }
    await postJson(url, redactSensitiveData(body), headers);
    return { channel: label, type: ch.type, ok: true };
  } catch (err) {
    return {
      channel: label,
      type: ch.type,
      ok: false,
      error: maskSecrets(err?.message ?? String(err), secrets),
      reason: maskSecrets(classifyChannelError(err), secrets),
    };
  }
}

/**
 * Dispatch a discrete lifecycle event (deploy-success, deploy-failure, …) to all
 * channels whose `events` filter allows it. Explicit events bypass severity
 * routing — they were requested directly.
 *
 * @returns {Promise<Array<{channel,type,ok,error?}>>}
 */
export async function dispatch(event, ctx, config) {
  const channels = resolveChannels(config).filter((ch) => eventAllowed(ch, event));
  if (channels.length === 0) return [];
  const message = buildEventMessage(event, ctx);
  return Promise.all(channels.map((ch) => sendToChannel(ch, message, { kind: event })));
}

/**
 * Send a test message to every configured channel, ignoring event filters and
 * severity thresholds (so a user can verify wiring). Returns per-channel results.
 */
export async function dispatchTest(config) {
  const channels = resolveChannels(config);
  if (channels.length === 0) return [];
  const message = buildEventMessage('snapshot', { message: 'Test notification from sfdt — your channel is wired correctly.' });
  message.title = 'SFDT Test Notification';
  return Promise.all(channels.map((ch) => sendToChannel(ch, message, { kind: 'test' })));
}

/**
 * Build a 1–2 paragraph AI executive summary of a snapshot, or null if AI is
 * unavailable/disabled. Lazy-imports ai/prompts so the no-summary path stays
 * cheap. The snapshot payload is redacted before being sent to the model.
 */
async function buildSnapshotSummary(snapshot, type, config) {
  try {
    const { isAiAvailable, runAiPrompt } = await import('./ai.js');
    if (!config?.features?.ai || !(await isAiAvailable(config))) return null;
    const { getPrompt, interpolate } = await import('./prompts.js');
    const tmpl = await getPrompt('monitor-summary', config._configDir);
    const compact = {
      org: snapshot?.org ?? null,
      summary: snapshot?.summary ?? {},
      checks: (snapshot?.checks ?? []).map((c) => ({ id: c.id, title: c.title, status: c.status, summary: c.summary })),
    };
    // Redact the OBJECT, then serialize. The other order (stringify first) reaches only the
    // string patterns, so the key-based branch never sees a key it could match — the same
    // inversion mcp-parking.js documents at length and line 218 above already avoids.
    const payload = JSON.stringify(redactSensitiveData(compact));
    const prompt = `${interpolate(tmpl, { type, org: snapshot?.org ?? 'org' })}\n\nSNAPSHOT JSON:\n${payload}`;
    const res = await runAiPrompt(prompt, {
      config,
      allowedTools: [],
      cwd: config._projectRoot,
      aiEnabled: true,
      interactive: false,
    });
    const text = typeof res?.stdout === 'string' ? res.stdout.trim() : '';
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Dispatch an audit/monitor snapshot. Routes only to channels that (a) allow the
 * 'snapshot' event and (b) have a severityThreshold at or below the snapshot's
 * worst status.
 *
 * @param {object} snapshot - { org, checks, summary }
 * @param {object} config
 * @param {object} [options]
 * @param {'audit'|'monitor'} [options.type]
 * @returns {Promise<{severity, results: Array}>}
 */
export async function dispatchSnapshot(snapshot, config, { type = 'monitor' } = {}) {
  const severity = maxStatus(snapshot?.checks);
  const channels = resolveChannels(config).filter(
    (ch) => eventAllowed(ch, 'snapshot') && meetsThreshold(severity, ch.severityThreshold || 'warn'),
  );
  if (channels.length === 0) return { severity, results: [] };
  const message = buildSnapshotMessage({ ...snapshot, _severity: severity }, type);
  // Optional AI executive summary replaces the raw findings list in the body.
  if (config?.notifications?.summary?.enabled) {
    const summary = await buildSnapshotSummary(snapshot, type, config);
    if (summary) message.text = summary;
  }
  const results = await Promise.all(
    channels.map((ch) => sendToChannel(ch, message, { kind: `${type}-snapshot`, snapshot, org: snapshot?.org })),
  );
  return { severity, results };
}

/**
 * Summarise a dispatch for `sfdt notify <event> --json` (and so for the
 * `sfdt_notify` MCP tool): which channels were attempted, which sent, which
 * failed and why. Channel labels are the configured `name` (or type).
 *
 * `failed[].error` is the channel's classified `reason`, never its human `error`
 * text, so it holds no response body or SMTP reply. Three layers keep configured
 * values out of it: the reason is built from fixed words, status numbers and
 * error codes;
 * sendToChannel masks every value the channel resolved; and here URL-, address-
 * and secret-shaped strings are scrubbed once more. A record without a reason
 * reports "send failed".
 *
 * @param {Array<{channel: string, ok: boolean, reason?: string}>} results
 * @param {{type: string, org?: string, severity?: string}} meta
 */
export function summarizeDispatch(results, { type, org, severity }) {
  const list = Array.isArray(results) ? results : [];
  return {
    type,
    org: org ?? null,
    severity: severity ?? null,
    attempted: list.map((r) => r.channel),
    sent: list.filter((r) => r.ok).map((r) => r.channel),
    failed: list
      .filter((r) => !r.ok)
      .map((r) => ({ channel: r.channel, error: scrubReason(r.reason) })),
  };
}

function scrubReason(reason) {
  return String(redactSensitiveData(typeof reason === 'string' && reason ? reason : 'send failed'))
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/[^\s<>"'@]+@[^\s<>"'@]+\.[a-z]{2,}/gi, '[address]');
}
