import { detectContext, CONTEXTS } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import {
  getSalesforceApi,
  type SalesforceApiClient,
} from '../lib/salesforce-api.js';
import { showToast } from '../ui/toast.js';
import { presentView, type ViewHandle } from '../ui/present-view.js';
import {
  shapeClassCoverage,
  classCoverageBand,
  type RawClassCoverageRow,
  type ClassCoverageRow,
} from '@sfdt/flow-core';
import { button, toolbar } from '../lib/ui-controls.js';
import { meterCard, meterGrid, type MeterTone } from '../ui/meter-card.js';
import { emptyPanel, renderSfError } from '../ui/panels.js';

export const shapeCoverage = shapeClassCoverage;
export const coverageBand = classCoverageBand;
export type RawCoverageRow = RawClassCoverageRow;
export type CoverageRow = ClassCoverageRow;

// GUARD(test: extension/test/setup-feature-guards.test.ts::code coverage paints high coverage as healthy): high coverage would be painted red
const BAND_TONE: Record<'green' | 'amber' | 'red' | 'none', MeterTone> = {
  green: 'ok',
  amber: 'warn',
  red: 'bad',
  none: 'idle',
};

export interface CodeCoverageOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
}

export function createCodeCoverageFeature(options: CodeCoverageOptions = {}): Feature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();

  let view: ViewHandle | null = null;

  function close(): void {
    view?.close();
    view = null;
  }

  function pctLabel(pct: number | null): string {
    return pct === null ? '—' : `${(pct * 100).toFixed(1)}%`;
  }

  async function fetchAndRender(results: HTMLElement, status: HTMLSpanElement): Promise<void> {
    status.textContent = 'Loading…';
    while (results.firstChild) results.removeChild(results.firstChild);
    try {
      const [orgWide, perClass] = await Promise.all([
        api.toolingQuery<{ PercentCovered?: number }>(
          'SELECT PercentCovered FROM ApexOrgWideCoverage',
        ),
        api.toolingQuery<RawCoverageRow>(
          'SELECT ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate',
        ),
      ]);

      const rows = shapeCoverage(perClass.records);
      const orgPct = orgWide.records[0]?.PercentCovered;
      status.textContent = `${rows.length} component${rows.length === 1 ? '' : 's'}`;

      const orgFrac = typeof orgPct === 'number' ? orgPct / 100 : null;
      const summary = meterCard({
        doc,
        label: 'Org-wide Apex coverage',
        value: typeof orgPct === 'number' ? `${orgPct}%` : '—',
        sub: '· 75% required to deploy',
        pct: orgFrac ?? 0,
        tone: BAND_TONE[coverageBand(orgFrac)],
      });
      summary.classList.add('sfdt-below');
      results.appendChild(summary);

      if (rows.length === 0) {
        // GUARD(test: extension/test/code-coverage.test.ts::shows a friendly empty state when there is no coverage data): no test run would look like no coverage
        results.appendChild(
          emptyPanel('No coverage data yet.', {
            hint: 'Salesforce only reports coverage from the last test run. Run tests with the Apex Test Runner, then open this again.',
            iconName: 'gauge',
            doc,
          }),
        );
        return;
      }

      const grid = meterGrid(doc);
      for (const r of rows) {
        grid.appendChild(
          meterCard({
            doc,
            label: r.name,
            value: pctLabel(r.pct),
            sub: `· ${r.covered}/${r.total} lines`,
            pct: r.pct ?? 0,
            tone: BAND_TONE[coverageBand(r.pct)],
          }),
        );
      }
      results.appendChild(grid);
    } catch (err) {
      results.appendChild(renderSfError(err, { doc }));
      status.textContent = 'Failed';
    }
  }

  async function open(): Promise<void> {
    close();

    const body = doc.createElement('div');
    body.className = 'sfdt-view-body';
    const bar = toolbar(doc);
    const status = doc.createElement('span');
    status.className = 'sfdt-muted';
    const refreshBtn = button({ label: 'Refresh', iconName: 'refresh', small: true, doc });
    refreshBtn.classList.add('sfdt-toolbar-end');
    bar.appendChild(status);
    bar.appendChild(refreshBtn);
    body.appendChild(bar);
    const main = doc.createElement('div');
    main.className = 'sfdt-view-main';
    body.appendChild(main);

    const results = doc.createElement('div');
    main.appendChild(results);

    view = presentView({
      title: 'Apex Code Coverage',
      iconName: 'gauge',
      body,
      doc,
      width: '820px',
      onClose: () => { view = null; },
    });

    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      await fetchAndRender(results, status);
      refreshBtn.disabled = false;
    });
    await fetchAndRender(results, status);
  }

  return {
    manifest: {
      id: 'apex-coverage',
      name: 'Apex Code Coverage',
      contexts: [
        CONTEXTS.SETUP_FLOWS,
        CONTEXTS.SETUP_OTHER,
        CONTEXTS.FLOW_BUILDER,
        CONTEXTS.FLOW_TRIGGER_EXPLORER,
      ],
    },

    async onActivate() {
      const ctx = detectContext({ location: { href: win.location.href } }, doc);
      if (ctx === CONTEXTS.NONE) {
        showToast('Open a Salesforce page to view Apex coverage.', { doc, kind: 'warning' });
        return;
      }
      await open();
    },
  };
}

export function _codeCoverageTestApi() {
  return { shapeCoverage, coverageBand };
}
