import type { CommandChannel } from '../commands/index.js';
import type { SendOptions } from './send-options.js';
export type { MentionTarget, SendOptions } from './send-options.js';

/** A sent card that can still change. */
export interface LiveCard {
  /** Show this version soon; bursts are merged into the newest one. */
  update(card: object): void;
  /** Show this version and wait until it is visible. */
  settle(card: object): Promise<void>;
}

export interface StreamingChannel extends CommandChannel {
  sendCard?(chatId: string, card: object, options?: SendOptions): Promise<string | undefined>;
  recallMessage?(messageId: string): Promise<void>;
  openCard(chatId: string, card: object, options?: SendOptions): Promise<LiveCard>;
  /** Returns the reaction id needed to remove it. */
  addReaction?(messageId: string, emojiType: string): Promise<string>;
  removeReaction?(messageId: string, reactionId: string): Promise<void>;
}
