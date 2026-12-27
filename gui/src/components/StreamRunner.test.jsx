import { render, screen, fireEvent, act } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import StreamRunner from './StreamRunner.jsx';

const chat = vi.hoisted(() => ({ openChat: vi.fn(), setPageContext: vi.fn() }));
vi.mock('../App.jsx', () => ({ ChatContext: { _currentValue: chat, _currentValue2: chat } }));

it('reports a status once, not again when the parent renders with a new callback', () => {
  const seen = [];
  const handle = { close() {} };
  const runner = () => <StreamRunner label="Deploy" streamFn={() => handle} onStatusChange={(status) => seen.push(status)} />;
  const { rerender } = render(runner());
  fireEvent.click(screen.getByRole('button', { name: /Run/ }));
  act(() => handle.onmessage({ data: { type: 'result', exitCode: 0 } }));
  rerender(runner());
  rerender(runner());
  expect(seen).toEqual(['idle', 'running', 'done']);
});
