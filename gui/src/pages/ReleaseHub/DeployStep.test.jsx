/**
 * Regression cover for issue #346: the Release Hub's "Validation completed"
 * banner rendered off `deploymentMode === 'validate'` alone, so it appeared the
 * instant the stream opened and claimed a result before anything had run.
 *
 * These tests drive the SSE handle by hand (same fake-EventSource convention as
 * CommandRunner.test.jsx) so the banner can be asserted at each point of the
 * run lifecycle: not started, mid-stream, and after the terminal `result`.
 */
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import DeployStep from './DeployStep.jsx';
import { api, stream } from '../../api.js';

vi.mock('../../api.js', () => ({
  api: {
    orgs: vi.fn(),
    project: vi.fn(),
    deployHistory: vi.fn(),
    detectTests: vi.fn(),
  },
  stream: { deploy: vi.fn() },
}));

const chat = vi.hoisted(() => ({ openChat: vi.fn(), setPageContext: vi.fn() }));
vi.mock('../../App.jsx', () => ({ ChatContext: { _currentValue: chat, _currentValue2: chat } }));

function makeFakeEs() {
  const es = { handlers: {}, closed: false };
  Object.defineProperty(es, 'onmessage', { set(fn) { es.handlers.message = fn; } });
  Object.defineProperty(es, 'onerror', { set(fn) { es.handlers.error = fn; } });
  es.close = () => { es.closed = true; };
  return es;
}

const MANIFEST = { relPath: 'manifest/release/rl-1-package.xml' };
const BANNER = /Validation completed against/i;

let fakeEs;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fakeEs = makeFakeEs();
  stream.deploy.mockReturnValue(fakeEs);
  api.orgs.mockResolvedValue({ orgs: [{ alias: 'prod', username: 'a@b.com' }, { alias: 'uat', username: 'c@d.com' }] });
  api.project.mockResolvedValue({ org: 'prod' });
  api.deployHistory.mockResolvedValue({ history: [] });
  api.detectTests.mockResolvedValue({ tests: [] });
});

const emit = (payload) => act(() => { fakeEs.handlers.message({ data: payload }); });

/** Render, wait for the org to load, switch to Validate Only, and execute. */
async function startValidation() {
  render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('option', { name: /prod/ })).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: /Validate Only/i }));
  fireEvent.click(screen.getByRole('button', { name: /Execute Validation/i }));
  await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
}

describe('DeployStep validation banner', () => {
  it('does not claim completion before the run starts', async () => {
    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(api.orgs).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Validate Only/i }));
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('does not render the banner while the stream is still running', async () => {
    await startValidation();
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
    emit({ type: 'log', line: 'Validating deployment...' });
    emit({ type: 'log', line: 'Running tests...' });
    expect(screen.getByText('Running tests...')).toBeInTheDocument();
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('renders the banner with the job id once the run completes successfully', async () => {
    await startValidation();
    emit({ type: 'log', line: 'Validation Job ID: 0Af000000000001AAA' });
    emit({ type: 'result', exitCode: 0, content: { validationJobId: '0Af000000000001AAA' } });

    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(screen.getByText('0Af000000000001AAA')).toBeInTheDocument();
    expect(screen.queryByText(/wasn’t captured/)).not.toBeInTheDocument();
  });

  it('renders the no-job-id variant only after a successful run without an id', async () => {
    await startValidation();
    emit({ type: 'result', exitCode: 0 });

    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(screen.getByText(/wasn’t captured/)).toBeInTheDocument();
  });

  it('never renders the banner for a failed validation', async () => {
    await startValidation();
    emit({ type: 'log', line: 'Deployment failed: INVALID_FIELD' });
    emit({ type: 'result', exitCode: 1 });

    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('retracts the banner when the run is restarted from the runner', async () => {
    await startValidation();
    emit({ type: 'result', exitCode: 0, content: { validationJobId: '0Af000000000001AAA' } });
    expect(screen.getByText(BANNER)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Run again/i }));
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });
});

describe('DeployStep validation rehydrate', () => {
  const key = `sfdt_validation_${MANIFEST.relPath}`;

  it('reuses a stored job id for the org it was validated against', async () => {
    localStorage.setItem(key, JSON.stringify({
      validationJobId: '0Af000000000009AAA',
      targetOrg: 'prod',
      timestamp: Date.now(),
    }));

    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Execute Deployment/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /Execute Deployment/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    expect(stream.deploy.mock.calls[0][0]).toMatchObject({ validationJobId: '0Af000000000009AAA' });
  });

  it('ignores a stored job id belonging to a different org and never retargets', async () => {
    localStorage.setItem(key, JSON.stringify({
      validationJobId: '0Af000000000009AAA',
      targetOrg: 'uat',
      timestamp: Date.now(),
    }));

    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Execute Deployment/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /Execute Deployment/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    const payload = stream.deploy.mock.calls[0][0];
    expect(payload.org).toBe('prod');
    expect(payload.validationJobId).toBeUndefined();
  });

  it('drops a stored job id older than the TTL', async () => {
    localStorage.setItem(key, JSON.stringify({
      validationJobId: '0Af000000000009AAA',
      targetOrg: 'prod',
      timestamp: Date.now() - 2 * 60 * 60 * 1000,
    }));

    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Execute Deployment/i })).toBeEnabled());
    expect(localStorage.getItem(key)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Execute Deployment/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    expect(stream.deploy.mock.calls[0][0].validationJobId).toBeUndefined();
  });
});

describe('DeployStep after a run', () => {
  const KEY = `sfdt_validation_${MANIFEST.relPath}`;
  const store = (targetOrg) =>
    localStorage.setItem(KEY, JSON.stringify({ validationJobId: '0Af000000000009AAA', targetOrg, timestamp: Date.now() }));

  it('a finished validation stays on this step', async () => {
    const onMarkDone = vi.fn();
    render(<DeployStep manifest={MANIFEST} onMarkDone={onMarkDone} />);
    await waitFor(() => expect(screen.getByRole('option', { name: /prod/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Validate Only/i }));
    fireEvent.click(screen.getByRole('button', { name: /Execute Validation/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    emit({ type: 'result', exitCode: 0, content: {} });
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(onMarkDone).not.toHaveBeenCalled();
  });

  it('a finished deploy forgets the validation job it used', async () => {
    store('prod');
    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('option', { name: /prod/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Execute Deployment/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    emit({ type: 'result', exitCode: 0, content: {} });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('looking at another org keeps the validation job of the first', async () => {
    store('prod');
    render(<DeployStep manifest={MANIFEST} onMarkDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByDisplayValue(/prod/)).toBeInTheDocument());
    const org = screen.getByDisplayValue(/prod/);
    fireEvent.change(org, { target: { value: 'uat' } });
    fireEvent.change(org, { target: { value: 'prod' } });
    fireEvent.click(screen.getByRole('button', { name: /Execute Deployment/i }));
    await waitFor(() => expect(stream.deploy).toHaveBeenCalled());
    expect(stream.deploy.mock.calls[0][0]).toMatchObject({ org: 'prod', validationJobId: '0Af000000000009AAA' });
  });
});

describe('DeployStep Salesforce advisories', () => {
  it('G03: shows the advisories the server read from the finished run', async () => {
    await startValidation();
    emit({
      type: 'result',
      exitCode: 0,
      content: { advisories: [{ code: 'ApexApiVersionRetirement', message: 'Classes saved at a retiring API version' }] },
    });
    const panel = screen.getByRole('status', { name: /Salesforce advisories/i });
    expect(panel).toHaveTextContent('ApexApiVersionRetirement');
    expect(panel).toHaveTextContent('Classes saved at a retiring API version');

    fireEvent.click(screen.getByRole('button', { name: /Run again/i }));
    expect(screen.queryByRole('status', { name: /Salesforce advisories/i })).not.toBeInTheDocument();
  });

  it('G03: says the advisories could not be read instead of showing a clean run', async () => {
    await startValidation();
    emit({ type: 'result', exitCode: 0, content: { advisoriesUnread: true } });
    const panel = screen.getByRole('status', { name: /Salesforce advisories/i });
    expect(panel).toHaveTextContent(/could not be read/i);
  });

  it('G03: shows no advisory panel when the run has none', async () => {
    await startValidation();
    emit({ type: 'result', exitCode: 0 });
    expect(screen.queryByRole('status', { name: /Salesforce advisories/i })).not.toBeInTheDocument();
  });
});
