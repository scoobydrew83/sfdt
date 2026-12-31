import { button, field, setLabel } from '../../lib/ui-controls.js';
import { SIGN_IN_SETTING } from '../../lib/sf-error-guidance.js';

export interface SignInApp {
  host: string;
  clientId: string;
  signedIn: { username: string; userId: string } | null;
}

interface WorkerReply {
  ok?: boolean;
  error?: string;
  host?: string;
  redirectUrl?: string;
  apps?: SignInApp[];
  username?: string;
  userId?: string;
  wasSignedIn?: boolean;
  revoked?: boolean;
}

export interface SignInSectionDeps {
  send: (message: Record<string, unknown>) => Promise<unknown>;
  copy: (text: string) => Promise<void>;
  doc?: Document;
}

type Tone = 'ok' | 'warn' | 'bad';

function userLabel(signedIn: NonNullable<SignInApp['signedIn']>): string {
  return signedIn.username || `user ${signedIn.userId}`;
}

export function buildSignInSection(deps: SignInSectionDeps): HTMLElement {
  const doc = deps.doc ?? document;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  const section = make('section', 'sfdt-card sfdt-card-section');
  section.appendChild(make('h2', '', SIGN_IN_SETTING));
  section.appendChild(
    make(
      'p',
      'section-help',
      'Some orgs let only approved apps use the API (API Access Control). Such an org refuses the browser session that this extension normally uses. Here the extension can sign in through an External Client App that you create in your own org. Nothing is used until you add an app, and the browser session stays first: the sign-in is used only when Salesforce refuses the session. The setup steps are in the README of the extension.',
    ),
  );

  const callbackRow = make('div', 'sfdt-row sfdt-wrap');
  const callback = field({ ariaLabel: 'Callback URL', mono: true, doc });
  callback.readOnly = true;
  const copyButton = button({
    label: 'Copy',
    iconName: 'clipboard',
    small: true,
    title: 'Copy the callback URL',
    doc,
    onClick: () => {
      void deps.copy(callback.value).then(
        () => say('ok', 'Callback URL copied. Paste it into the External Client App.'),
        (err: unknown) => say('bad', `Could not copy: ${err instanceof Error ? err.message : String(err)}`),
      );
    },
  });
  callbackRow.append(make('span', 'sfdt-muted', 'Callback URL for the app:'), callback, copyButton);
  section.appendChild(callbackRow);

  const list = make('div', 'sfdt-stack');
  section.appendChild(list);

  const form = make('div', 'sfdt-row sfdt-wrap');
  const hostInput = field({ ariaLabel: 'My Domain host', placeholder: 'mycompany.my.salesforce.com', doc });
  const keyInput = field({ ariaLabel: 'Consumer key', placeholder: 'Consumer key of the app', mono: true, doc });
  const addButton = button({
    label: 'Add app',
    iconName: 'plus',
    doc,
    onClick: () =>
      void act(addButton, 'Adding…', { action: 'signInSaveApp', host: hostInput.value, clientId: keyInput.value }, (reply) => {
        hostInput.value = '';
        keyInput.value = '';
        const org = reply.host ?? 'the org';
        sayEnded(
          reply,
          `App added for ${org}. Click Sign in to use it.`,
          `The new consumer key for ${org} was saved and the token of the old app was removed here`,
        );
      }),
  });
  form.append(hostInput, keyInput, addButton);
  section.appendChild(form);

  const status = make('div', 'sfdt-callout');
  status.setAttribute('role', 'status');
  status.hidden = true;
  section.appendChild(status);

  function say(tone: Tone, text: string): void {
    status.className = `sfdt-callout sfdt-${tone}`;
    status.textContent = text;
    status.hidden = false;
  }

  function sayEnded(reply: WorkerReply, done: string, removedHere: string): void {
    if (reply.wasSignedIn && !reply.revoked) {
      say(
        'warn',
        `${removedHere}, but the revoke call to Salesforce failed. Salesforce may accept the token until its session ends.`,
      );
    } else {
      say('ok', done);
    }
  }

  let busy = false;

  async function act(
    trigger: HTMLButtonElement,
    working: string,
    message: Record<string, unknown>,
    done: (reply: WorkerReply) => void,
  ): Promise<void> {
    if (busy) return;
    busy = true;
    const label = trigger.textContent ?? '';
    trigger.disabled = true;
    setLabel(trigger, working);
    try {
      const reply = ((await deps.send(message)) ?? {}) as WorkerReply;
      if (reply.ok) done(reply);
      else say('bad', reply.error || 'The extension did not answer. Reload this page and try again.');
    } catch (err) {
      say('bad', err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
      trigger.disabled = false;
      setLabel(trigger, label);
    }
    await refresh();
  }

  function renderApps(apps: SignInApp[]): void {
    list.replaceChildren();
    if (apps.length === 0) {
      list.appendChild(make('p', 'sfdt-muted', 'No app added yet. The sign-in is off.'));
      return;
    }
    for (const app of apps) {
      const row = make('div', 'sfdt-row sfdt-wrap sfdt-split');
      const text = make('div', 'sfdt-stack');
      text.appendChild(make('strong', '', app.host));
      text.appendChild(make('span', 'sfdt-muted sfdt-mono', `Consumer key: ${app.clientId}`));
      text.appendChild(
        make('span', 'sfdt-muted', app.signedIn ? `Signed in as ${userLabel(app.signedIn)}` : 'Not signed in'),
      );
      const actions = make('div', 'sfdt-row');
      if (app.signedIn) {
        const signOut = button({
          label: 'Sign out',
          small: true,
          doc,
          onClick: () =>
            void act(signOut, 'Signing out…', { action: 'signInEnd', host: app.host }, (reply) =>
              sayEnded(reply, `Signed out of ${app.host}.`, `The token for ${app.host} was removed here`),
            ),
        });
        actions.appendChild(signOut);
      } else {
        const signIn = button({
          label: 'Sign in',
          variant: 'primary',
          small: true,
          doc,
          onClick: () =>
            void act(signIn, 'Signing in…', { action: 'signInStart', host: app.host }, (reply) => {
              const who = reply.username || (reply.userId ? `user ${reply.userId}` : '');
              say('ok', who ? `Signed in to ${app.host} as ${who}.` : `Signed in to ${app.host}.`);
            }),
        });
        actions.appendChild(signIn);
      }
      const remove = button({
        label: 'Remove',
        variant: 'ghost',
        small: true,
        title: `Remove the app for ${app.host}`,
        doc,
        onClick: () =>
          void act(remove, 'Removing…', { action: 'signInRemoveApp', host: app.host }, (reply) =>
            sayEnded(
              reply,
              `Removed the app for ${app.host}.`,
              `The app and the token for ${app.host} were removed here`,
            ),
          ),
      });
      actions.appendChild(remove);
      row.append(text, actions);
      list.appendChild(row);
    }
  }

  async function refresh(): Promise<void> {
    try {
      const reply = ((await deps.send({ action: 'signInStatus' })) ?? {}) as WorkerReply;
      if (!reply.ok) {
        say('bad', reply.error || 'The extension did not answer. Reload this page and try again.');
        return;
      }
      callback.value = typeof reply.redirectUrl === 'string' ? reply.redirectUrl : '';
      renderApps(Array.isArray(reply.apps) ? reply.apps : []);
    } catch (err) {
      say('bad', err instanceof Error ? err.message : String(err));
    }
  }

  renderApps([]);
  void refresh();
  return section;
}
