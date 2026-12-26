import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import RetrofitPage from './Retrofit.jsx';
import { stream } from '../api.js';

vi.mock('../api.js', () => ({
  api: { orgs: vi.fn(async () => ({ orgs: [{ alias: 'dev' }, { alias: 'prod' }] })) },
  stream: { commandRun: vi.fn(() => ({ close() {} })) },
}));

it('a real deploy starts only after the user confirms it', async () => {
  render(<RetrofitPage />);
  await screen.findAllByRole('option', { name: 'prod' });
  const [source, target] = screen.getAllByRole('combobox');
  fireEvent.change(source, { target: { value: 'dev' } });
  fireEvent.change(target, { target: { value: 'prod' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /Deploy to target/ }));
  expect(screen.getByText(/REAL deploy/)).toBeInTheDocument();
  expect(stream.commandRun).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Deploy' }));
  expect(stream.commandRun).toHaveBeenCalledWith('retrofit', expect.objectContaining({ target: 'prod', execute: true }));
});
