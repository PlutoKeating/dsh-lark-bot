import type { LarkChannel } from '@larksuite/channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerCardActions } from '../../src/bridge/card-callbacks.js';

describe('answerCardActions', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup() {
    const patch = vi.fn().mockResolvedValue(undefined);
    const channel = { updateCard: patch } as unknown as LarkChannel;
    return { patch, channel, answer: answerCardActions(channel) };
  }

  it('returns the new card with the answer instead of patching it, which Feishu would undo', async () => {
    const { patch, channel, answer } = setup();
    const response = await answer('m1', async () => {
      await channel.updateCard('m1', { page: 'settings' });
      return { toast: { type: 'info', content: 'ok' } };
    });
    expect(response).toEqual({ toast: { type: 'info', content: 'ok' }, card: { type: 'raw', data: { page: 'settings' } } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(patch).not.toHaveBeenCalled();
  });

  it('sends the answered card once more, in case a slow network lost the answer', async () => {
    const { patch, channel, answer } = setup();
    await answer('m1', async () => { await channel.updateCard('m1', { v: 1 }); });
    await vi.runAllTimersAsync();
    expect(patch.mock.calls).toEqual([['m1', { v: 1 }]]);
  });

  it('does not bring an answered card back over a newer one', async () => {
    const { patch, channel, answer } = setup();
    await answer('m1', async () => { await channel.updateCard('m1', { v: 1 }); });
    void channel.updateCard('m1', { v: 2 });
    await vi.runAllTimersAsync();
    expect(patch.mock.calls).toEqual([['m1', { v: 2 }]]);
  });

  it('patches other cards at once and the tapped card only after the answer is out', async () => {
    const { patch, channel, answer } = setup();
    expect(await answer('m1', async () => { await channel.updateCard('other', { v: 1 }); })).toBeUndefined();
    expect(patch.mock.calls).toEqual([['other', { v: 1 }]]);
    const late = channel.updateCard('m1', { v: 2 });
    await vi.advanceTimersByTimeAsync(100);
    expect(patch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await late;
    expect(patch).toHaveBeenLastCalledWith('m1', { v: 2 });
  });

  it('answers slow work in time and patches its card afterwards', async () => {
    const { patch, channel, answer } = setup();
    const answered = answer('m1', async () => {
      await new Promise((resolve) => { setTimeout(resolve, 5_000); });
      await channel.updateCard('m1', { v: 'done' });
    });
    await vi.advanceTimersByTimeAsync(2_600);
    expect(await answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(patch.mock.calls).toEqual([['m1', { v: 'done' }]]);
  });
});
