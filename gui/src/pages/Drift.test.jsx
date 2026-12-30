import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import DriftPage from './Drift.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({ api: { drift: vi.fn() } }));

const chat = vi.hoisted(() => ({ setPageContext: vi.fn(), openChat: vi.fn() }));
vi.mock('../App.jsx', () => ({ ChatContext: { _currentValue: chat, _currentValue2: chat } }));

beforeEach(() => {
  vi.clearAllMocks();
  api.drift.mockResolvedValue({ date: null, status: null, components: [] });
});

describe('DriftPage', () => {
  it('shows empty state when no components', async () => {
    render(<DriftPage />);
    await waitFor(() => expect(api.drift).toHaveBeenCalled());
    expect(screen.getByText(/No drift data/i)).toBeInTheDocument();
  });

  it('renders drifted components in the table', async () => {
    api.drift.mockResolvedValue({
      date: '2026-04-29T12:00:00.000Z',
      status: 'drift',
      components: [
        { name: 'MyClass', type: 'ApexClass', drift: 'drift' },
        { name: 'CleanClass', type: 'ApexClass', drift: 'clean' },
      ],
    });
    render(<DriftPage />);
    await waitFor(() => expect(screen.getByText('MyClass')).toBeInTheDocument());
    expect(screen.getByText('CleanClass')).toBeInTheDocument();
  });

  it('never renders raw objects as text', async () => {
    api.drift.mockResolvedValue({
      date: '2026-04-29T12:00:00.000Z',
      status: 'drift',
      components: [{ name: 'MyClass', type: 'ApexClass', drift: 'drift' }],
    });
    render(<DriftPage />);
    await waitFor(() => expect(api.drift).toHaveBeenCalled());
    expect(document.body.textContent).not.toContain('[object Object]');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('pushes drift page context and shows the Ask AI button when drift exists', async () => {
    api.drift.mockResolvedValue({
      date: null,
      org: 'prod',
      components: [{ name: 'MyClass', type: 'ApexClass', drift: 'drift' }],
    });
    render(<DriftPage />);
    await waitFor(() => expect(chat.setPageContext).toHaveBeenCalled());
    const ctx = chat.setPageContext.mock.calls[0][0];
    expect(ctx.page).toBe('Drift');
    expect(ctx.data).toMatchObject({ org: 'prod', driftedCount: 1, components: ['MyClass'] });
    expect(screen.getByText(/Ask AI about this drift/i)).toBeInTheDocument();
  });

  it('filters to a tab and shows the no-matches state when empty', async () => {
    api.drift.mockResolvedValue({
      date: null,
      components: [{ name: 'MyClass', type: 'ApexClass', drift: 'drift' }],
    });
    render(<DriftPage />);
    await waitFor(() => expect(screen.getByText('MyClass')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: /Clean/i }));
    expect(screen.getByText(/No matches/i)).toBeInTheDocument();
    expect(screen.queryByText('MyClass')).not.toBeInTheDocument();
  });

  it('U021: a failed drift check says drift is unknown, never clean', async () => {
    api.drift.mockResolvedValue({
      date: '2026-12-18T12:00:00.000Z',
      status: 'error',
      error: 'The drift check exited 1; drift is unknown.',
      components: [],
    });
    render(<DriftPage />);
    await waitFor(() => expect(screen.getByText(/drift is unknown/i)).toBeInTheDocument());
    expect(screen.queryByText('Clean')).toBeNull();
    expect(screen.queryByText(/No drift data/i)).toBeNull();
  });

  it('U021: components the drift script records as Added, Modified or Deleted count as drifted', async () => {
    api.drift.mockResolvedValue({
      date: '2026-12-18T12:00:00.000Z',
      status: 'drift',
      org: 'prod',
      components: [
        { name: 'ExampleService', type: 'Unknown', drift: 'Modified' },
        { name: 'Account.Example_Field__c', type: 'Unknown', drift: 'Added' },
        { name: 'Example_Flow', type: 'Unknown', drift: 'Deleted' },
      ],
    });
    render(<DriftPage />);
    await waitFor(() => expect(chat.setPageContext).toHaveBeenCalled());
    expect(chat.setPageContext.mock.calls[0][0].data.driftedCount).toBe(3);
    expect(screen.getByText(/3 drifted/)).toBeInTheDocument();
    expect(screen.getByText(/Ask AI about this drift/i)).toBeInTheDocument();
    for (const label of ['Modified', 'Added', 'Deleted']) {
      expect(screen.getByText(label, { selector: '.badge' })).toBeInTheDocument();
    }
    expect(screen.queryByText('Unknown', { selector: '.badge' })).toBeNull();
  });

  it('U024: an incomplete check shows what was not compared with the reason, and neither Clean nor drifted', async () => {
    api.drift.mockResolvedValue({
      date: '2026-12-30T12:00:00.000Z',
      status: 'incomplete',
      components: [{ name: 'Sales/', type: 'Report', drift: 'Not compared', reason: 'a folder' }],
    });
    render(<DriftPage />);
    await waitFor(() => expect(chat.setPageContext).toHaveBeenCalled());
    expect(chat.setPageContext.mock.calls[0][0].data.driftedCount).toBe(0);
    expect(screen.getByText('1 not compared')).toBeInTheDocument();
    expect(screen.getByText('Not compared', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.getByText('a folder')).toBeInTheDocument();
    expect(screen.queryByText('Clean', { ignore: '[role="tab"]' })).toBeNull();
    expect(screen.queryByText(/drifted/)).toBeNull();
    expect(screen.queryByText(/Ask AI about this drift/i)).toBeNull();
  });

  it('U024: components that were not compared do not count as drifted next to those that differ', async () => {
    api.drift.mockResolvedValue({
      date: '2026-12-30T12:00:00.000Z',
      status: 'drift',
      components: [
        { name: 'Changed', type: 'ApexClass', drift: 'Modified' },
        { name: 'Admin', type: 'Profile', drift: 'Not compared', reason: 'it is partial' },
      ],
    });
    render(<DriftPage />);
    await waitFor(() => expect(screen.getByText(/1 drifted/)).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: /Not compared/ })).toBeInTheDocument();
  });

  it('U021: with no drift snapshot yet the page does not say Clean', async () => {
    render(<DriftPage />);
    await waitFor(() => expect(screen.getByText(/No drift data/i)).toBeInTheDocument());
    expect(screen.queryByText('Clean')).toBeNull();
  });
});
