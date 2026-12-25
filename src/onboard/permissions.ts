import { registerApp, type LarkChannel, type RegisterAppOptions, type RegisterAppResult } from '@larksuite/channel';
import { log } from '../core/logger.js';

/** Messages in groups that do not mention the bot. */
export const GROUP_MESSAGES = 'im:message.group_msg';

/** What scanning the QR code asks for on top of the PersonalAgent defaults. */
export const APP_ADDONS = {
  // Card callbacks are a separate application capability in Feishu/Lark.
  // A WebSocket can be healthy and receive messages while silently never
  // receiving card.action.trigger unless this callback is enabled.
  callbacks: { items: ['card.action.trigger'] },
  scopes: {
    tenant: [
      GROUP_MESSAGES,
      // Who is in a project group, so that nobody else sees its tasks.
      'im:chat.members:read',
      // Move a group that waits for someone to the top of the chat list.
      'im:datasync.feed_card.time_sensitive:write',
    ],
  },
};

export interface PermissionUpgrade {
  url: string;
  /** False when the page expired unused. */
  granted: Promise<boolean>;
}

/**
 * Apps created by older versions lack permissions that newer ones ask for.
 * Feishu lets the owner add them on a page that this class provides a link to;
 * they work at once, without publishing or reconnecting.
 */
export class AppPermissions {
  private pending: Promise<PermissionUpgrade> | undefined;
  private readonly stopped = new AbortController();

  constructor(
    private readonly appId: string,
    private readonly channel: Pick<LarkChannel, 'rawClient'>,
    private readonly register: (options: RegisterAppOptions) => Promise<RegisterAppResult> = registerApp,
  ) {}

  /** What a new app gets and this one lacks. */
  async missing(): Promise<string[]> {
    const response = await this.channel.rawClient.request<{
      data?: { scopes?: Array<{ scope_name?: string; grant_status?: number }> };
    }>({ method: 'GET', url: '/open-apis/application/v6/scopes' });
    const granted = new Set(response.data?.scopes?.filter((scope) => scope.grant_status === 1).map((scope) => scope.scope_name));
    return APP_ADDONS.scopes.tenant.filter((scope) => !granted.has(scope));
  }

  /** A page where the owner confirms the missing permissions, valid for some minutes. */
  upgrade(): Promise<PermissionUpgrade> {
    this.pending ??= new Promise<PermissionUpgrade>((resolve, reject) => {
      const granted = this.register({
        source: 'dsh-lark-bot',
        appId: this.appId,
        addons: APP_ADDONS,
        signal: this.stopped.signal,
        onQRCodeReady: ({ url }) => resolve({ url, granted }),
      }).then(
        () => true,
        (error: unknown) => {
          log.warn('permissions', 'not-granted', { reason: error instanceof Error ? error.message : String(error) });
          reject(error instanceof Error ? error : new Error(String(error)));
          return false;
        },
      ).finally(() => { this.pending = undefined; });
    });
    return this.pending;
  }

  stop(): void {
    this.stopped.abort();
  }
}
