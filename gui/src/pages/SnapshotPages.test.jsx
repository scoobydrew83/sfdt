import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import AuditPage from './Audit.jsx';
import MonitorPage from './Monitor.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({
  api: { audit: vi.fn(async () => null), monitor: vi.fn(async () => null) },
  stream: {},
}));
vi.mock('./Docs.jsx', () => ({
  SnapshotRunCard: ({ onComplete }) => <button onClick={onComplete}>finish run</button>,
}));
vi.mock('../components/HealthChecks.jsx', async () => {
  const { useEffect } = await import('react');
  return { default: ({ fetcher }) => { useEffect(() => { fetcher(); }, [fetcher]); return null; } };
});

it.each([['audit', AuditPage], ['monitor', MonitorPage]])('the %s page reads the new snapshot after a run', async (name, Page) => {
  render(<Page />);
  expect(api[name]).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('finish run'));
  await waitFor(() => expect(api[name]).toHaveBeenCalledTimes(2));
});
