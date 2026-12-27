import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import ComparePage from './Compare.jsx';

vi.mock('../api.js', () => ({
  api: {
    orgs: vi.fn(async () => ({ orgs: [{ alias: 'dev' }] })),
    compareResult: vi.fn(async () => ({ items: [{ type: 'ApexClass', member: 'A', status: 'both' }], target: 'dev' })),
    runCompare: vi.fn(async () => ({ items: [{ type: 'ApexClass', member: 'A', status: 'both' }] })),
  },
  csrfQuery: vi.fn(async () => 'csrf=t1'),
}));

it('the content stream carries the CSRF token in its URL', async () => {
  const urls = [];
  vi.stubGlobal('EventSource', class { constructor(url) { urls.push(url); } close() {} });
  render(<ComparePage />);
  await screen.findByText('A');
  fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
  await waitFor(() => expect(urls).toEqual(['/api/compare/stream?csrf=t1']));
  vi.unstubAllGlobals();
});
