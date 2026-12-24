import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import AgentTestPage from './AgentTest.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({ api: { orgs: vi.fn() } }));
// Stand-in that shows what the page would run, so the test reads the request.
vi.mock('../components/CommandRunner.jsx', () => ({
  default: ({ label, extraParams }) => (
    <div data-testid="runner" data-params={JSON.stringify(extraParams)}>{label}</div>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  api.orgs.mockResolvedValue({ orgs: [] });
});

describe('AgentTestPage', () => {
  it('U085: names both definition types and sends the chosen test runner', async () => {
    render(<AgentTestPage />);
    await waitFor(() => expect(api.orgs).toHaveBeenCalled());
    expect(screen.getAllByText(/AiTestingDefinition/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/AiEvaluationDefinition/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByPlaceholderText(/Support_Eval/), { target: { value: 'Studio_Test' } });
    fireEvent.change(screen.getByLabelText(/Test runner/i), { target: { value: 'agentforce-studio' } });

    const runner = screen.getByTestId('runner');
    expect(runner.textContent).toContain('--test-runner agentforce-studio');
    expect(JSON.parse(runner.dataset.params)).toMatchObject({ spec: 'Studio_Test', testRunner: 'agentforce-studio' });
  });
});
