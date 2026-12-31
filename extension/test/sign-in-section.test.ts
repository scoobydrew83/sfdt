import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSignInSection, type SignInApp } from '../entrypoints/options/sign-in-section.js';
import { SIGN_IN_SETTING } from '../lib/sf-error-guidance.js';
import { createOauth, type OauthDeps } from '../lib/sf-oauth.js';

const HOST = 'acme.my.salesforce.com';
const CLIENT_ID = '3MVG9TESTCONSUMERKEY.abc_DEF-123';
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth2';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function start(apps: SignInApp[] = [], answers: Record<string, unknown> = {}) {
  const state = { apps };
  const send = vi.fn(async (message: { action: string }) => {
    if (message.action === 'signInStatus') return { ok: true, redirectUrl: REDIRECT, apps: state.apps };
    return answers[message.action] ?? { ok: true, host: HOST };
  });
  const copy = vi.fn(async () => {});
  const section = buildSignInSection({ send: send as never, copy });
  document.body.appendChild(section);
  return { section, send, copy, state };
}

const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')];
const button = (root: HTMLElement, label: string) => buttons(root).find((b) => b.textContent?.trim() === label)!;
const status = (root: HTMLElement) => root.querySelector('[role="status"]')!.textContent ?? '';

afterEach(() => {
  document.body.replaceChildren();
});

describe('the sign-in section of the options page', () => {
  it('U136: is named like the setting that the error points to, and is empty until an app is added', async () => {
    const { section, send } = start();
    await settle();
    expect(section.querySelector('h2')!.textContent).toBe(SIGN_IN_SETTING);
    expect(section.textContent).toContain('No app added yet');
    expect(send.mock.calls.map(([m]) => m.action)).toEqual(['signInStatus']);
    expect(button(section, 'Sign in')).toBeUndefined();
  });

  it('U136: shows the callback URL and copies it', async () => {
    const { section, copy } = start();
    await settle();
    const callback = section.querySelector<HTMLInputElement>('input[aria-label="Callback URL"]')!;
    expect(callback.value).toBe(REDIRECT);
    expect(callback.readOnly).toBe(true);
    button(section, 'Copy').click();
    await settle();
    expect(copy).toHaveBeenCalledWith(REDIRECT);
  });

  it('U136: asks for the host and the consumer key, and never for a secret', async () => {
    const { section } = start();
    await settle();
    const labels = [...section.querySelectorAll('input')].map((i) => i.getAttribute('aria-label'));
    expect(labels).toEqual(['Callback URL', 'My Domain host', 'Consumer key']);
    expect(section.querySelector('input[type="password"]')).toBeNull();
    expect(section.textContent).not.toMatch(/consumer secret:|enter .* secret/i);
  });

  it('U136: adds an app through the worker and shows it', async () => {
    const { section, send, state } = start();
    await settle();
    section.querySelector<HTMLInputElement>('input[aria-label="My Domain host"]')!.value = ` ${HOST} `;
    section.querySelector<HTMLInputElement>('input[aria-label="Consumer key"]')!.value = CLIENT_ID;
    state.apps = [{ host: HOST, clientId: CLIENT_ID, signedIn: null }];
    button(section, 'Add app').click();
    await settle();
    await settle();
    expect(send).toHaveBeenCalledWith({ action: 'signInSaveApp', host: ` ${HOST} `, clientId: CLIENT_ID });
    expect(section.textContent).toContain(HOST);
    expect(section.textContent).toContain('Not signed in');
    expect(section.querySelector<HTMLInputElement>('input[aria-label="Consumer key"]')!.value).toBe('');
  });

  it('U136: shows what the worker refused, and keeps what was typed', async () => {
    const { section } = start([], { signInSaveApp: { ok: false, error: 'Enter the My Domain host of the org.' } });
    await settle();
    const host = section.querySelector<HTMLInputElement>('input[aria-label="My Domain host"]')!;
    host.value = 'example.com';
    button(section, 'Add app').click();
    await settle();
    expect(status(section)).toBe('Enter the My Domain host of the org.');
    expect(host.value).toBe('example.com');
  });

  it('U136: signs in and says who is signed in', async () => {
    const { section, send, state } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: null }], {
      signInStart: { ok: true, host: HOST, username: 'admin@example.com', userId: '005000000000001AAA' },
    });
    await settle();
    expect(button(section, 'Sign out')).toBeUndefined();
    state.apps = [
      { host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: '005000000000001AAA' } },
    ];
    button(section, 'Sign in').click();
    await settle();
    await settle();
    expect(send).toHaveBeenCalledWith({ action: 'signInStart', host: HOST });
    expect(section.textContent).toContain('Signed in as admin@example.com');
    expect(button(section, 'Sign out')).toBeDefined();
  });

  it('U136: names the user id when the user name is not known', async () => {
    const { section } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: { username: '', userId: '005000000000001AAA' } }]);
    await settle();
    expect(section.textContent).toContain('Signed in as user 005000000000001AAA');
  });

  it('U136: one click starts one sign-in', async () => {
    let release = (): void => {};
    const { section, send } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: null }]);
    await settle();
    send.mockImplementation(async (message: { action: string }) => {
      if (message.action === 'signInStart') await new Promise<void>((resolve) => (release = resolve));
      return { ok: true, redirectUrl: REDIRECT, apps: [{ host: HOST, clientId: CLIENT_ID, signedIn: null }] };
    });
    const signIn = button(section, 'Sign in');
    signIn.click();
    signIn.click();
    await settle();
    expect(send.mock.calls.filter(([m]) => m.action === 'signInStart')).toHaveLength(1);
    release();
  });

  it('U136: signs out and says so', async () => {
    const { section, send } = start(
      [{ host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: '005' } }],
      { signInEnd: { ok: true, host: HOST, wasSignedIn: true, revoked: true } },
    );
    await settle();
    button(section, 'Sign out').click();
    await settle();
    await settle();
    expect(send).toHaveBeenCalledWith({ action: 'signInEnd', host: HOST });
    expect(status(section)).toMatch(/Signed out of acme\.my\.salesforce\.com/);
    expect(status(section)).not.toMatch(/failed/);
  });

  it('U136: says so when Salesforce did not confirm the revoke', async () => {
    const { section } = start(
      [{ host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: '005' } }],
      { signInEnd: { ok: true, host: HOST, wasSignedIn: true, revoked: false } },
    );
    await settle();
    button(section, 'Sign out').click();
    await settle();
    await settle();
    expect(status(section)).toMatch(/removed here/);
    expect(status(section)).toMatch(/revoke .* failed/);
    expect(section.querySelector('[role="status"]')!.className).toContain('sfdt-warn');
  });

  it('U136: says so when Salesforce did not confirm the revoke after another consumer key was saved', async () => {
    const { section } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: '005' } }], {
      signInSaveApp: { ok: true, host: HOST, wasSignedIn: true, revoked: false },
    });
    await settle();
    section.querySelector<HTMLInputElement>('input[aria-label="My Domain host"]')!.value = HOST;
    section.querySelector<HTMLInputElement>('input[aria-label="Consumer key"]')!.value = `${CLIENT_ID}.new`;
    button(section, 'Add app').click();
    await settle();
    await settle();
    expect(status(section)).toMatch(/consumer key .* was saved/);
    expect(status(section)).toMatch(/removed here/);
    expect(status(section)).toMatch(/revoke .* failed/);
    expect(section.querySelector('[role="status"]')!.className).toContain('sfdt-warn');
  });

  it('U136: says so when Salesforce did not confirm the revoke after an app was removed', async () => {
    const { section } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: '005' } }], {
      signInRemoveApp: { ok: true, host: HOST, wasSignedIn: true, revoked: false },
    });
    await settle();
    button(section, 'Remove').click();
    await settle();
    await settle();
    expect(status(section)).toMatch(/app and the token .* were removed here/);
    expect(status(section)).toMatch(/revoke .* failed/);
    expect(section.querySelector('[role="status"]')!.className).toContain('sfdt-warn');
  });

  it('U136: an app that is added where no sign-in ended says only that it was added', async () => {
    const { section } = start([], { signInSaveApp: { ok: true, host: HOST, wasSignedIn: false, revoked: false } });
    await settle();
    section.querySelector<HTMLInputElement>('input[aria-label="My Domain host"]')!.value = HOST;
    section.querySelector<HTMLInputElement>('input[aria-label="Consumer key"]')!.value = CLIENT_ID;
    button(section, 'Add app').click();
    await settle();
    await settle();
    expect(status(section)).toMatch(/App added for acme\.my\.salesforce\.com/);
    expect(section.querySelector('[role="status"]')!.className).toContain('sfdt-ok');
  });

  it('U136: removes an app through the worker', async () => {
    const { section, send, state } = start([{ host: HOST, clientId: CLIENT_ID, signedIn: null }], {
      signInRemoveApp: { ok: true, host: HOST, wasSignedIn: false, revoked: false },
    });
    await settle();
    state.apps = [];
    button(section, 'Remove').click();
    await settle();
    await settle();
    expect(send).toHaveBeenCalledWith({ action: 'signInRemoveApp', host: HOST });
    expect(section.textContent).toContain('No app added yet');
  });

  it('U136: says that the sign-in was cancelled when the app is removed in another page meanwhile', async () => {
    const area = () => {
      const data: Record<string, unknown> = {};
      return {
        data,
        get: async (key: string) => ({ [key]: data[key] }),
        set: async (items: Record<string, unknown>) => void Object.assign(data, items),
        remove: async (key: string) => void delete data[key],
      };
    };
    let closeWindow = (): void => {};
    let windowOpened = (): void => {};
    const windowClosed = new Promise<void>((resolve) => (closeWindow = resolve));
    const windowOpen = new Promise<void>((resolve) => (windowOpened = resolve));
    const session = area();
    const requested: string[] = [];
    const deps: OauthDeps = {
      local: area(),
      session,
      fetchImpl: (async (input: string) => {
        requested.push(new URL(input).pathname);
        const body = {
          access_token: '00D000000000001!TOKEN-ONE-SECRET',
          instance_url: `https://${HOST}`,
          id: 'https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA',
        };
        return { ok: true, status: 200, json: async () => body };
      }) as unknown as typeof fetch,
      launchWebAuthFlow: async (details) => {
        windowOpened();
        await windowClosed;
        return `${REDIRECT}?code=CODE-1&state=${new URL(details.url).searchParams.get('state')}`;
      },
      redirectUrl: () => REDIRECT,
      randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
      sha256: (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
    };
    const oauth = createOauth(deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const send = async (message: Record<string, unknown>): Promise<unknown> => {
      if (message.action === 'signInStart') return oauth.signIn(message.host);
      return { ok: true, redirectUrl: REDIRECT, apps: await oauth.status() };
    };
    const section = buildSignInSection({ send, copy: async () => {} });
    document.body.appendChild(section);
    await settle();

    button(section, 'Sign in').click();
    await windowOpen;
    await oauth.removeApp(HOST);
    closeWindow();
    await vi.waitFor(() => expect(status(section)).not.toBe(''));

    expect(status(section)).toBe(
      `The sign-in to ${HOST} was cancelled: its app was removed while it was running. Nothing was signed in.`,
    );
    expect(section.querySelector('[role="status"]')!.className).toContain('sfdt-bad');
    await vi.waitFor(() => expect(section.textContent).toContain('No app added yet'));
    expect(session.data).toEqual({});
    expect(requested).toEqual([]);
  });

  it('U136: says that the worker did not answer instead of showing nothing', async () => {
    const send = vi.fn(async () => {
      throw new Error('Extension context invalidated.');
    });
    const section = buildSignInSection({ send: send as never, copy: async () => {} });
    await settle();
    expect(status(section)).toMatch(/Extension context invalidated/);
  });

  it('U136: writes what the worker says as text, never as markup', async () => {
    const { section } = start([{ host: '<img src=x onerror=alert(1)>', clientId: '<b>key</b>', signedIn: null }]);
    await settle();
    expect(section.querySelector('img')).toBeNull();
    expect(section.querySelector('b')).toBeNull();
  });
});
