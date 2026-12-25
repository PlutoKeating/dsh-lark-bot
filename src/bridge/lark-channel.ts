import type {
  LarkChannel,
  MentionInfo,
  SendOptions,
} from '@larksuite/channel';
import { createHash } from 'node:crypto';
import type { LiveCard, StreamingChannel } from './types.js';
import type { MentionTarget, SendOptions as BridgeSendOptions } from './send-options.js';
import { log } from '../core/logger.js';

const CARD_PATCH_INTERVAL_MS = 300;
const CARD_PATCH_ATTEMPTS = 3;
const CARD_PATCH_RETRY_MS = 500;

/**
 * Whether Feishu refused a request with one of these codes. The SDK throws the
 * code in several shapes: an Axios-style error with `response.data` as an
 * object or array, or a `[rawError, {code, msg}]` tuple.
 */
function refusedWith(error: unknown, codes: readonly number[]): boolean {
  const seen = new Set<unknown>();
  const stack: unknown[] = [error];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) {
      stack.push(...node as unknown[]);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (typeof record.code === 'number' && codes.includes(record.code)) return true;
    stack.push(record.response, record.data, record.error, record.errors);
  }
  return false;
}

/** The card was recalled or replaced and can never be patched again. */
const MESSAGE_WITHDRAWN = [230011];
/** The app was never granted what a request needs. */
const PERMISSION_MISSING = [99991672];
/** No such group, a dissolved one, or one the bot was removed from. */
const GROUP_GONE = [232006, 232009, 232011, 99992356];

/** False once a group was dissolved, everybody left it, or the bot was removed. */
export async function groupExists(channel: Pick<LarkChannel, 'rawClient'>, chatId: string): Promise<boolean> {
  try {
    const { data } = await channel.rawClient.im.v1.chat.get({ path: { chat_id: chatId } });
    return data?.chat_status === 'normal' && data.user_count !== '0';
  } catch (error) {
    if (refusedWith(error, GROUP_GONE)) return false;
    throw error;
  }
}

/** Everybody in a group; undefined while the app lacks the permission to ask. */
export async function groupMembers(channel: Pick<LarkChannel, 'rawClient'>, chatId: string): Promise<string[] | undefined> {
  const members: string[] = [];
  let next: string | undefined;
  try {
    do {
      const { data } = await channel.rawClient.im.v1.chatMembers.get({
        path: { chat_id: chatId },
        params: { member_id_type: 'open_id', page_size: 100, ...(next ? { page_token: next } : {}) },
      });
      members.push(...(data?.items ?? []).flatMap(({ member_id: id }) => id ? [id] : []));
      next = data?.has_more ? data.page_token : undefined;
    } while (next);
  } catch (error) {
    if (refusedWith(error, PERMISSION_MISSING)) return undefined;
    throw error;
  }
  return members;
}

/** Update a card; false when somebody removed it. */
export async function updateIfPresent(channel: Pick<LarkChannel, 'updateCard'>, messageId: string, card: object): Promise<boolean> {
  try {
    await channel.updateCard(messageId, card);
    return true;
  } catch (error) {
    if (refusedWith(error, MESSAGE_WITHDRAWN)) return false;
    throw error;
  }
}

/** Recall a message, unless somebody already did. */
export async function recallIfPresent(channel: Pick<LarkChannel, 'recallMessage'>, messageId: string): Promise<void> {
  await channel.recallMessage(messageId).catch((error: unknown) => {
    if (!refusedWith(error, MESSAGE_WITHDRAWN)) throw error;
  });
}

function toLarkSendOptions(options: BridgeSendOptions | undefined): SendOptions {
  const sendOptions: SendOptions = {};
  if (options?.replyTo) sendOptions.replyTo = options.replyTo;
  if (options?.threadId) {
    sendOptions.replyTo ??= options.threadId;
    sendOptions.replyInThread = true;
  }
  if (options?.mentions && options.mentions.length > 0) {
    sendOptions.mentions = options.mentions
      .map((mention: MentionTarget): MentionInfo | undefined => ({
        key: `out-${mention.userId}`,
        ...(mention.userId.startsWith('ou_') || mention.userId.startsWith('on_')
          ? { openId: mention.userId }
          : { userId: mention.userId }),
        ...(mention.name === undefined ? {} : { name: mention.name }),
      }))
      .filter((mention): mention is MentionInfo => mention !== undefined);
  }
  return sendOptions;
}

/**
 * Patches one card message. Bursts of updates collapse into the newest version,
 * one request at a time, below Feishu's limit of 5 updates per second.
 */
class PatchedCard implements LiveCard {
  private latest: object | undefined;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> = Promise.resolve();
  private gone = false;

  constructor(
    private readonly channel: LarkChannel,
    private readonly messageId: string,
  ) {}

  update(card: object): void {
    this.latest = card;
    if (this.gone || this.timer !== undefined) return;
    this.timer = setTimeout(() => { void this.flush(); }, CARD_PATCH_INTERVAL_MS);
    this.timer.unref();
  }

  async settle(card: object): Promise<void> {
    this.latest = card;
    await this.flush();
  }

  private flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.inFlight = this.inFlight.then(() => this.patch());
    return this.inFlight;
  }

  private async patch(): Promise<void> {
    const card = this.latest;
    if (card === undefined || this.gone) return;
    this.latest = undefined;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.channel.updateCard(this.messageId, card);
        return;
      } catch (error) {
        if (refusedWith(error, MESSAGE_WITHDRAWN)) {
          // Someone removed the card on purpose; the messages carry the result.
          this.gone = true;
          return;
        }
        log.warn('lark-card', 'patch-failed', {
          messageId: this.messageId,
          attempt,
          error: error instanceof Error ? error.message : String(error),
        });
        if (attempt >= CARD_PATCH_ATTEMPTS) return;
        await new Promise((resolve) => setTimeout(resolve, CARD_PATCH_RETRY_MS * attempt));
      }
    }
  }
}

export function adaptLarkChannel(channel: LarkChannel): StreamingChannel {
  return {
    async sendMarkdown(chatId, markdown, options) {
      await channel.send(chatId, { markdown }, toLarkSendOptions(options));
    },
    async updateCard(messageId, card) {
      await channel.updateCard(messageId, card);
    },
    async sendFile(chatId, fileName, content, options) {
      await channel.send(
        chatId,
        { file: { source: content, fileName } },
        toLarkSendOptions(options),
      );
    },
    async sendImage(chatId, content, options) {
      await channel.send(
        chatId,
        { image: { source: content } },
        toLarkSendOptions(options),
      );
    },
    async sendCard(chatId, card, options) {
      if (options?.idempotencyKey) {
        const uuid = createHash('sha256').update(options.idempotencyKey).digest('hex').slice(0, 50);
        const payload = {
          content: JSON.stringify(card),
          msg_type: 'interactive',
          uuid,
        };
        const replyTarget = options.replyTo ?? options.threadId;
        if (replyTarget) {
          const response = await channel.rawClient.im.v1.message.reply({
            path: { message_id: replyTarget },
            data: { ...payload, reply_in_thread: options.threadId !== undefined },
          });
          if (response.code !== undefined && response.code !== 0) {
            throw new Error(`Feishu idempotent card reply failed (${String(response.code)}): ${response.msg ?? 'unknown error'}`);
          }
          const messageId = response.data?.message_id;
          if (!messageId) throw new Error('Feishu idempotent card reply returned no message_id');
          return messageId;
        }
        const response = await channel.rawClient.im.v1.message.create({
          params: { receive_id_type: 'chat_id' },
          data: {
            receive_id: chatId,
            ...payload,
          },
        });
        if (response.code !== undefined && response.code !== 0) {
          throw new Error(`Feishu idempotent card create failed (${String(response.code)}): ${response.msg ?? 'unknown error'}`);
        }
        const messageId = response.data?.message_id;
        if (!messageId) throw new Error('Feishu idempotent card create returned no message_id');
        return messageId;
      }
      const result = await channel.send(chatId, { card }, toLarkSendOptions(options));
      return result.messageId;
    },
    async createChat(opts) {
      return channel.createChat(opts);
    },
    async openCard(chatId, card, options) {
      const sent = await channel.send(chatId, { card }, toLarkSendOptions(options));
      if (!sent.messageId) throw new Error('Feishu returned no message_id for the card');
      return new PatchedCard(channel, sent.messageId);
    },
    addReaction: (messageId, emojiType) => channel.addReaction(messageId, emojiType),
    removeReaction: (messageId, reactionId) => channel.removeReaction(messageId, reactionId),
  };
}
