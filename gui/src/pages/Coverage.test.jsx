import { render, screen, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import CoveragePage from './Coverage.jsx';
import { api } from '../api.js';

vi.mock('../App.jsx', async () => {
  const { createContext } = await import('react');
  return { ChatContext: createContext({ openChat: () => {} }) };
});
vi.mock('../components/CommandRunner.jsx', () => ({ default: () => null }));
vi.mock('../api.js', () => ({
  api: { testRuns: vi.fn(), orgs: vi.fn(), coverageOrgWide: vi.fn(), project: vi.fn() },
}));

const card = (label) => screen.getByText(label).parentElement.textContent;

beforeEach(() => {
  api.orgs.mockResolvedValue({ orgs: [] });
  api.coverageOrgWide.mockResolvedValue(null);
  api.testRuns.mockResolvedValue({
    runs: [{ date: '2026-12-25T10:00:00Z', coverage: 80, tests: [], classCoverage: [{ name: 'A', percent: 80 }, { name: 'B', percent: 95 }] }],
  });
});

describe('Coverage page threshold', () => {
  it('is the threshold of the project', async () => {
    api.project.mockResolvedValue({ coverageThreshold: 90 });
    render(<CoveragePage />);
    await waitFor(() => expect(card('Threshold')).toContain('90%'));
    expect(card('Below Threshold')).toContain('1');
  });

  it('is 75 when the project cannot be read', async () => {
    api.project.mockRejectedValue(new Error('offline'));
    render(<CoveragePage />);
    await waitFor(() => expect(card('Below Threshold')).toContain('0'));
    expect(card('Threshold')).toContain('75%');
  });
});
