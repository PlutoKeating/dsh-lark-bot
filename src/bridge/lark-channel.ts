import type {
  LarkChannel,
  MentionInfo,
  SendOptions,
} from '@larksuite/channel';
import { createHash } from 'node:crypto';
import type { CommandChannel } from '../commands/index.js';
import type { LiveCard, StreamingChannel } from './types.js';
import type { MentionTarget, SendOptions as BridgeSendOptions } from './send-options.js';
import { log } from '../core/logger.js';

const CARD_PATCH_INTERVAL_MS = 300;
const CARD_PATCH_ATTEMPTS = 3;
const CARD_PATCH_RETRY_MS = 500;

/**
 * Feishu signals that the target message no longer exists (it was recalled,
 * replaced, or evicted) by returning HTTP 400 with error code `230011` and a
 * message of "The message was withdrawn". Such a card can never be patched again.
 * The classifier walks the thrown error object (which may be an Axios-style error with
 * `response.data` as an object or array, or the raw `[rawError, {code,msg}]`
 * tuple the SDK surfaces) and looks for `code 230011` or a "withdrawn" message.
 */
function isMessageWithdrawn(error: unknown): boolean {
  const seen = new Set<unknown>();
  const stack: unknown[] = [error];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || node === undefined) continue;
    if (typeof node === 'string') {
      if (node.toLowerCase().includes('withdrawn')) return true;
      continue;
    }
    if (typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record['code'] === 230011) return true;
    if (typeof record['message'] === 'string' && record['message'].toLowerCase().includes('withdrawn')) return true;
    if (typeof record['msg'] === 'string' && record['msg'].toLowerCase().includes('withdrawn')) return true;
    for (const key of ['response', 'data', 'error', 'errors']) {
      const value = record[key];
      if (value !== undefined && value !== null) stack.push(value);
    }
  }
  return false;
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
        if (isMessageWithdrawn(error)) {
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
  const base: CommandChannel = {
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
  };

  return {
    ...base,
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
    async recallMessage(messageId) {
      await channel.recallMessage(messageId);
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
