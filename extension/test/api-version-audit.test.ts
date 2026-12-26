import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ORG_HEALTH_THRESHOLDS } from '@sfdt/flow-core';
import {
  createApiVersionAuditFeature,
  aggregateVersions,
  countBehind,
  describeAuditPill,
  _apiVersionAuditTestApi,
} from '../features/api-version-audit.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';

const { PANEL_CLASS } = _apiVersionAuditTestApi();
const FLOOR = ORG_HEALTH_THRESHOLDS.minApiVersionFloor;

function resetDom(): void {
  document.body.replaceChildren();
}

const GA_VERSIONS = [
  { version: '66.0', label: "Spring '26" },
  { version: '67.0', label: "Summer '26" },
];

const TOOLING_ROWS: Record<string, Array<Record<string, unknown>>> = {
  ApexClass: [
    { Name: 'LegacyController', ApiVersion: 40 },
    { Name: 'AccountService', ApiVersion: 62 },
    { Name: 'ContactService', ApiVersion: 62 },
  ],
  ApexTrigger: [{ Name: 'AccountTrigger', ApiVersion: 44 }],
  Flow: [{ Definition: { DeveloperName: 'Onboarding_Flow' }, ApiVersion: 58 }],
  LightningComponentBundle: [
    { DeveloperName: 'oldCard', ApiVersion: 41 },
    { DeveloperName: 'contactList', ApiVersion: 62 },
  ],
  AuraDefinitionBundle: [{ DeveloperName: 'setStartUrl', ApiVersion: 62 }],
};

function fakeApi(
  over: Partial<Record<'apiGet' | 'toolingQuery', unknown>> = {},
): SalesforceApiClient {
  return {
    apiGet: over.apiGet ?? (async () => GA_VERSIONS),
    toolingQuery:
      over.toolingQuery ??
      (async (soql: string) => {
        const type = /FROM (\w+)/.exec(soql)?.[1] ?? '';
        const records = TOOLING_ROWS[type] ?? [];
        return { records, size: records.length, done: true };
      }),
  } as unknown as SalesforceApiClient;
}

// GUARD(test: extension/test/api-version-audit.test.ts::U119: an org ahead of the calendar): the preview state would depend on the real date
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-07-15T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  resetDom();
});

/** Bucket literal helper — keeps the expectation tables readable. */
function bucket(version: number, ...names: string[]) {
  return { version, names };
}

describe('aggregateVersions', () => {
  it('groups by version, oldest first, skipping unusable rows', () => {
    expect(
      aggregateVersions([
        { Name: 'Zeta', ApiVersion: 62 },
        { Name: 'Legacy', ApiVersion: 40 },
        { Name: 'Alpha', ApiVersion: 62 },
        { Name: 'NoVersion', ApiVersion: null },
        {},
      ]),
    ).toEqual([bucket(40, 'Legacy'), bucket(62, 'Alpha', 'Zeta')]);
  });

  it('reads the name from each type-specific Tooling shape', () => {
    expect(
      aggregateVersions([
        { Name: 'ApexClassName', ApiVersion: 50 },
        { DeveloperName: 'lwcName', ApiVersion: 50 },
        { Definition: { DeveloperName: 'Flow_Name' }, ApiVersion: 50 },
      ]),
    ).toEqual([bucket(50, 'ApexClassName', 'Flow_Name', 'lwcName')]);
  });

  it('falls back to (unknown) when no usable name is present', () => {
    expect(aggregateVersions([{ ApiVersion: 50 }, { Name: '  ', ApiVersion: 50 }])).toEqual([
      bucket(50, '(unknown)', '(unknown)'),
    ]);
  });
});

describe('countBehind', () => {
  it('counts components strictly below the flow-core floor', () => {
    const types = [
      {
        label: 'Apex Classes',
        versions: [bucket(FLOOR - 5, 'A', 'B', 'C'), bucket(FLOOR, 'D'), bucket(62, 'E', 'F', 'G', 'H')],
      },
      { label: 'Flows', versions: [bucket(FLOOR - 1, 'I', 'J')] },
    ];
    expect(countBehind(types)).toBe(5);
  });
});

describe('describeAuditPill', () => {
  it('composes org max + behind count', () => {
    const { text, title } = describeAuditPill({
      release: { release: "Summer '26", apiVersion: 67, preview: false },
      types: [{ label: 'Apex Classes', versions: [bucket(40, 'A', 'B'), bucket(62, 'C', 'D', 'E', 'F', 'G')] }],
    });
    expect(text).toBe('API v67 · 2 behind');
    expect(title).toContain('Org max API v67');
    expect(title).toContain(`below v${FLOOR}`);
  });

  it('omits the behind part when nothing is below the floor', () => {
    const { text } = describeAuditPill({
      release: { release: "Summer '26", apiVersion: 67, preview: false },
      types: [{ label: 'Apex Classes', versions: [bucket(62, 'A', 'B', 'C', 'D', 'E')] }],
    });
    expect(text).toBe('API v67');
  });
});

describe('api-version-audit feature', () => {
  it('renders nothing until activated (no always-on pill)', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.init?.();
    expect(document.querySelector(`.${PANEL_CLASS}`)).toBeNull();
  });

  it('onActivate opens a view with the org-max summary and histogram rows', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();

    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`);
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('API v67 · 3 behind');
    expect(panel!.querySelectorAll(`.${PANEL_CLASS}-row`)).toHaveLength(7);
    const below = panel!.querySelectorAll('[data-below-floor="true"]');
    expect(below).toHaveLength(3);
    expect(panel!.textContent).toContain("Org max: v67 — Summer '26");
    expect(panel!.textContent).not.toContain('(preview)');
  });

  it('covers Lightning Web Components and Aura alongside Apex and Flows', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`)!;
    expect(panel.textContent).toContain('Lightning Web Components');
    expect(panel.textContent).toContain('Aura Components');
    expect(panel.textContent).toContain('oldCard');
  });

  it('below-floor rows are collapsed disclosure buttons naming the components', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`)!;

    const rows = [...panel.querySelectorAll<HTMLElement>('[data-below-floor="true"]')];
    expect(rows.map((r) => r.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);

    const apexRow = rows[0]!;
    expect(apexRow.getAttribute('aria-expanded')).toBe('false');
    expect(apexRow.getAttribute('aria-label')).toContain('1 component on API v40');
    expect(apexRow.getAttribute('aria-label')).toContain(`below the v${FLOOR} floor`);

    const list = panel.querySelector<HTMLElement>(`#${apexRow.getAttribute('aria-controls')}`)!;
    expect(list.hidden).toBe(true);
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['LegacyController']);
  });

  it('clicking a below-floor row toggles its name list and aria-expanded', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`)!;
    const row = panel.querySelector<HTMLElement>('[data-below-floor="true"]')!;
    const list = panel.querySelector<HTMLElement>(`#${row.getAttribute('aria-controls')}`)!;

    row.click();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);

    row.click();
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);
  });

  it('on-floor rows are inert — no button, no name list', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`)!;
    const onFloor = [...panel.querySelectorAll<HTMLElement>(`.${PANEL_CLASS}-row`)].filter(
      (r) => r.dataset['belowFloor'] !== 'true',
    );
    expect(onFloor).toHaveLength(4);
    for (const row of onFloor) {
      expect(row.tagName).toBe('DIV');
      expect(row.hasAttribute('aria-expanded')).toBe(false);
    }
    expect(panel.querySelectorAll(`.${PANEL_CLASS}-names`)).toHaveLength(3);
  });

  it('gives each name list a unique id so aria-controls never collides', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    const panel = document.querySelector<HTMLElement>(`.${PANEL_CLASS}`)!;
    const ids = [...panel.querySelectorAll(`.${PANEL_CLASS}-names`)].map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(Boolean)).toBe(true);
  });

  it('still renders Apex/Trigger when the Flow query fails', async () => {
    const feature = createApiVersionAuditFeature({
      api: fakeApi({
        toolingQuery: async (soql: string) => {
          if (soql.includes('FROM Flow')) throw new Error('INVALID_TYPE');
          const type = /FROM (\w+)/.exec(soql)?.[1] ?? '';
          const records = TOOLING_ROWS[type] ?? [];
          return { records, size: records.length, done: true };
        },
      }),
    });
    await feature.onActivate?.();
    const panelText = document.querySelector(`.${PANEL_CLASS}`)?.textContent ?? '';
    expect(panelText).toContain('Apex Classes');
    expect(panelText).toContain('Apex Triggers');
    expect(panelText).not.toContain('Flows');
  });

  it('U119: an org ahead of the calendar (kind unknown) is marked ahead of the calendar, not preview', async () => {
    const feature = createApiVersionAuditFeature({
      api: fakeApi({
        apiGet: async () => [
          { version: '67.0', label: "Summer '26" },
          { version: '68.0', label: "Winter '27" },
        ],
      }),
    });
    await feature.onActivate?.();
    expect(document.querySelector(`.${PANEL_CLASS}`)?.textContent).toContain(
      "Org max: v68 — Winter '27 (ahead of the calendar)",
    );
    expect(document.querySelector(`.${PANEL_CLASS}`)?.textContent).not.toContain('(preview)');
  });

  it('renders nothing when every fetch fails', async () => {
    const feature = createApiVersionAuditFeature({
      api: fakeApi({
        apiGet: async () => {
          throw new Error('no versions');
        },
        toolingQuery: async () => {
          throw new Error('no tooling');
        },
      }),
    });
    await feature.onActivate?.();
    expect(document.querySelector(`.${PANEL_CLASS}`)).toBeNull();
  });

  it('teardown closes an open view', async () => {
    const feature = createApiVersionAuditFeature({ api: fakeApi() });
    await feature.onActivate?.();
    expect(document.querySelector(`.${PANEL_CLASS}`)).not.toBeNull();
    await feature.teardown?.();
    expect(document.querySelector(`.${PANEL_CLASS}`)).toBeNull();
  });
});
