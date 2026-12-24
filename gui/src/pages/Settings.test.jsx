import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import SettingsPage from './Settings.jsx';

vi.mock('../api.js', () => ({
  api: {
    getConfig: vi.fn().mockResolvedValue({
      defaultOrg: 'dev',
      plugins: ['sfdt-plugin-x'],
      pluginOptions: { autoDiscover: true },
    }),
  },
}));

describe('Settings page', () => {
  it('V21: offers no plugin setting', async () => {
    render(<SettingsPage />);
    expect(await screen.findByText('Features')).toBeInTheDocument();
    expect(screen.queryByText('Plugins')).not.toBeInTheDocument();
    expect(screen.queryByText('Auto-discover Plugins')).not.toBeInTheDocument();
  });
});
