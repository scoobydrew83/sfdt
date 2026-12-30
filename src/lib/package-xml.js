export const xmlText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A package.xml that names every member of `inventory`.
 *
 * @param {Map<string, Iterable<string>>} inventory - metadata type → member names
 * @param {string} [apiVersion] - written as `<version>` when it has the form `68.0`
 */
export function buildManifest(inventory, apiVersion) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<Package xmlns="http://soap.sforce.com/2006/04/metadata">'];
  for (const [type, names] of inventory) {
    const members = [...new Set(names)];
    if (members.length === 0) continue;
    lines.push('    <types>');
    for (const name of members) lines.push(`        <members>${xmlText(name)}</members>`);
    lines.push(`        <name>${xmlText(type)}</name>`, '    </types>');
  }
  if (/^\d+\.0$/.test(String(apiVersion ?? ''))) lines.push(`    <version>${apiVersion}</version>`);
  lines.push('</Package>', '');
  return lines.join('\n');
}
