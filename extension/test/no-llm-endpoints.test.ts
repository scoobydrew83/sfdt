import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(HERE, '..');

const SCANNED_DIRS = ['features', 'ui', 'lib', 'entrypoints'];

/**
 * Hostnames belonging to a model provider. A literal here in shipped code is
 * the violation this whole item was constrained around — there is no legitimate
 * reason for the extension to know one.
 */
const PROVIDER_HOSTS: readonly string[] = [
  'api.anthropic.com',
  'api.openai.com',
  'openai.azure.com',
  'generativelanguage.googleapis.com',
  'api.cohere.ai',
  'api.mistral.ai',
  'api.groq.com',
  'api.together.xyz',
  'openrouter.ai',
  'api.perplexity.ai',
  'api.deepseek.com',
  'bedrock-runtime',
  'aiplatform.googleapis.com',
];

/**
 * Credential names. The extension stores exactly one secret — the bridge token
 * — and holds no provider key of any kind.
 */
const KEY_PATTERNS: readonly RegExp[] = [
  /\bANTHROPIC_API_KEY\b/,
  /\bOPENAI_API_KEY\b/,
  /\bGEMINI_API_KEY\b/,
  /\bGOOGLE_API_KEY\b/,
  /\bx-api-key\b/i,
  /\bapiKey\s*:/,
  /\bsk-[A-Za-z0-9]{16,}/,
];

/**
 * Files that DEFINE the rule and therefore cannot break it.
 *
 * Currently only this test. `lib/sfdt-bridge.ts` is deliberately NOT listed:
 * it is the sanctioned transport and its only hosts are 127.0.0.1/localhost,
 * which the scan does not object to, so it passes on its merits.
 */
const DEFINING_ARTIFACTS: { file: string; because: string }[] = [
  {
    file: 'test/no-llm-endpoints.test.ts',
    because: 'the checker — it necessarily names every string it bans',
  },
];

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...collect(full));
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

function scannedFiles(): string[] {
  const excluded = new Set(DEFINING_ARTIFACTS.map((a) => path.resolve(EXT_ROOT, a.file)));
  return SCANNED_DIRS.flatMap((d) => collect(path.join(EXT_ROOT, d))).filter(
    (f) => !excluded.has(f),
  );
}

describe('no direct LLM endpoint in extension code (C-P4-5 AC-1)', () => {
  const files = scannedFiles();
  const sources = new Map(files.map((f) => [path.relative(EXT_ROOT, f), readFileSync(f, 'utf8')]));

  it('scans a non-trivial set of shipped files', () => {
    expect(files.length).toBeGreaterThan(80);
    expect(sources.has('features/soql-nl-generate.ts')).toBe(true);
    expect(sources.has('features/ai-assistant.ts')).toBe(true);
  });

  it.each(PROVIDER_HOSTS)('names no model-provider host (%s)', (host) => {
    const offenders = [...sources.entries()]
      .filter(([, src]) => src.includes(host))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('holds no provider API key or key-shaped credential', () => {
    const offenders = [...sources.entries()]
      .filter(([, src]) => KEY_PATTERNS.some((re) => re.test(src)))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('keeps the AI features free of any fetch of their own', () => {
    const AI_FEATURES = ['features/soql-nl-generate.ts', 'features/ai-assistant.ts'];
    const BANNED = [/\bfetch\s*\(/, /XMLHttpRequest/, /new\s+WebSocket/, /EventSource/];
    for (const file of AI_FEATURES) {
      const src = sources.get(file)!;
      for (const re of BANNED) {
        expect({ file, pattern: String(re), found: re.test(src) }).toEqual({
          file,
          pattern: String(re),
          found: false,
        });
      }
    }
  });

  it('routes the NL generator through the same bridge contract as the assistant', () => {
    const runner = sources.get('features/soql-runner.ts')!;
    expect(runner).toContain("kind: 'ai'");
    expect(runner).toContain('createBridgeClient');
    expect(sources.get('features/ai-assistant.ts')!).toContain("kind: 'ai'");
  });

  it('adds no host permission — the manifest still allows only Salesforce and localhost', () => {
    const config = readFileSync(path.join(EXT_ROOT, 'wxt.config.ts'), 'utf8');
    const block = /host_permissions:\s*\[([\s\S]*?)\]/.exec(config)?.[1] ?? '';
    expect(block).not.toBe('');
    const hosts = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) {
      expect(host).toMatch(
        /^https:\/\/\*\.(salesforce\.com|salesforce-setup\.com|my\.salesforce\.com|lightning\.force\.com|my\.salesforce\.mil|lightning\.force\.mil|sfcrmapps\.cn|mcas\.ms)\/\*$|^http:\/\/(localhost|127\.0\.0\.1)\/\*$/,
      );
    }
  });
});
