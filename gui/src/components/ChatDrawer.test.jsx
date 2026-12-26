import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import ChatDrawer from './ChatDrawer.jsx';
import { streamChatMessage } from '../api.js';

vi.mock('../api.js', () => ({ streamChatMessage: vi.fn() }));

it('closing the drawer stops the answer that is still streaming', () => {
  Element.prototype.scrollIntoView ??= () => {};
  const abort = vi.fn();
  streamChatMessage.mockReturnValue(abort);
  const props = { onClose: vi.fn(), messages: [], onMessagesChange: vi.fn() };
  const { rerender } = render(<ChatDrawer {...props} isOpen />);
  fireEvent.change(screen.getByLabelText('Chat input'), { target: { value: 'why?' } });
  fireEvent.click(screen.getByLabelText('Send message'));
  expect(abort).not.toHaveBeenCalled();

  rerender(<ChatDrawer {...props} isOpen={false} />);
  expect(abort).toHaveBeenCalledTimes(1);
});
