import { render, screen, fireEvent, act } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import UpdateModal from './UpdateModal.jsx';
import { stream } from '../api.js';

vi.mock('../api.js', () => ({ stream: { update: vi.fn() } }));

it('a refused update shows the reason the server gave', () => {
  const handle = { close() {} };
  stream.update.mockReturnValue(handle);
  render(<UpdateModal current="1.0.0" latest="1.1.0" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^(Update|Install|Start)/i }));
  act(() => handle.onerror(new Error('An update is already in progress')));
  expect(screen.getByText(/An update is already in progress/)).toBeInTheDocument();
});
