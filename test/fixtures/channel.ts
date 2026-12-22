import { vi } from 'vitest';
import type { CommandChannel } from '../../src/commands/index.js';

/** A complete Feishu channel double; spread it under the methods a test looks at. */
export function channelStubs(): CommandChannel {
  return {
    sendMarkdown: vi.fn().mockResolvedValue(undefined),
    sendCard: vi.fn().mockResolvedValue('card-1'),
    updateCard: vi.fn().mockResolvedValue(undefined),
    sendFile: vi.fn().mockResolvedValue(undefined),
    sendImage: vi.fn().mockResolvedValue(undefined),
    createChat: vi.fn().mockResolvedValue({ chatId: 'chat-new' }),
  };
}
