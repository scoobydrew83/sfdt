import { describe, it, expect } from 'vitest';
import { SalesforceBayeuxClient } from '../src/streaming.js';

describe('SalesforceBayeuxClient', () => {
  it('calls fetch with the global object as its receiver, as Chrome requires', async () => {
    const receivers: unknown[] = [];
    const impl = function (this: unknown): Promise<Response> {
      receivers.push(this);
      return Promise.resolve({ ok: true, json: async () => [{ successful: false }] } as Response);
    };
    const client = new SalesforceBayeuxClient(
      'https://example.my.salesforce.com', 'session', '62.0', impl as unknown as typeof fetch,
    );
    await client.start('/event/Test__e', -1).catch(() => {});
    await client.stop();
    expect(receivers.length).toBeGreaterThan(0);
    expect(receivers.every((r) => r === globalThis)).toBe(true);
  });
});
