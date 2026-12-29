const XML_DECLARATION = /^\uFEFF?(?:<\?xml\s[^<>]*\?>)?/;
const TOKEN = /<([^<>]*)>|[^<>]+|[<>]/g;
const TAG = /^(\/?)([A-Za-z]+)(?![^\s/])/;
const VERSION = /^[ \t\r\n]*(\d{2,3})(?:\.\d)?[ \t\r\n]*$/;
const BARE_AMPERSAND = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/;
const APEX_ROOTS = new Set(['ApexClass', 'ApexTrigger']);

export function readApexMetaVersion(xml) {
  const text = String(xml ?? '').replace(XML_DECLARATION, '');
  if (/<[!?]/.test(text) || BARE_AMPERSAND.test(text)) return null;
  const open = [];
  let roots = 0;
  let versions = 0;
  let value = '';
  for (const [token, inside] of text.matchAll(TOKEN)) {
    const inVersion = open.length === 2 && open[1] === 'apiVersion';
    if (inside === undefined) {
      if (token === '<' || token === '>') return null;
      if (inVersion) value += token;
      else if (open.length < 2 && token.trim()) return null;
      continue;
    }
    const tag = TAG.exec(inside);
    if (!tag) return null;
    const [matched, closing, name] = tag;
    const selfClosing = inside.endsWith('/');
    const attributes = inside.slice(matched.length, selfClosing ? -1 : undefined);
    if (closing && selfClosing) return null;
    if (attributes.trim() && (closing || open.length > 0)) return null;
    if (closing) {
      if (open.pop() !== name) return null;
      continue;
    }
    if (inVersion) return null;
    if (open.length === 0 && (!APEX_ROOTS.has(name) || ++roots > 1)) return null;
    if (open.length === 1 && name === 'apiVersion') versions += 1;
    if (!selfClosing) open.push(name);
  }
  if (open.length || versions !== 1) return null;
  const version = VERSION.exec(value);
  return version ? Number(version[1]) : null;
}
