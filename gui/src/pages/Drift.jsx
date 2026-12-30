import { useState, useEffect, useContext } from 'react';
import { api } from '../api.js';
import StatCard from '../components/StatCard.jsx';
import FilterTabs from '../components/FilterTabs.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import CommandRunner from '../components/CommandRunner.jsx';
import { ChatContext } from '../App.jsx';

// GUARD(test: gui/src/pages/Drift.test.jsx::U021: components the drift script records as Added, Modified or Deleted count): the drift script writes Added, Modified or Deleted, older snapshots drift
// GUARD(test: gui/src/pages/Drift.test.jsx::U024: an incomplete check shows what was not compared with the reason, and neither Clean nor drifted): a component that was not compared is neither clean nor drifted
const isNotCompared = (c) => c.drift === 'Not compared';
const isDrifted = (c) => (c.drift ?? '').toLowerCase() !== 'clean' && !isNotCompared(c);

export default function DriftPage() {
  const [data, setData]             = useState(null);
  const [loading, setLoading]       = useState(true);
  const [activeTab, setActiveTab]   = useState('All');
  const [refreshKey, setRefreshKey] = useState(0);
  const chat = useContext(ChatContext);

  useEffect(() => {
    setLoading(true);
    api.drift()
      .then((result) => {
        setData(result);
        if (result) {
          const allComponents = result.status === 'error' ? [] : (result.components ?? []);
          const drifted = allComponents.filter(isDrifted);
          chat?.setPageContext({
            page: 'Drift',
            data: {
              org: result.org ?? null,
              driftedCount: drifted.length,
              components: drifted.slice(0, 20).map((c) => c.name ?? ''),
            },
          });
        }
      })
      .catch(() => null)
      .finally(() => setLoading(false));
  }, [refreshKey, chat]);

  // GUARD(test: gui/src/pages/Drift.test.jsx::U021: a failed drift check says drift is unknown, never clean): a failed check read nothing, so it has no count
  const failed = data?.status === 'error';
  const components = failed ? [] : (data?.components ?? []);
  const driftCount = components.filter(isDrifted).length;
  const notComparedCount = components.filter(isNotCompared).length;
  const cleanCount = components.length - driftCount - notComparedCount;
  // GUARD(test: gui/src/pages/Drift.test.jsx::U021: with no drift snapshot yet the page does not say Clean): no snapshot yet is not clean
  const read = data?.status === 'clean' || data?.status === 'drift' || components.length > 0;

  const filtered = activeTab === 'All'
    ? components
    : activeTab === 'Drifted'
      ? components.filter(isDrifted)
      : activeTab === 'Not compared'
        ? components.filter(isNotCompared)
        : components.filter((c) => !isDrifted(c) && !isNotCompared(c));

  const filterTabs = [
    { label: 'All',     count: components.length },
    { label: 'Drifted', count: driftCount, variant: 'mod' },
    { label: 'Clean',   count: cleanCount },
    ...(notComparedCount > 0 ? [{ label: 'Not compared', count: notComparedCount }] : []),
  ];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <h1>Drift Detection</h1>
          <p className="page-subtitle">
            {data?.date
              ? `Last checked ${new Date(data.date).toLocaleString()}`
              : 'Compare local source against target org'}
          </p>
        </div>
      </div>

      <CommandRunner command="drift" label="Drift Check" onComplete={() => setRefreshKey((k) => k + 1)} />

      <div className="stats-grid mb-6" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <StatCard
          label="Components Checked"
          value={data ? components.length : '—'}
          accent="brand"
        />
        <StatCard
          label="Drifted"
          value={read ? driftCount : '—'}
          accent={failed ? 'red' : !read ? 'brand' : driftCount > 0 || notComparedCount > 0 ? 'red' : 'green'}
          trend={failed ? 'Check failed' : driftCount > 0 ? `▲ ${driftCount} drifted` : notComparedCount > 0 ? `${notComparedCount} not compared` : read ? 'Clean' : undefined}
          trendColor={failed || driftCount > 0 || notComparedCount > 0 ? 'danger' : 'success'}
        />
        <StatCard
          label="Last Scan"
          value={data?.date ? new Date(data.date).toLocaleDateString() : '—'}
          sub={data?.date ? new Date(data.date).toLocaleTimeString() : 'No scan yet'}
          accent="violet"
        />
      </div>

      {components.length > 0 && (
        <FilterTabs
          tabs={filterTabs}
          active={activeTab}
          onChange={setActiveTab}
        />
      )}

      {loading && <div className="spinner-center"><div className="spinner spinner-lg" /></div>}

      {!loading && failed && (
        <EmptyState
          title="The last drift check failed"
          message={`${data.error ?? 'The drift check did not finish.'} Drift is unknown; run the check again.`}
        />
      )}

      {!loading && !failed && components.length === 0 && (
        <EmptyState
          title="No drift data"
          message="Run sfdt drift to compare your local source against the target org."
        />
      )}

      {!loading && components.length > 0 && filtered.length === 0 && (
        <EmptyState title="No matches" message="Try a different filter." />
      )}

      {!loading && filtered.length > 0 && (
        <div className="card">
          <div className="card-head">
            <div className="card-title">Component Comparison</div>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--fg-subtle)', fontFamily: 'var(--font-mono)' }}>
              {filtered.length} of {components.length}
            </span>
            {driftCount > 0 && chat && (
              <button
                onClick={() => chat?.openChat('My org has drifted metadata. Can you help me decide which components to retrieve and what might have caused the drift?')}
                style={{
                  fontSize: '12px',
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--brand-300, #a5b4fc)',
                  background: 'var(--brand-50, #eef2ff)',
                  color: 'var(--brand-700, #4338ca)',
                  cursor: 'pointer',
                  marginLeft: '8px',
                }}
              >
                ✦ Ask AI about this drift
              </button>
            )}
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Type</th>
                <th>Drift Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c, i) => (
                <tr key={i}>
                  <td className="td-name">{c.name ?? '—'}</td>
                  <td className="td-mono">{c.type ?? '—'}</td>
                  <td>
                    <StatusBadge status={c.drift ?? 'unknown'} />
                    {c.reason && <span style={{ marginLeft: '8px', color: 'var(--fg-muted)', fontSize: 'var(--fs-xs)' }}>{c.reason}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
