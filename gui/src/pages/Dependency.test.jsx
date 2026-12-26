import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Dependency from './Dependency.jsx';

vi.mock('../api.js', () => ({
  api: {
    orgs: vi.fn().mockResolvedValue({ orgs: [{ alias: 'dev' }] }),
    resolveDependency: vi.fn(),
    dependencyNeighbors: vi.fn(),
    dependencyGaps: vi.fn(),
  },
}));

import { api } from '../api.js';

const seedNeighbors = {
  nodes: [{ id: 'bbb', name: 'Helper', type: 'ApexClass' }],
  edges: [{ source: 'aaa', target: 'bbb' }],
  references: { hasMore: false, shown: 1 },
  referencedBy: { hasMore: false, shown: 0 },
};

async function addSeed(user, name = 'MyClass') {
  await user.type(await screen.findByPlaceholderText(/component name/i), name);
  await user.click(screen.getByRole('button', { name: /add seed/i }));
}

describe('Dependency page — seed + expand', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders a type chip per graph source type using its label', async () => {
    render(<Dependency />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'LWC' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Custom Object' })).toBeInTheDocument();
  });

  it('adds a seed and shows a not-found message when unresolved', async () => {
    api.resolveDependency.mockResolvedValue({ found: false, name: 'Nope', type: 'ApexClass' });
    const user = userEvent.setup();
    render(<Dependency />);
    await addSeed(user, 'Nope');
    expect(await screen.findByText(/No .* named "Nope"/i)).toBeInTheDocument();
    expect(api.dependencyNeighbors).not.toHaveBeenCalled();
  });

  it('resolves a seed then fetches its neighbors', async () => {
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'MyClass', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValue(seedNeighbors);
    const user = userEvent.setup();
    render(<Dependency />);
    await addSeed(user);
    await waitFor(() => expect(api.dependencyNeighbors).toHaveBeenCalledWith('dev', 'aaa'));
  });

  it('shows a hub badge when a direction reports hasMore', async () => {
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'MyClass', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValue({ ...seedNeighbors, references: { hasMore: true, shown: 1 } });
    const user = userEvent.setup();
    render(<Dependency />);
    await addSeed(user);
    expect(await screen.findByText(/more/i)).toBeInTheDocument();
  });

  it('shows the gaps table when the Gaps toggle is on', async () => {
    api.dependencyGaps.mockResolvedValue({ from: { name: 'AccountSvc', type: 'ApexClass' }, gaps: [
      { ref: { toName: 'BillingHandler', toType: 'ApexClass', kind: 'apex-dynamic', evidence: "Type.forName('BillingHandler')", line: 42 }, status: 'inferred' },
    ] });
    const user = userEvent.setup();
    render(<Dependency />);
    await user.type(await screen.findByPlaceholderText(/component name/i), 'AccountSvc');
    await user.click(screen.getByRole('button', { name: /gaps/i }));
    expect(await screen.findByText('BillingHandler')).toBeInTheDocument();
    expect(screen.getByText(/apex-dynamic/i)).toBeInTheDocument();
  });

  it('overlays only "missing" inferred edges as dashed when Show inferred is on', async () => {
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'AccountSvc', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValue({ nodes: [], edges: [], references: { hasMore: false, shown: 0 }, referencedBy: { hasMore: false, shown: 0 } });
    api.dependencyGaps.mockResolvedValue({ from: { name: 'AccountSvc', type: 'ApexClass' }, gaps: [
      { ref: { toName: 'BillingHandler', toType: 'ApexClass', kind: 'apex-dynamic', evidence: "Type.forName('BillingHandler')", line: 1 }, status: 'missing' },
      { ref: { toName: 'AlreadyKnown',   toType: 'ApexClass', kind: 'apex-dynamic', evidence: "Type.forName('AlreadyKnown')",   line: 2 }, status: 'confirmed' },
    ] });
    const user = userEvent.setup();
    const { container } = render(<Dependency />);
    await user.type(await screen.findByPlaceholderText(/component name/i), 'AccountSvc');
    await user.click(screen.getByRole('button', { name: /add seed/i }));
    await screen.findByText('AccountSvc');
    await user.click(screen.getByRole('button', { name: /show inferred/i }));
    expect(await screen.findByText('BillingHandler')).toBeInTheDocument();
    expect(screen.queryByText('AlreadyKnown')).toBeNull();
    await waitFor(() => expect(container.querySelector('line[stroke-dasharray]')).toBeTruthy());
    expect(api.dependencyGaps).toHaveBeenCalledWith('dev', 'AccountSvc', 'ApexClass');
  });

  it('reconciles a "missing" ref onto an existing node instead of synthesizing a duplicate', async () => {
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'AccountSvc', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValue({
      nodes: [{ id: 'bbb', name: 'HelperSvc', type: 'ApexClass' }],
      edges: [{ source: 'aaa', target: 'bbb' }],
      references: { hasMore: false, shown: 1 },
      referencedBy: { hasMore: false, shown: 0 },
    });
    api.dependencyGaps.mockResolvedValue({ from: { name: 'AccountSvc', type: 'ApexClass' }, gaps: [
      { ref: { toName: 'HelperSvc', toType: 'ApexClass', kind: 'apex-dynamic', evidence: "Type.forName('HelperSvc')", line: 1 }, status: 'missing' },
    ] });
    const user = userEvent.setup();
    const { container } = render(<Dependency />);
    await user.type(await screen.findByPlaceholderText(/component name/i), 'AccountSvc');
    await user.click(screen.getByRole('button', { name: /add seed/i }));
    await screen.findByText('AccountSvc');
    await screen.findByText('HelperSvc');
    await user.click(screen.getByRole('button', { name: /show inferred/i }));
    await waitFor(() => expect(container.querySelector('line[stroke-dasharray]')).toBeTruthy());
    expect(screen.getAllByText('HelperSvc').length).toBe(1);
  });

  it('clears the graph when the org is switched', async () => {
    api.orgs.mockResolvedValue({ orgs: [{ alias: 'dev' }, { alias: 'prod' }] });
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'AccountSvc', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValue({ nodes: [], edges: [], references: { hasMore: false, shown: 0 }, referencedBy: { hasMore: false, shown: 0 } });
    const user = userEvent.setup();
    render(<Dependency />);
    await user.type(await screen.findByPlaceholderText(/component name/i), 'AccountSvc');
    await user.click(screen.getByRole('button', { name: /add seed/i }));
    expect(await screen.findByText('AccountSvc')).toBeInTheDocument();
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'prod');
    await waitFor(() => expect(screen.queryByText('AccountSvc')).toBeNull());
  });

  it('offers only seed types whose name the server can resolve', async () => {
    render(<Dependency />);
    await screen.findByPlaceholderText(/component name/i);
    const seeds = screen.getAllByRole('option').map((option) => option.value);
    expect(seeds).toContain('ApexClass');
    expect(seeds).not.toContain('CustomObject');
  });

  it('a node the user dragged stays where it is when the graph grows', async () => {
    api.resolveDependency.mockResolvedValue({ found: true, id: 'aaa', name: 'AccountSvc', type: 'ApexClass' });
    api.dependencyNeighbors.mockResolvedValueOnce(seedNeighbors).mockResolvedValue({
      ...seedNeighbors, nodes: [{ id: 'ccc', name: 'Third', type: 'ApexClass' }], edges: [{ source: 'bbb', target: 'ccc' }],
    });
    const user = userEvent.setup();
    const { container } = render(<Dependency />);
    await addSeed(user, 'AccountSvc');
    await screen.findByText('Helper');
    const node = (name) => [...container.querySelectorAll('g.node-g')].find((g) => g.textContent.includes(name));
    const at = (name) => node(name).getAttribute('transform')?.match(/-?[\d.]+/g).map(Number);
    await waitFor(() => expect(at('AccountSvc')).toBeTruthy());
    const mouse = (type, target, clientX) =>
      fireEvent(target, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { view: window, clientX, clientY: 0 }));
    mouse('mousedown', node('AccountSvc'), 0);
    mouse('mousemove', window, 5000);
    mouse('mouseup', window, 5000);
    await waitFor(() => expect(at('AccountSvc')[0]).toBeGreaterThan(4000));

    fireEvent.click(node('Helper'));
    await screen.findByText('Third');
    await waitFor(() => expect(at('Third')).toBeTruthy());
    expect(at('AccountSvc')[0]).toBeGreaterThan(4000);
  });
});
