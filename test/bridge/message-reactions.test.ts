import { describe, expect, it, vi } from 'vitest';
import { MessageReactions } from '../../src/bridge/message-reactions.js';

describe('MessageReactions', () => {
  it('keeps one receipt per message and removes it when the task ends', async () => {
    const addReaction = vi.fn(async (_id: string, emoji: string) => `r-${emoji}`);
    const removeReaction = vi.fn(async () => undefined);
    const reactions = new MessageReactions(() => ({ addReaction, removeReaction }) as never);
    await reactions.set('m', 'OneSecond');
    await reactions.set('m', 'Typing');
    expect(removeReaction).toHaveBeenLastCalledWith('m', 'r-OneSecond');
    await reactions.clear('m');
    expect(removeReaction).toHaveBeenLastCalledWith('m', 'r-Typing');
  });

  it('leaves the read receipt in place and survives a missing permission', async () => {
    const removeReaction = vi.fn(async () => undefined);
    const reactions = new MessageReactions(() => ({ addReaction: async () => 'r', removeReaction }) as never);
    await reactions.set('m', 'Get');
    await reactions.clear('m');
    expect(removeReaction).not.toHaveBeenCalled();

    const denied = new MessageReactions(() => ({ addReaction: async () => { throw new Error('no scope'); } }) as never);
    await expect(denied.set('m', 'Typing')).resolves.toBeUndefined();
  });
});
