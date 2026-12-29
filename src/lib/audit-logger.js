import fs from 'fs-extra';
import path from 'path';
import { loadConfig } from './config.js';
import { assertOwnFile } from './safe-path.js';

const MAX_AUDIT_LOG_ENTRIES = 1000;

// GUARD(test: test/lib/audit-logger.test.js::never leaks the secret half): matching only the token id leaves the secret in place
const SESSION_SECRET_TAIL = '(?:![^\\s"\'`<>]+)?';
const ACCESS_TOKEN_RE = new RegExp(`\\b(00D[a-zA-Z0-9]{12,})${SESSION_SECRET_TAIL}`, 'g');
const ACCESS_TOKEN_USER_RE = new RegExp(`\\b(005[a-zA-Z0-9]{12,})${SESSION_SECRET_TAIL}`, 'g');
// GUARD(test: test/lib/audit-logger.test.js::redacts refresh tokens whose 5th character is not the literal D): the character after 5Aep varies by org
const REFRESH_TOKEN_RE = /\b(5Aep[a-zA-Z0-9]{20,})\b/g;

const SENSITIVE_CLI_ARGS_RE = /(-p|--password|--client-secret|--access-token|-u|--username)\s+([^\s]+)/gi;

// GUARD(test: test/lib/audit-logger.test.js::does not delete log lines sitting between two PEM-shaped markers): an unbounded key body silently deletes text between two markers
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]{0,8000}?-----END [A-Z ]*PRIVATE KEY-----/g;

// GUARD(test: test/lib/audit-logger.test.js::redacts an sfdx auth URL — a complete replayable org credential): an sfdx auth URL is a full credential
const SFDX_AUTH_URL_RE = /force:\/\/[^\s"']+/g;

// GUARD(test: test/lib/audit-logger.test.js::redacts a Bearer token but keeps the scheme readable): bearer tokens in captured requests
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/-]{12,}={0,2}/gi;

// GUARD(test: test/lib/audit-logger.test.js::credential regardless of case): Basic credentials in any case, without corrupting the word "basic"
const BASIC_AUTH_RE = /\b(Basic)\s+(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/]{12,}={0,2}/gi;

// GUARD(test: test/lib/audit-logger.test.js::does not redact an env-var NAME reference like apiKeyEnv): apiKeyEnv holds a variable name and must stay readable
// GUARD(test: test/lib/audit-logger.test.js::redacts secrets inside JSON and XML text): secrets in JSON and XML form must be redacted
const SECRET_NAMES =
  'password|passwd|secret|client[_-]?secret|consumer[_-]?secret|api[_-]?key|apikey|' +
  'authorization|token|access[_-]?token|refresh[_-]?token|private[_-]?key';

// GUARD(test: test/lib/audit-logger.test.js::redacts env-var spellings of a secret name): env-var spellings and quoted values must be redacted whole
// GUARD(test: test/lib/audit-logger.test.js::redacts an authorization value that names no scheme): authorization values without a scheme must be redacted
const SECRET_ASSIGNMENT_RE = new RegExp(
  `(?<![A-Za-z0-9])(${SECRET_NAMES})\\b` +
    '(["\']?\\s*[:=]\\s*)' +
    '(?:(["\'])((?:(?!\\3)[^\\r\\n]){4,}?)\\3|(?!Bearer\\b|Basic\\b)([^\\s"\',;}]{4,}))',
  'gi',
);

// GUARD(test: test/lib/audit-logger.test.js::leaves the word after a closing tag alone): closing tags must not swallow the next word
const SECRET_ELEMENT_RE = new RegExp(
  `<(${SECRET_NAMES})\\b([^>]*)>([^<]{4,})<\\/\\1(\\s*)>`,
  'gi',
);

const SENSITIVE_KEYS = [
  'password',
  'clientsecret',
  'client_secret',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'secret',
  'token',
  // GUARD(test: test/lib/audit-logger.test.js::redacts the value of the object key): a session id is a bearer token
  'sessionid',
  'session_id',
  'sid',
  // GUARD(test: test/lib/audit-logger.test.js::redacts the value of the object key): key names are compared letters-only
  'apikey',
  'xapikey',
  'authorization',
  'consumersecret',
  'privatekey',
  'passwd',
  'sfdxauthurl',
];

const MAX_PLAIN_CHARS = 4000;
const VALUE_PARTS = '(?:[\\w.$/+~:@#%^!-]|\\(\\)|\\[\\d*\\]|\\?\\.)*(?:<[\\w.]+>?)?';
const PLAIN_VALUE_RE = new RegExp(`^\`?[$!]?\\{*!?(?:\\[REDACTED\\w*\\]|${VALUE_PARTS})=*[)\\]}:>\`]*(?:<\\/[\\w:-]+>?)*$`);
const COMPARED_NAME_RE = /^={1,2}[\w.$]+(?:\(\))?[)\]}]*\{?$/;
const HIDDEN_EFFECT_RE = /--!?>|\*\/|\w(?:--|\+\+)|(?:--|\+\+)\w/;

const CODE_IN_QUOTED_VALUE_RE = /[\r\n;]|(?<!\w)["'`]|["'`](?!\w)|\*\/|--!?>|\w\(|\/.*\(|\|\||&&|^\s*(?:[+=|&?:),\]}%^]|!=|\.\w|\[(?![\w .-]*\]$)|(?:in|instanceof|like|and|or)\b)/i;
const CODE_BY_ASSIGNMENT_RE = /^\s*[<>*/-].*[=(|&]|\/.*=/;
const PLAIN_QUOTED_RE = /^(?:https?:\/\/[\w.~:/?#@!$&+,=%-]*|[A-Za-z0-9+/]{16,}={0,2}|\s*\+\s*[\w.]+(?:\(\))?\s*\+\s*)$/;

function looksPlain(text) {
  if (text.length > MAX_PLAIN_CHARS || HIDDEN_EFFECT_RE.test(text)) return false;
  return text.startsWith('=') ? COMPARED_NAME_RE.test(text) : PLAIN_VALUE_RE.test(text);
}

function looksPlainQuoted(text) {
  return PLAIN_QUOTED_RE.test(text) || !(CODE_IN_QUOTED_VALUE_RE.test(text) || CODE_BY_ASSIGNMENT_RE.test(text));
}

function linesAround(text, start, length) {
  const end = text.indexOf('\n', start + length);
  return text.slice(text.lastIndexOf('\n', start - 1) + 1, end === -1 ? text.length : end);
}

/**
 * Recursively redacts sensitive patterns in strings, arrays, and objects.
 *
 * @param {any} value
 * @param {(lines: string) => void} [onHiddenCode] Called with the lines around a redaction in a string
 *   when the removed text could be source code and is not a plain value, a name or `name()`.
 * @returns {any}
 */
export function redactSensitiveData(value, onHiddenCode) {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    const report = (isPlain, match, offset, text) => {
      if (onHiddenCode && (!isPlain || /[\r\n]/.test(match))) onHiddenCode(linesAround(text, offset, match.length));
    };
    const hideAs = (label) => (match, ...rest) => {
      const [offset, text] = rest.slice(-2);
      report(looksPlain(match), match, offset, text);
      return label;
    };
    const hideAfterScheme = (match, scheme, offset, text) => {
      report(looksPlain(match.slice(scheme.length).trimStart()), match, offset, text);
      return `${scheme} [REDACTED]`;
    };

    let redacted = value;
    redacted = redacted.replace(ACCESS_TOKEN_RE, hideAs('[REDACTED_ACCESS_TOKEN]'));
    redacted = redacted.replace(ACCESS_TOKEN_USER_RE, hideAs('[REDACTED_USER_TOKEN]'));
    redacted = redacted.replace(REFRESH_TOKEN_RE, hideAs('[REDACTED_REFRESH_TOKEN]'));

    redacted = redacted.replace(SENSITIVE_CLI_ARGS_RE, (match, flag, arg, offset, text) => {
      report(looksPlain(arg), match, offset, text);
      return `${flag} [REDACTED]`;
    });

    // GUARD(test: test/lib/audit-logger.test.js::redacts a whole private key that follows a secret name): private keys must be redacted before single-line patterns
    redacted = redacted.replace(PRIVATE_KEY_BLOCK_RE, hideAs('[REDACTED_PRIVATE_KEY]'));
    redacted = redacted.replace(SFDX_AUTH_URL_RE, hideAs('[REDACTED_SFDX_AUTH_URL]'));
    redacted = redacted.replace(BEARER_RE, hideAfterScheme);
    redacted = redacted.replace(BASIC_AUTH_RE, hideAfterScheme);
    redacted = redacted.replace(SECRET_ELEMENT_RE, (match, name, attributes, content, space, offset, text) => {
      report(looksPlain(content), match, offset, text);
      return `<${name}${attributes}>[REDACTED]</${name}${space}>`;
    });
    redacted = redacted.replace(
      SECRET_ASSIGNMENT_RE,
      // GUARD(test: test/lib/audit-logger.test.js::preserves the quoting style of a redacted assignment): quotes must survive redaction or JSON breaks
      (match, key, sep, quote, quoted, bare, offset, text) => {
        if (quoted === undefined) {
          report(looksPlain(bare), match, offset, text);
          return `${key}${sep}[REDACTED]`;
        }
        report(looksPlainQuoted(quoted), match, offset, text);
        return `${key}${sep}${quote}[REDACTED]${quote}`;
      },
    );

    return redacted;
  }

  if (Array.isArray(value)) {
    return value.map(item => redactSensitiveData(item));
  }

  if (typeof value === 'object') {
    // GUARD(test: test/lib/audit-logger.test.js::drops prototype-polluting keys without polluting Object.prototype): untrusted keys could pollute the prototype
    const entries = Object.keys(value)
      .filter((key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
      .map((key) => {
        const lowerKey = key.toLowerCase().replace(/[^a-z]/g, '');
        const redactedValue = SENSITIVE_KEYS.includes(lowerKey)
          ? '[REDACTED]'
          : redactSensitiveData(value[key]);
        return [key, redactedValue];
      });
    return Object.fromEntries(entries);
  }

  return value;
}

/**
 * Appends a structured audit event to the project's local audit trail.
 *
 * @param {string} action - Action name (e.g. 'deploy', 'rollback', 'config-set')
 * @param {object} [metadata] - Contextual metadata associated with the action
 * @param {object} [context] - Context variables like user/actor or IP address
 * @returns {Promise<void>}
 */
export async function logAuditEvent(action, metadata = {}, context = {}) {
  try {
    let config = null;
    try {
      config = await loadConfig();
    } catch {
    }
    if (!config?._configDir) return;

    const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
    const auditFilePath = path.join(logDir, 'audit.json');

    assertOwnFile(auditFilePath);
    await fs.ensureDir(logDir);
    let existingLogs = await fs.readJson(auditFilePath).catch(() => []);
    if (!Array.isArray(existingLogs)) {
      existingLogs = [];
    }

    const newEntry = {
      timestamp: new Date().toISOString(),
      action,
      status: context.status ?? 'success',
      actor: context.actor ?? 'CLI Operator',
      ip: context.ip ?? null,
      metadata: redactSensitiveData(metadata),
    };

    existingLogs.unshift(newEntry);
    
    const cappedLogs = existingLogs.slice(0, MAX_AUDIT_LOG_ENTRIES);
    await fs.outputJson(auditFilePath, cappedLogs, { spaces: 2 });
  } catch (err) {
    // GUARD(test: test/lib/audit-logger.test.js::a log folder that cannot be written does not fail the command): a read-only log folder must not break the command
    console.error(`Audit logging failed: ${err.message}`);
  }
}
