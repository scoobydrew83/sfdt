#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import ignore from 'ignore';

const argv = process.argv.slice(2);
const org = JSON.parse(fs.readFileSync(process.env.FILE_ORG, 'utf8'));
const valueOf = (flag) => argv[argv.indexOf(flag) + 1];
const answer = (result) => {
  process.stdout.write(JSON.stringify({ status: 0, result, warnings: [] }));
  process.exit(0);
};
const fail = (message, name = 'Error') => {
  process.stdout.write(JSON.stringify({ status: 1, name, message, exitCode: 1 }));
  process.exit(1);
};

fs.appendFileSync(process.env.FILE_ORG_LOG, `${argv.join(' ')}\n`);
const command = argv.filter((arg) => /^[a-z]/.test(arg)).slice(0, 3).join(' ');

if (command === 'org list metadata-types') {
  if (org.down) fail('the org did not answer');
  answer({ metadataObjects: Object.keys(org.types).map((xmlName) => ({ xmlName, inFolder: xmlName === 'EmailTemplate' })) });
}
if (command.startsWith('org list metadata')) {
  const type = valueOf('--metadata-type');
  if (org.unlistable?.includes(type)) fail(`cannot list ${type}`);
  if (org.refused?.includes(type)) fail(`INVALID_TYPE: ${type}`, 'sf:INVALID_TYPE');
  const folderOf = (member) => member.split('/')[0];
  if (type === 'EmailFolder') answer([...new Set(Object.keys(org.types.EmailTemplate).map(folderOf))].map((fullName) => ({ fullName, type, id: fullName })));
  if (type === 'EmailTemplate') {
    if (org.unlistable?.includes(valueOf('--folder'))) fail('cannot list the folder');
    answer(Object.keys(org.types[type]).filter((member) => folderOf(member) === valueOf('--folder')).map((fullName) => ({ fullName, type })));
  }
  answer(Object.keys(org.types[type] ?? {}).map((fullName) => ({ fullName, type })));
}
if (command === 'project retrieve start') {
  const manifest = argv.includes('--manifest') ? fs.readFileSync(valueOf('--manifest'), 'utf8') : null;
  if (manifest && org.manifestFails) fail(org.manifestFails);
  const members = manifest
    ? [...manifest.matchAll(/<types>([\s\S]*?)<\/types>/g)].flatMap(([, block]) => {
        const type = /<name>(.*?)<\/name>/.exec(block)[1];
        return [...block.matchAll(/<members>(.*?)<\/members>/g)].map(([, name]) => `${type}:${name}`);
      })
    : argv.filter((_, i) => argv[i - 1] === '--metadata');
  if (org.retrieveFails && members.includes(org.retrieveFails)) fail('the org did not answer');
  const files = [];
  const folder = argv.includes('--output-dir') ? valueOf('--output-dir') : path.join(process.cwd(), 'force-app', 'main', 'default');
  if (org.duringRetrieve && !manifest) {
    const { execSync } = await import('node:child_process');
    const once = `${process.env.FILE_ORG}.done`;
    if (!fs.existsSync(once)) {
      fs.writeFileSync(once, '');
      execSync(org.duringRetrieve, { stdio: 'ignore' });
    }
  }
  if (org.keepsWriting) {
    const end = Date.now() + 1000;
    for (let i = 0; Date.now() < end; i += 1) {
      fs.mkdirSync(path.join(folder, 'late'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'late', `${i}.txt`), 'metadata');
    }
  }
  const above = (dir) => (fs.existsSync(path.join(dir, '.forceignore')) || path.dirname(dir) === dir ? dir : above(path.dirname(dir)));
  const top = above(path.resolve(folder));
  const rules = fs.existsSync(path.join(top, '.forceignore')) ? ignore().add(fs.readFileSync(path.join(top, '.forceignore'), 'utf8')) : null;
  const excludes = (name) => {
    if (!rules || (name.startsWith('staticresources/') && name.split('/').length > 2)) return false;
    const place = path.relative(top, path.resolve(folder, 'main', 'default', name));
    return rules.ignores(place) || rules.ignores(`${place}/`);
  };
  for (const member of members) {
    const type = member.slice(0, member.indexOf(':'));
    const fullName = member.slice(type.length + 1);
    if (org.lost?.includes(member)) continue;
    for (const [name, content] of Object.entries(org.types[type]?.[fullName] ?? {})) {
      if (excludes(name)) continue;
      const filePath = path.join(folder, name);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const text = content === 'ACCESS' ? `<Profile>${manifest ? 'all of it' : 'part of it'} ${org.access ?? ''}</Profile>\n` : content;
      fs.writeFileSync(filePath, text);
      files.push({ fullName, type, state: 'Created', filePath });
    }
  }
  if (!argv.includes('--output-dir')) {
    const tracking = path.join(process.cwd(), '.sf', 'orgs', 'org', 'localSourceTracking');
    fs.mkdirSync(tracking, { recursive: true });
    fs.writeFileSync(path.join(tracking, 'store'), files.map((file) => file.fullName).join());
  }
  answer({ success: true, status: 'Succeeded', files, fileProperties: [] });
}
fail(`no behaviour for ${argv.join(' ')}`);
