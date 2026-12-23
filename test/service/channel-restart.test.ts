import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelRestart, type ChannelRestartOptions } from '../../src/service/channel-restart.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup(overrides: Partial<ChannelRestartOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'channel-restart-'));
  roots.push(root);
  const options = {
    profile: 'dsh-lark', file: join(root, 'state', 'restart.json'), delayMs: 0,
    installed: async () => true, restart: vi.fn(async () => {}), onFailed: vi.fn(async () => {}), ...overrides,
  };
  return { options, restarts: new ChannelRestart(options), nextProcess: () => new ChannelRestart(options) };
}

describe('ChannelRestart', () => {
  const route = { chatId: 'oc_chat', messageId: 'om_1', threadId: 'omt_thread' };

  it('restarts once per offer, for the admin and conversation it was made for', async () => {
    const { restarts, options } = await setup();
    const offerId = restarts.offer('scope', 'ou_admin');
    const input = { offerId, scope: 'scope', actorId: 'ou_admin', decision: 'confirm' as const, route };
    expect(await restarts.decide({ ...input, actorId: 'ou_other' })).toBe('stale');
    expect(await restarts.decide({ ...input, scope: 'other' })).toBe('stale');
    expect(await restarts.decide(input)).toBe('started');
    expect(await restarts.decide(input)).toBe('stale');
    await vi.waitFor(() => expect(options.restart).toHaveBeenCalledTimes(1));
  });

  it('does nothing when cancelled', async () => {
    const { restarts, options, nextProcess } = await setup();
    const offerId = restarts.offer('scope', 'ou_admin');
    expect(await restarts.decide({ offerId, scope: 'scope', actorId: 'ou_admin', decision: 'cancel', route })).toBe('cancelled');
    const send = vi.fn();
    await nextProcess().deliver(send);
    expect(send).not.toHaveBeenCalled();
    expect(options.restart).not.toHaveBeenCalled();
  });

  it('lets the next process report back exactly once', async () => {
    const { restarts, nextProcess } = await setup();
    await restarts.start(route);
    const send = vi.fn(async () => {});
    await nextProcess().deliver(send);
    await nextProcess().deliver(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(route);
  });

  it('takes a second request while restarting as the same one', async () => {
    const { restarts, options } = await setup();
    await restarts.start(route);
    await restarts.start(route);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(options.restart).toHaveBeenCalledTimes(1);
  });

  it('reports a failed restart from the process that survived it', async () => {
    const { restarts, options, nextProcess } = await setup({ restart: async () => { throw new Error('unit missing'); } });
    await restarts.start(route);
    await vi.waitFor(() => expect(options.onFailed).toHaveBeenCalledWith(route, 'unit missing'));
    const send = vi.fn();
    await nextProcess().deliver(send);
    expect(send).not.toHaveBeenCalled();
  });
});
