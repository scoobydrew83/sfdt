import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { AddComponentForm, BuilderSection } from './Manifests.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({
  api: {
    manifestTypes: vi.fn(),
    discoverComponents: vi.fn(),
    getPackages: vi.fn(),
    suggestVersion: vi.fn(),
    buildManifestFromGit: vi.fn(),
  },
}));

const optionValues = () => screen.getAllByRole('option').map((o) => o.value);

beforeEach(() => {
  vi.clearAllMocks();
  api.manifestTypes.mockResolvedValue({
    types: ['ApexClass', 'CompactLayout', 'ListView'],
    registryTypes: ['ApexClass', 'CompactLayout', 'ListView', 'UIBundle'],
    registryVersion: '13.18.0',
  });
  api.discoverComponents.mockResolvedValue({ members: ['Alpha'] });
});

describe('Manifests add-component type picker', () => {
  it('U014: offers the types the server resolved from the registry for the local source', async () => {
    render(<AddComponentForm existingComponents={[]} onAddBatch={vi.fn()} />);
    await waitFor(() => expect(optionValues()).toEqual(['ApexClass', 'CompactLayout', 'ListView']));
    await waitFor(() => expect(api.discoverComponents).toHaveBeenCalledWith('ApexClass', []));
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
  });

  it('U014: falls back to every registry type when the local source has none yet', async () => {
    api.manifestTypes.mockResolvedValue({ types: [], registryTypes: ['Flow', 'UIBundle'], registryVersion: '13.18.0' });
    render(<AddComponentForm existingComponents={[]} onAddBatch={vi.fn()} />);
    await waitFor(() => expect(optionValues()).toEqual(['Flow', 'UIBundle']));
    await waitFor(() => expect(api.discoverComponents).toHaveBeenCalledWith('Flow', []));
  });

  it('U014: the type search narrows the server list and selects the first match', async () => {
    render(<AddComponentForm existingComponents={[]} onAddBatch={vi.fn()} />);
    await waitFor(() => expect(optionValues()).toHaveLength(3));
    fireEvent.change(screen.getByPlaceholderText('Search type…'), { target: { value: 'list' } });
    await waitFor(() => expect(optionValues()).toEqual(['ListView']));
    await waitFor(() => expect(api.discoverComponents).toHaveBeenCalledWith('ListView', []));
  });

  it('U014: shows the error when the type list cannot be loaded', async () => {
    api.manifestTypes.mockRejectedValue(new Error('registry unavailable'));
    render(<AddComponentForm existingComponents={[]} onAddBatch={vi.fn()} />);
    expect(await screen.findByText(/registry unavailable/)).toBeInTheDocument();
    expect(api.discoverComponents).not.toHaveBeenCalled();
  });
});

describe('Manifests build from git', () => {
  const REASON = 'still in the source at force-app/parked/lwc/chip/chip.js-meta.xml, which is not deployed (.forceignore or __tests__)';
  const built = (notDeleted) => ({ xml: '<Package/>', addCount: 1, delCount: 0, notDeleted, filename: 'rl-1.0.0-package.xml', ok: true });

  beforeEach(() => {
    api.getPackages.mockResolvedValue({ packages: [] });
    api.suggestVersion.mockResolvedValue({ version: '1.0.0' });
  });

  it('U011: names each removed component that was not deleted, with its reason', async () => {
    api.buildManifestFromGit.mockResolvedValue(
      built([{ type: 'LightningComponentBundle', member: 'chip', code: 'in-source-not-deployed', reason: REASON, path: 'x' }]),
    );
    render(<BuilderSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate & Save' }));

    expect(await screen.findByText('1 removed component(s) not listed as deleted, because the source may still hold them:')).toBeInTheDocument();
    expect(screen.getByText(`LightningComponentBundle:chip: ${REASON}`)).toBeInTheDocument();
  });

  it('I153: shows a warning of the build, such as a package directory that is not compared', async () => {
    const WARNING = 'The package directory "../shared" is outside the project folder: changes there are not compared, and components it holds are not deleted.';
    api.buildManifestFromGit.mockResolvedValue({ ...built([]), warnings: [WARNING] });
    render(<BuilderSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate & Save' }));

    expect(await screen.findByText(WARNING)).toBeInTheDocument();
  });

  it('U011: says nothing of it when no deletion was held back', async () => {
    api.buildManifestFromGit.mockResolvedValue(built([]));
    render(<BuilderSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate & Save' }));

    expect(await screen.findByText('1 additive · 0 destructive')).toBeInTheDocument();
    expect(screen.queryByText(/not listed as deleted/)).not.toBeInTheDocument();
  });
});
