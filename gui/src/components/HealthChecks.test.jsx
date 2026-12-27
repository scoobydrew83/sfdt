import { render, screen } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import HealthChecks from './HealthChecks.jsx';

const chat = vi.hoisted(() => ({ openChat: vi.fn(), setPageContext: vi.fn() }));
vi.mock('../App.jsx', () => ({ ChatContext: { _currentValue: chat, _currentValue2: chat } }));

it('a failed request shows its error, not an empty page', async () => {
  const fetcher = () => Promise.reject(new Error('snapshot unreadable'));
  render(<HealthChecks title="Org Audit" pageKey="audit" command="audit all" fetcher={fetcher} />);
  expect(await screen.findByText(/snapshot unreadable/)).toBeInTheDocument();
});
