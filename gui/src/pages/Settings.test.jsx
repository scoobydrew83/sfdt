import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SettingsPage from './Settings.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({
  api: {
    getConfig: vi.fn().mockResolvedValue({
      defaultOrg: 'dev',
      plugins: ['sfdt-plugin-x'],
      pluginOptions: { autoDiscover: true },
    }),
    setConfig: vi.fn(),
    listPrompts: vi.fn(),
    flowCoreInfo: vi.fn(),
    checkUpdates: vi.fn(),
  },
}));

describe('Settings page', () => {
  it('V21: offers no plugin setting', async () => {
    render(<SettingsPage />);
    expect(await screen.findByText('Features')).toBeInTheDocument();
    expect(screen.queryByText('Plugins')).not.toBeInTheDocument();
    expect(screen.queryByText('Auto-discover Plugins')).not.toBeInTheDocument();
  });

  it('the default org is read-only, because the server refuses to change it', async () => {
    render(<SettingsPage />);
    expect(await screen.findByDisplayValue('dev')).toBeDisabled();
  });

  it('a refused save shows the reason the server gave', async () => {
    api.setConfig.mockRejectedValue(Object.assign(new Error('403'), { detail: 'This config key cannot be set via the API' }));
    render(<SettingsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Save' }))[0]);
    expect(await screen.findByText('This config key cannot be set via the API')).toBeInTheDocument();
  });

  it('a prompt override that sfdt ignores is marked as not in use', async () => {
    api.listPrompts.mockResolvedValue({ prompts: [{ key: 'review', label: 'Review', current: 'mine', default: 'd', overridden: true, ignored: true }] });
    render(<SettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'AI Prompts' }));
    expect(await screen.findByText(/This override is not in use/)).toBeInTheDocument();
  });

  it('offers the update only when the CLI itself has a newer version', async () => {
    api.flowCoreInfo.mockResolvedValue({ installedVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true });
    api.checkUpdates.mockResolvedValue({ current: '2.0.0', latest: '2.0.0', updateAvailable: false });
    render(<SettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Flow Core' }));
    expect(await screen.findByText('sfdt update')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Update sfdt/ })).toBeNull();
  });
});
