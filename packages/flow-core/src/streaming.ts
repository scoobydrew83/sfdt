interface BayeuxExt {
  replay?: Record<string, number>;
  [key: string]: unknown;
}

export interface BayeuxMessage {
  channel: string;
  clientId?: string;
  version?: string;
  minimumVersion?: string;
  supportedConnectionTypes?: string[];
  connectionType?: string;
  subscription?: string;
  ext?: BayeuxExt;
  id?: string;
  data?: unknown;
  successful?: boolean;
  error?: string;
}

export class SalesforceBayeuxClient {
  private clientId = '';
  private isConnected = false;
  private abortController: AbortController | null = null;
  private messageListener: ((message: unknown) => void) | null = null;
  private statusListener: ((status: string, isError: boolean) => void) | null = null;
  private connectAttempts = 0;

  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly baseUrl: string,
    private readonly sessionId: string,
    private readonly apiVersion: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    // GUARD(test: packages/flow-core/test/streaming.test.ts::calls fetch with the global object as its receiver, as Chrome requires): Chrome refuses fetch when it is called as a method of this client
    this.fetchImpl = fetchImpl.bind(globalThis);
  }

  onMessage(callback: (message: unknown) => void): void {
    this.messageListener = callback;
  }

  onStatus(callback: (status: string, isError: boolean) => void): void {
    this.statusListener = callback;
  }

  private logStatus(status: string, isError = false): void {
    if (this.statusListener) {
      this.statusListener(status, isError);
    }
  }

  async start(channelPath: string, replayId: number): Promise<void> {
    if (this.isConnected) return;
    this.isConnected = true;
    this.connectAttempts = 0;
    this.abortController = new AbortController();

    try {
      this.logStatus('Initiating handshake...');
      const endpoint = `${this.baseUrl}/cometd/${this.apiVersion.replace(/^v/, '')}`;

      const handshakePayload: BayeuxMessage[] = [
        {
          version: '1.0',
          minimumVersion: '0.9',
          channel: '/meta/handshake',
          supportedConnectionTypes: ['long-polling'],
        },
      ];

      const handshakeRes = await this.post<BayeuxMessage[]>(endpoint, handshakePayload);
      const handshakeData = handshakeRes[0];
      if (!handshakeData || !handshakeData.successful || !handshakeData.clientId) {
        throw new Error(handshakeData?.error || 'Handshake failed');
      }

      this.clientId = handshakeData.clientId;
      this.logStatus('Handshake successful. Subscribing...');

      const subscribePayload: BayeuxMessage[] = [
        {
          channel: '/meta/subscribe',
          clientId: this.clientId,
          subscription: channelPath,
          ext: {
            replay: {
              [channelPath]: replayId,
            },
          },
        },
      ];

      const subscribeRes = await this.post<BayeuxMessage[]>(endpoint, subscribePayload);
      const subscribeData = subscribeRes[0];
      if (!subscribeData || !subscribeData.successful) {
        throw new Error(subscribeData?.error || 'Subscription failed');
      }

      this.logStatus(`Listening on ${channelPath}...`);

      void this.connectLoop(endpoint, channelPath);

    } catch (err) {
      this.isConnected = false;
      const message = err instanceof Error ? err.message : String(err);
      this.logStatus(`Connection failed: ${message}`, true);
    }
  }

  private async connectLoop(endpoint: string, channelPath: string): Promise<void> {
    while (this.isConnected) {
      try {
        const connectPayload: BayeuxMessage[] = [
          {
            channel: '/meta/connect',
            clientId: this.clientId,
            connectionType: 'long-polling',
          },
        ];

        const messages = await this.post<BayeuxMessage[]>(endpoint, connectPayload);
        this.connectAttempts = 0;

        for (const msg of messages) {
          if (msg.channel === channelPath && msg.data) {
            if (this.messageListener) {
              this.messageListener(msg.data);
            }
          }
          if (msg.channel === '/meta/connect' && msg.successful === false) {
            this.logStatus(`Connection lost: ${msg.error || 'Unknown error'}`, true);
            void this.stop();
            return;
          }
        }
      } catch (err) {
        if ((err instanceof Error && err.name === 'AbortError') || !this.isConnected) {
          break;
        }
        this.connectAttempts++;
        const message = err instanceof Error ? err.message : String(err);
        this.logStatus(`Connection error (attempt ${this.connectAttempts}): ${message}`, true);

        const delay = Math.min(30000, 1000 * Math.pow(2, this.connectAttempts));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.isConnected) return;
    this.isConnected = false;
    this.abortController?.abort();

    try {
      const endpoint = `${this.baseUrl}/cometd/${this.apiVersion.replace(/^v/, '')}`;
      const disconnectPayload: BayeuxMessage[] = [
        {
          channel: '/meta/disconnect',
          clientId: this.clientId,
        },
      ];
      await this.post<BayeuxMessage[]>(endpoint, disconnectPayload).catch(() => {});
    } finally {
      this.logStatus('Disconnected');
    }
  }

  private async post<T>(url: string, body: BayeuxMessage[]): Promise<T> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.sessionId}`,
      },
      body: JSON.stringify(body),
      signal: this.abortController?.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP Error ${response.status}: ${response.statusText}`);
    }

    return (await response.json()) as T;
  }
}

/** The kinds of subscribable channel Salesforce exposes. */
export type EventChannelKind =
  | 'platformEvent'
  | 'standardPlatformEvent'
  | 'customChannel'
  | 'changeEvent';

export interface EventChannelQuery {
  soql: string;
  /** `customChannel` and `changeEvent` live on Tooling objects; the others do not. */
  tooling: boolean;
}

/**
 * SOQL for one channel kind.
 *
 * - **platformEvent** — custom events (`__e`). Identified by `KeyPrefix LIKE 'e%'`
 *   rather than a name suffix, because the key prefix is what Salesforce
 *   actually assigns to an event entity.
 * - **standardPlatformEvent** — platform-supplied events, which end in `Event`
 *   but must exclude `ChangeEvent` or every CDC entity would appear twice.
 * - **customChannel** — `PlatformEventChannel`, for channels you defined.
 * - **changeEvent** — the entities enrolled in CDC, via
 *   `PlatformEventChannelMember`. Enrolment is what makes a CDC channel exist;
 *   listing every object instead would offer channels that produce nothing.
 */
export function eventChannelQuery(kind: EventChannelKind): EventChannelQuery {
  switch (kind) {
    case 'standardPlatformEvent':
      return {
        soql:
          "SELECT Label, QualifiedApiName FROM EntityDefinition WHERE IsCustomizable = FALSE" +
          " AND IsEverCreatable = TRUE AND QualifiedApiName LIKE '%Event'" +
          " AND (NOT QualifiedApiName LIKE '%ChangeEvent') ORDER BY Label ASC LIMIT 200",
        tooling: false,
      };
    case 'platformEvent':
      return {
        soql:
          "SELECT QualifiedApiName, Label FROM EntityDefinition WHERE isCustomizable = TRUE" +
          " AND KeyPrefix LIKE 'e%' ORDER BY Label ASC",
        tooling: false,
      };
    case 'customChannel':
      return {
        soql: 'SELECT FullName, MasterLabel FROM PlatformEventChannel ORDER BY DeveloperName',
        tooling: true,
      };
    case 'changeEvent':
      return {
        soql:
          "SELECT MasterLabel, SelectedEntity FROM PlatformEventChannelMember" +
          " WHERE EventChannel = 'ChangeEvents' ORDER BY MasterLabel",
        tooling: true,
      };
  }
}

/**
 * The Bayeux subscription path for a channel name.
 *
 * CDC channels live under `/data/`, everything else under `/event/`. Getting
 * this wrong does not error — the handshake succeeds and the subscription
 * silently receives nothing, which is the worst possible failure for a tail.
 *
 * A name that already looks like a path is passed through, so a caller can name
 * a channel this function does not model (`/data/ChangeEvents`, a custom
 * channel's own path) without being second-guessed.
 */
export function eventChannelPath(name: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith('/')) return trimmed;
  const isChangeEvent = /ChangeEvent$/.test(trimmed) || trimmed === 'ChangeEvents';
  return `${isChangeEvent ? '/data/' : '/event/'}${trimmed}`;
}

/**
 * Replay values the streaming API defines.
 *
 * `-1` new events only; `-2` every event still in the retention window (24h on
 * most orgs, 72h for high-volume). `-2` is what makes a tail useful for
 * debugging something that already happened.
 */
export const REPLAY_NEW_ONLY = -1;
export const REPLAY_ALL_RETAINED = -2;
