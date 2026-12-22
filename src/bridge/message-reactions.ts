import { log } from '../core/logger.js';
import type { StreamingChannel } from './types.js';

/** Feishu emoji keys used as silent receipts on the user's own message. */
export type ReceiptEmoji = 'OneSecond' | 'Typing' | 'Get';

/**
 * One receipt per message: waiting, being worked on, or read by the running
 * task. Receipts are a courtesy; a tenant without the permission loses only them.
 */
export class MessageReactions {
  private readonly current = new Map<string, Promise<string | undefined>>();

  constructor(private readonly channel: () => StreamingChannel | undefined) {}

  async set(messageId: string, emoji: ReceiptEmoji): Promise<void> {
    const previous = this.current.get(messageId);
    const added = this.add(messageId, emoji);
    this.current.set(messageId, added);
    await this.remove(messageId, previous);
    await added;
    // Final receipts stay on the message and need no bookkeeping.
    if (emoji === 'Get') this.current.delete(messageId);
  }

  async clear(messageId: string): Promise<void> {
    const previous = this.current.get(messageId);
    this.current.delete(messageId);
    await this.remove(messageId, previous);
  }

  private async add(messageId: string, emoji: ReceiptEmoji): Promise<string | undefined> {
    try {
      return await this.channel()?.addReaction?.(messageId, emoji);
    } catch (error) {
      log.warn('reactions', 'add-failed', { messageId, emoji, error });
      return undefined;
    }
  }

  private async remove(messageId: string, reaction: Promise<string | undefined> | undefined): Promise<void> {
    const reactionId = await reaction;
    if (reactionId === undefined) return;
    try {
      await this.channel()?.removeReaction?.(messageId, reactionId);
    } catch (error) {
      log.warn('reactions', 'remove-failed', { messageId, error });
    }
  }
}
