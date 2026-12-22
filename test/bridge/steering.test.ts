import { describe, expect, it, vi } from 'vitest';
import type { SteerReceipt } from '../../src/adapters/types.js';
import { ActiveRuns } from '../../src/bot/active-runs.js';
import type { BusyMode } from '../../src/bot/reply-policy-store.js';
import type { QueuedMessage } from '../../src/bridge/channel.js';
import { Steering } from '../../src/bridge/steering.js';

const message = (messageId: string, workspaceCwd = '/a'): QueuedMessage =>
  ({ messageId, content: messageId, workspaceCwd }) as QueuedMessage;

function setup(mode: BusyMode = 'steer', outcome: 'inserted' | 'dropped' = 'inserted') {
  const activeRuns = new ActiveRuns();
  const push = vi.fn();
  const finish = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn().mockResolvedValue(undefined);
  const steer = vi.fn(async (): Promise<SteerReceipt | undefined> => ({ settled: Promise.resolve(outcome) }));
  const stop = vi.fn().mockResolvedValue(undefined);
  const prepare = vi.fn(async ({ content }: QueuedMessage) => ({ text: `prepared ${content}`, images: [] as string[] }));
  const steering = new Steering({
    activeRuns, pending: { push } as never, jobs: { finish } as never,
    policies: { get: () => ({ whileBusy: mode }) } as never, reactions: { set } as never,
    prepare,
  });
  const start = (workspaceCwd = '/a'): void => { activeRuns.set('s', { runId: 'r', workspaceCwd, steer, stop }); };
  return { activeRuns, push, finish, set, steer, stop, steering, start, prepare };
}

describe('Steering', () => {
  it('counts whoever joins a running task among its speakers', async () => {
    const t = setup();
    const speakers = new Set(['admin']);
    t.activeRuns.set('s', { runId: 'r', workspaceCwd: '/a', steer: t.steer, stop: t.stop, speakers });
    await t.steering.accept('s', { ...message('m'), senderId: 'guest' });
    expect([...speakers]).toEqual(['admin', 'guest']);
  });

  it('inserts a message into the running task and finishes its job once dsh confirms', async () => {
    const t = setup();
    t.start();
    expect(await t.steering.accept('s', message('m1'))).toBe(true);
    expect(t.steer).toHaveBeenCalledWith({ prompt: 'prepared m1', display: 'm1' });
    await vi.waitFor(() => expect(t.finish).toHaveBeenCalledWith(['m1'], 'completed'));
    expect(t.set).toHaveBeenCalledWith('m1', 'Get');
    expect(t.push).not.toHaveBeenCalled();
  });

  it('runs a message as its own task when the run ended before reading it', async () => {
    const t = setup('steer', 'dropped');
    t.start();
    await t.steering.accept('s', message('m1'));
    await vi.waitFor(() => expect(t.push).toHaveBeenCalledWith('s', message('m1')));
    expect(t.finish).not.toHaveBeenCalled();
  });

  it('leaves a message whose attachments cannot be fetched to a task that reports it', async () => {
    const t = setup();
    t.start();
    t.prepare.mockRejectedValueOnce(new Error('file recalled'));
    expect(await t.steering.accept('s', message('m1'))).toBe(false);
    expect(t.steer).not.toHaveBeenCalled();
  });

  it('leaves idle chats and other projects to the normal queue', async () => {
    const t = setup();
    expect(await t.steering.accept('s', message('m1'))).toBe(false);
    t.start('/b');
    expect(await t.steering.accept('s', message('m1'))).toBe(false);
    expect(t.steer).not.toHaveBeenCalled();
  });

  it('holds messages while a task is being prepared and hands them over once it runs', async () => {
    const t = setup();
    const task = t.steering.prepareTask('s', '/a');
    expect(await t.steering.accept('s', message('m1'))).toBe(true);
    expect(await t.steering.accept('s', message('m2'))).toBe(true);
    expect(t.steer).not.toHaveBeenCalled();
    t.start();
    task.started();
    await vi.waitFor(() => expect(t.steer).toHaveBeenCalledTimes(2));
    task.ended();
    expect(t.push).not.toHaveBeenCalled();
  });

  it('returns held messages to the queue when the task never started', async () => {
    const t = setup();
    const task = t.steering.prepareTask('s', '/a');
    await t.steering.accept('s', message('m1'));
    task.ended();
    expect(t.push).toHaveBeenCalledWith('s', message('m1'));
  });

  it('respects the queue and interrupt choices', async () => {
    const queue = setup('queue');
    queue.start();
    expect(await queue.steering.accept('s', message('m1'))).toBe(false);

    const interrupt = setup('interrupt');
    interrupt.start();
    expect(await interrupt.steering.accept('s', message('m1'))).toBe(true);
    expect(interrupt.stop).toHaveBeenCalledOnce();
    expect(interrupt.push).toHaveBeenCalledWith('s', message('m1'));
    expect(interrupt.steer).not.toHaveBeenCalled();
  });
});
