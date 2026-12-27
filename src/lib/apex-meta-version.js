const XML_DECLARATION = /^\uFEFF?(?:<\?xml[^<>]*\?>)?/;
const TOKEN = /<(\/?)([\w.:-]+)((?:\s[^<>]*?)?)(\/?)>|[^<>]+|[<>]/g;
const VERSION = /^[ \t\r\n]*(\d+(?:\.\d+)?)[ \t\r\n]*$/;
const APEX_ROOTS = new Set(['ApexClass', 'ApexTrigger']);

export function readApexMetaVersion(xml) {
  const text = String(xml ?? '').replace(XML_DECLARATION, '');
  if (/<[!?]/.test(text)) return null;
  const open = [];
  const values = [];
  let roots = 0;
  for (const [token, closing, name, , selfClosing] of text.matchAll(TOKEN)) {
    if (name === undefined) {
      if (token === '<' || token === '>') return null;
      if (open.length === 2 && open[1] === 'apiVersion') values.push(token);
      else if (open.length < 2 && token.trim()) return null;
    } else if (closing) {
      if (open.pop() !== name) return null;
    } else {
      if (open.length === 0 && (!APEX_ROOTS.has(name) || ++roots > 1)) return null;
      if (open.length === 2 && open[1] === 'apiVersion') return null;
      if (!selfClosing) open.push(name);
    }
  }
  if (open.length || values.length !== 1) return null;
  const version = VERSION.exec(values[0]);
  return version ? Number.parseFloat(version[1]) : null;
}
