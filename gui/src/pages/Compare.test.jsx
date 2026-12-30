import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import ComparePage from './Compare.jsx';
import { api } from '../api.js';

vi.mock('../api.js', () => ({
  api: {
    orgs: vi.fn(async () => ({ orgs: [{ alias: 'dev' }] })),
    compareResult: vi.fn(),
    runCompare: vi.fn(async () => ({ items: [{ type: 'ApexClass', member: 'A', status: 'both' }] })),
  },
  csrfQuery: vi.fn(async () => 'csrf=t1'),
}));

let urls;

beforeEach(() => {
  urls = [];
  api.compareResult.mockResolvedValue({ items: [{ type: 'ApexClass', member: 'A', status: 'both' }], target: 'dev', contentCompared: false });
  vi.stubGlobal('EventSource', class { constructor(url) { urls.push(url); } close() {} });
});

afterEach(() => vi.unstubAllGlobals());

it('the content stream carries the CSRF token in its URL', async () => {
  render(<ComparePage />);
  await screen.findByText('A');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Compare content' }));
  fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
  await waitFor(() => expect(urls).toEqual(['/api/compare/stream?csrf=t1']));
});

it('U025: without the option no content is compared, and the page says so instead of showing a difference', async () => {
  render(<ComparePage />);
  await screen.findByText('A');
  fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
  await waitFor(() => expect(api.runCompare).toHaveBeenCalled());
  expect(await screen.findByText(/Names only: the content of 1 component/)).toBeTruthy();
  expect(urls).toEqual([]);
  expect([...document.querySelectorAll('.status-pill')].map((el) => el.textContent)).toEqual(['In both']);
  expect(screen.queryByText('Checking…')).toBeNull();
  expect(screen.queryByText('Modified', { selector: '.status-pill' })).toBeNull();
});

it('U025: a result whose content was compared shows equal members as a match and says which were not compared', async () => {
  api.compareResult.mockResolvedValue({
    target: 'dev',
    contentCompared: true,
    items: [
      { type: 'ApexClass', member: 'Equal', status: 'both' },
      { type: 'ApexClass', member: 'Changed', status: 'different' },
      { type: 'Profile', member: 'Admin', status: 'not-compared', reason: 'only part of it' },
    ],
  });
  render(<ComparePage />);
  await screen.findByText('Equal');
  const pills = [...document.querySelectorAll('.status-pill')].map((el) => el.textContent);
  expect(pills.sort()).toEqual(['Match', 'Modified', 'Not compared']);
  expect(screen.queryByText(/Names only/)).toBeNull();
  expect(screen.getByTitle('only part of it')).toBeTruthy();
});

it('U100: a metadata type that was not compared is named, in a saved result and in a new one, and there is no match rate', async () => {
  const notCompared = [{ type: 'ApexTrigger', reason: 'dev could not list it' }];
  api.compareResult.mockResolvedValue({ target: 'dev', contentCompared: true, items: [{ type: 'ApexClass', member: 'Equal', status: 'both' }], notCompared });
  render(<ComparePage />);
  expect(await screen.findByText('ApexTrigger: dev could not list it')).toBeTruthy();
  expect(screen.getByText(/Incomplete: 1 metadata type/)).toBeTruthy();
  expect(screen.queryByText('100.0%')).toBeNull();
  api.runCompare.mockResolvedValueOnce({ items: [], notCompared: [{ type: 'Flow', reason: 'dev could not list it' }] });
  fireEvent.click(screen.getByRole('button', { name: 'Run comparison' }));
  expect(await screen.findByText('Flow: dev could not list it')).toBeTruthy();
  expect(screen.queryByText(/ApexTrigger/)).toBeNull();
});
