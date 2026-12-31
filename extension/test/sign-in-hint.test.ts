import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SalesforceApiClient, sfApiErrorKind, type MessageBus } from '../lib/salesforce-api.js';
import { guidanceForSignIn, sfErrorParts, SIGN_IN_SETTING } from '../lib/sf-error-guidance.js';

const WIN = 'https://acme.lightning.force.com/lightning/page/home';
const API = 'https://acme.my.salesforce.com';
const REFUSED = JSON.stringify([
  { message: 'This session is not valid for use with the REST API', errorCode: 'INVALID_SESSION_ID' },
]);
const REFUSED_SOAP =
  '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>sf:INVALID_SESSION_ID</faultcode><faultstring>INVALID_SESSION_ID: Invalid Session ID found in SessionHeader</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>';

function client(reply: unknown): SalesforceApiClient {
  const bus: MessageBus = { sendMessage: vi.fn(async () => reply) as never };
  return new SalesforceApiClient({ win: { location: new URL(WIN) } as unknown as Window, messageBus: bus });
}

const refused = (signIn?: string, errorText = REFUSED, status = 401) => ({
  ok: false,
  errors: [{ baseUrl: API, status, errorText }],
  ...(signIn ? { signIn } : {}),
});

const caught = (work: Promise<unknown>): Promise<Error> =>
  work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: Error) => err,
  );

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the advice for a refused session', () => {
  it.each(['not-set-up', 'signed-out', 'ended'])('U136: the advice for %s names the setting to open', (hint) => {
    const advice = guidanceForSignIn(hint);
    expect(advice).toContain(`"${SIGN_IN_SETTING}"`);
    expect(advice).toMatch(/extension options/);
  });

  it('U136: the advice without a sign-in names the cause', () => {
    expect(guidanceForSignIn('not-set-up')).toMatch(/API Access Control/);
    expect(guidanceForSignIn('not-set-up')).toMatch(/approved apps/);
  });

  it.each([undefined, null, '', 'toString', 'constructor', 42, {}])('U136: there is no advice for %s', (hint) => {
    expect(guidanceForSignIn(hint)).toBe('');
  });
});

describe('what a feature shows when the session is refused', () => {
  it('U136: a read names the cause and the setting, after what the org said', async () => {
    const err = await caught(client(refused('not-set-up')).query('SELECT Id FROM Account'));
    const lines = err.message.split('\n');
    expect(lines[0]).toBe(
      'Salesforce GET request failed (HTTP 401): This session is not valid for use with the REST API',
    );
    expect(lines.at(-1)).toBe(guidanceForSignIn('not-set-up'));
    expect(sfErrorParts(err).orgText).toBe(lines[0]);
    expect(sfErrorParts(err).notes.at(-1)).toBe(guidanceForSignIn('not-set-up'));
  });

  it('U136: a write names it too', async () => {
    const err = await caught(
      client(refused('signed-out')).apiRequest('PATCH', '/services/data/v66.0/sobjects/Account/001', {}),
    );
    expect(err.message.split('\n').at(-1)).toBe(guidanceForSignIn('signed-out'));
  });

  it('U136: a SOAP call names it too', async () => {
    const err = await caught(
      client(refused('ended', REFUSED_SOAP, 500)).apiSoap('Metadata', 'describeMetadata', {}, { mutating: false }),
    );
    expect(err.message).toContain('Invalid Session ID found in SessionHeader');
    expect(err.message.split('\n').at(-1)).toBe(guidanceForSignIn('ended'));
  });

  it.each([
    ['a read', (c: SalesforceApiClient) => c.query('SELECT Id FROM Account')],
    ['a write', (c: SalesforceApiClient) => c.apiRequest('POST', '/services/data/v66.0/sobjects/Account', {})],
    ['a SOAP call', (c: SalesforceApiClient) => c.apiSoap('Metadata', 'describeMetadata', {}, { mutating: false })],
  ])('U136: without a session cookie, %s of a signed-out org says where to sign in', async (_what, work) => {
    const err = await caught(work(client({ ok: false, errors: [], signIn: 'signed-out' })));
    expect(err.message.split('\n')[0]).toBe('No Salesforce session available');
    expect(err.message.split('\n').at(-1)).toBe(guidanceForSignIn('signed-out'));
    expect(sfApiErrorKind(err)).toBe('no-session');
  });

  it('U136: an answer without a hint reads as before', async () => {
    const err = await caught(client(refused()).query('SELECT Id FROM Account'));
    expect(err.message).not.toContain(SIGN_IN_SETTING);
    const none = await caught(client({ ok: false, errors: [] }).query('SELECT Id FROM Account'));
    expect(none.message).toBe('No Salesforce session available');
  });

  it('U136: a hint that the worker does not know adds nothing', async () => {
    const err = await caught(client(refused('<b>open example.com</b>')).query('SELECT Id FROM Account'));
    expect(err.message).not.toContain('example.com');
  });
});
