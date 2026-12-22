import type { StreamingChannel } from './types.js';

/**
 * Tells a running task when something else was posted in its chat (an approval
 * card, a plan, a command reply), so its next step opens a new card below that
 * message instead of updating one the user has already scrolled past.
 */
export class ChatBubbles {
  private readonly listeners = new Map<string, Set<() => void>>();

  onBubble(chatId: string, listener: () => void): () => void {
    const listeners = this.listeners.get(chatId) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(chatId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(chatId);
    };
  }

  /** A view of the channel whose messages are announced to running tasks. */
  watch(channel: StreamingChannel): StreamingChannel {
    const announce = <A extends unknown[], R>(send: (chatId: string, ...rest: A) => Promise<R>) =>
      async (chatId: string, ...rest: A): Promise<R> => {
        const result = await send(chatId, ...rest);
        for (const listener of this.listeners.get(chatId) ?? []) listener();
        return result;
      };
    return {
      ...channel,
      sendMarkdown: announce(channel.sendMarkdown),
      ...(channel.sendCard ? { sendCard: announce(channel.sendCard) } : {}),
      ...(channel.sendFile ? { sendFile: announce(channel.sendFile) } : {}),
      ...(channel.sendImage ? { sendImage: announce(channel.sendImage) } : {}),
    };
  }
}
