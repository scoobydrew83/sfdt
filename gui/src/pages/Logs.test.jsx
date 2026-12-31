import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import LogsPage from './Logs.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({ api: { logs: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('LogsPage — drift logs', () => {
  it('U021: a failed drift run says drift is unknown, not "No drift detected"', async () => {
    api.logs.mockResolvedValue({
      logs: [{
        type: 'drift',
        timestamp: '2026-12-18T12:00:00.000Z',
        org: 'dev',
        exitCode: 1,
        data: { status: 'error', components: [], error: 'The drift check exited with code 1.' },
      }],
    });
    render(<LogsPage />);
    await waitFor(() => expect(screen.getByText('Run History')).toBeInTheDocument());
    fireEvent.click(screen.getByTitle('Expand details'));
    expect(screen.getByText(/The drift check exited with code 1\. Drift is unknown\./)).toBeInTheDocument();
    expect(screen.queryByText(/No drift detected/)).toBeNull();
  });

  it('U024: an incomplete drift run lists what was not compared with the reason, not "No drift detected"', async () => {
    api.logs.mockResolvedValue({
      logs: [{
        type: 'drift',
        timestamp: '2026-12-30T12:00:00.000Z',
        org: 'prod',
        exitCode: 0,
        data: { status: 'incomplete', components: [{ name: 'Sales/', type: 'Report', drift: 'Not compared', reason: 'a folder' }] },
      }],
    });
    render(<LogsPage />);
    await waitFor(() => expect(screen.getByText('Run History')).toBeInTheDocument());
    fireEvent.click(screen.getByTitle('Expand details'));
    expect(screen.getByText('Not compared: a folder')).toBeInTheDocument();
    expect(screen.queryByText(/No drift detected/)).toBeNull();
  });

  it('a clean drift run says no drift was detected', async () => {
    api.logs.mockResolvedValue({
      logs: [{ type: 'drift', timestamp: '2026-12-18T12:00:00.000Z', org: 'dev', exitCode: 0, data: { status: 'clean', components: [] } }],
    });
    render(<LogsPage />);
    await waitFor(() => expect(screen.getByText('Run History')).toBeInTheDocument());
    fireEvent.click(screen.getByTitle('Expand details'));
    expect(screen.getByText(/No drift detected/)).toBeInTheDocument();
  });
});
