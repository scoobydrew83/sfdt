import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { recordActivity } from '../lib/activity-log.js';
import { parseApexLog } from '../lib/apex-log/index.js';
import type { InvocationNode } from '../lib/apex-log/index.js';
import { buildAnalyzerViewModel } from '../lib/apex-log/viewmodel.js';
import { splitEventLine } from '../lib/apex-log/tokens.js';
import { onApiVersionChange, setSessionApiVersion } from '../lib/api-version.js';
import { createCodeEditor } from '../lib/code-editor.js';
import { extractRecordContext } from '../lib/context-detector.js';
import { isEnabledByDefault, _clearFeatureDefaultForTests } from '../lib/feature-defaults.js';
import { createFeatureRegistry, type Feature } from '../lib/feature-registry.js';
import { fuzzyScore } from '../lib/fuzzy.js';
import { mySalesforceHostname } from '../lib/hostname.js';
import { statusPillClass } from '../lib/quality-viewmodel.js';
import { createBridgeClient } from '../lib/sfdt-bridge.js';
import { createSpaRouter } from '../lib/spa-router.js';
import { storageGet, storageSet } from '../lib/storage.js';
import {
  _resetSettingsShapesForTests,
  loadSettings,
  onSettingsChange,
  registerSettingsShape,
} from '../lib/settings.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('Apex log parser', () => {
  const at = (n: number, rest: string) => `12:00:00.0 (${n})|${rest}`;
  const parse = (...lines: string[]) => parseApexLog(['68.0 APEX_CODE,FINEST', ...lines].join('\n'));

  it('keeps a limit that it does not know', () => {
    const log = parse(at(1, 'LIMIT_USAGE_FOR_NS|(default)|'), '  Number of Brand New Things: 3 out of 7', at(2, 'X'));
    expect(log.limits[0]!.metrics).toEqual({ numberOfBrandNewThings: { used: 3, max: 7 } });
  });

  it('keeps a limit block that is still open at the end of the log', () => {
    const log = parse(at(1, 'LIMIT_USAGE_FOR_NS|(default)|'), '  Number of SOQL queries: 3 out of 100');
    expect(log.limits).toHaveLength(1);
  });

  it('keeps the maximum size as the reason when bytes were skipped later', () => {
    const log = parse('*********** MAXIMUM DEBUG LOG SIZE REACHED ***********', '*** Skipped 1024 bytes of detailed log');
    expect(log.truncationReason).toBe('MAXIMUM_DEBUG_LOG_SIZE_REACHED');
  });

  it('takes the version from the first header only', () => {
    expect(parse('99.0 looks like a header').apiVersion).toBe('68.0');
  });

  it('ignores an exit that matches no open frame', () => {
    const log = parse(at(1, 'EXECUTION_STARTED'), at(2, 'METHOD_EXIT|[1]|x'), at(3, 'EXECUTION_FINISHED'));
    expect(log.tree[0]!.totalNanos).toBe(2);
    expect(log.parseErrors).toHaveLength(1);
  });

  it('marks a frame whose exit was lost', () => {
    const log = parse(at(1, 'EXECUTION_STARTED'), at(2, 'METHOD_ENTRY|[1]|01p|A.b()'), at(3, 'EXECUTION_FINISHED'));
    expect(log.tree[0]!.children[0]!.truncated).toBe(true);
  });

  it('counts a method of the same name in two packages separately', () => {
    const log = parse(at(1, 'EXECUTION_STARTED'), at(2, 'METHOD_ENTRY|[1]|01p|A.b()'), at(3, 'METHOD_EXIT|[1]|A.b()'), at(4, 'EXECUTION_FINISHED'));
    const method = log.tree[0]!.children[0]!;
    const other: InvocationNode = { ...method, namespace: 'pkg' };
    expect(buildAnalyzerViewModel({ ...log, tree: [method, other] }).methods).toHaveLength(2);
  });

  it('keeps an empty field and gives no fields for a bare token', () => {
    expect(splitEventLine(at(1, 'X|a||b'))!.fields).toEqual(['a', '', 'b']);
    expect(splitEventLine(at(1, 'EXECUTION_STARTED'))!.fields).toEqual([]);
  });
});

describe('small helpers', () => {
  it('never throws while recording an activity', async () => {
    await expect(
      recordActivity({ featureId: 'x', action: 'run', status: 'success', resource: 1 as never }),
    ).resolves.toBeUndefined();
  });

  it('tells every listener about a new API version when one of them throws', () => {
    const second = vi.fn();
    const off = [onApiVersionChange(() => { throw new Error('gone'); }), onApiVersionChange(second)];
    try {
      setSessionApiVersion(68);
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      off.forEach((stop) => stop());
      setSessionApiVersion(null);
    }
  });

  it('shows a very large text without colours', () => {
    const { root } = createCodeEditor({ ariaLabel: 'Code', value: 'public class A {}\n'.repeat(3000) });
    expect(root.querySelector('.sfdt-editor-hl span')).toBeNull();
  });

  it('finds no record in something that is not a URL', () => {
    expect(extractRecordContext('not a url')).toBeNull();
  });

  it('ranks initials of a camel-case name above scattered letters', () => {
    expect(fuzzyScore('fls', 'FlowListSearch')).toBeGreaterThanOrEqual(500);
  });

  it('ranks letters that stand together above scattered ones', () => {
    expect(fuzzyScore('cou', 'xcoxu')!).toBeGreaterThan(fuzzyScore('cou', 'xcxoxu')!);
  });

  it('does not accept a host that only contains a Salesforce suffix', () => {
    expect(mySalesforceHostname('evil.lightning.force.com.attacker.com')).toBeNull();
  });

  it('never shows a skipped scan as passed', () => {
    expect(statusPillClass('SKIPPED')).toContain('sfdt-warning');
    expect(statusPillClass('UNAVAILABLE')).toContain('sfdt-warning');
  });

  it('notices a route change deep in the page', async () => {
    const inner = document.body.appendChild(document.createElement('div'));
    const location = { href: 'https://x.lightning.force.com/a' };
    const router = createSpaRouter({ win: { location } as Window });
    const changed = vi.fn();
    router.onChange(changed);
    router.start();
    location.href = 'https://x.lightning.force.com/b';
    inner.appendChild(document.createElement('span'));
    await tick();
    router.stop();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('reads the last error of a storage read, so Chrome logs no warning', async () => {
    const lastError = vi.fn();
    const real = chrome.runtime;
    Object.defineProperty(chrome, 'runtime', {
      configurable: true,
      writable: true,
      value: Object.defineProperty({}, 'lastError', { get: lastError }),
    });
    try {
      await storageGet('x');
    } finally {
      Object.defineProperty(chrome, 'runtime', { configurable: true, writable: true, value: real });
    }
    expect(lastError).toHaveBeenCalled();
  });
});

describe('feature registry', () => {
  const feature = (over: Partial<Feature> = {}, manifest = {}): Feature => ({
    manifest: { id: 'x', name: 'X', contexts: [], ...manifest },
    ...over,
  });
  const logger = { log: () => {}, warn: () => {} };

  it('starts a feature again when the user comes back to a page', async () => {
    const init = vi.fn();
    const registry = createFeatureRegistry({ logger });
    registry.register(feature({ init }));
    for (const route of ['a', 'b', 'a']) {
      registry.resetForRouteChange(route);
      await registry.initForCurrentRoute(['x']);
    }
    expect(init).toHaveBeenCalledTimes(3);
  });

  it('knows the default of a feature that it does not register', () => {
    createFeatureRegistry({ logger, manifestPermissions: [] }).register(
      feature({}, { id: 'needs-more', enabledByDefault: false, permissions: ['cookies'] }),
    );
    expect(isEnabledByDefault('needs-more')).toBe(false);
    _clearFeatureDefaultForTests('needs-more');
  });

  it('does not report a feature that the user switched off as switched off remotely', async () => {
    const track = vi.fn();
    const registry = createFeatureRegistry({ logger, track });
    registry.register(feature());
    await registry.initForCurrentRoute(['x']);
    await registry.initForCurrentRoute(['x'], { disabledRemote: new Set(), isUserEnabled: () => false });
    expect(track).not.toHaveBeenCalled();
  });
});

describe('settings of features', () => {
  beforeEach(() => storageSet('sfdt.settings', {}));
  afterEach(async () => {
    _resetSettingsShapesForTests();
    await storageSet('sfdt.settings', {});
  });

  it('loads although nothing is stored for a feature with a required setting', async () => {
    await storageSet('sfdt.settings', { theme: 'dark', featureSettings: {} });
    registerSettingsShape('x', z.object({ url: z.string() }));
    await expect(loadSettings()).resolves.toMatchObject({ theme: 'dark' });
  });

  it('keeps the settings of a feature when another tab saves, and returns them on the next load', async () => {
    registerSettingsShape('x', z.object({ url: z.string() }));
    await loadSettings();
    const seen = vi.fn();
    const stop = onSettingsChange(seen);
    await storageSet('sfdt.settings', { featureSettings: { x: { url: 'u' } } });
    await tick();
    stop();
    expect(seen.mock.calls[0]![0].featureSettings).toEqual({ x: { url: 'u' } });
    expect((await loadSettings()).featureSettings).toEqual({ x: { url: 'u' } });
  });
});

describe('bridge client', () => {
  const answer = (body: object) => ({ status: 200, json: async () => body }) as Response;

  it('still answers a ping when the versions do not match', async () => {
    const client = createBridgeClient({
      token: 't',
      preferredTransport: 'localhost',
      fetchImpl: async () => answer({ ok: true, requestId: 'r' }),
      sendMessageImpl: async () => ({
        ok: true,
        body: { ok: true, data: { serverVersion: '99', protocolVersion: '99.0', transport: 'localhost' } },
      }),
    });
    await client.getServerInfo();
    await expect(client.call({ kind: 'quality' } as never)).resolves.toMatchObject({ ok: false });
    await expect(client.call({ kind: 'ping' } as never)).resolves.toMatchObject({ ok: true });
  });

  it('sends a refused request only once', async () => {
    const fetchImpl = vi.fn(async () => answer({ ok: false, requestId: 'r', error: 'no', code: 'BRIDGE_UNAUTHORIZED' }));
    await createBridgeClient({ token: 't', preferredTransport: 'localhost', fetchImpl }).call({ kind: 'quality' } as never);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not wait the long time of a deploy for the ping before it', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const client = createBridgeClient({ token: 't', preferredTransport: 'localhost', fetchImpl, timeoutMs: 20 });
    const deploy = client.call({ kind: 'deploy', orgId: '00D000000000001AAA' } as never, { timeoutMs: 60_000 });
    const late = new Promise((resolve) => setTimeout(() => resolve('late'), 1000));
    await expect(Promise.race([deploy, late])).resolves.toMatchObject({ ok: false });
  });
});
