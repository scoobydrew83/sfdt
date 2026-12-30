import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import PullPage from './Pull.jsx';

const close = vi.fn();
vi.mock('../api.js', () => ({
  api: new Proxy({}, { get: () => vi.fn(async () => ({})) }),
  stream: { pull: vi.fn(() => ({ close })) },
}));

it('U019: after a cancel the page says that a started retrieve may still finish, until the next run', async () => {
  render(<PullPage />);
  const start = () => fireEvent.click(screen.getByRole('button', { name: /Run/ }));
  start();
  expect(screen.queryByText(/may still finish/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(close).toHaveBeenCalled();
  expect(await screen.findByText(/A retrieve that had already started may still finish/)).toBeTruthy();
  start();
  expect(screen.queryByText(/may still finish/)).toBeNull();
});
