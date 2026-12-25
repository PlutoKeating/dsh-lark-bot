import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBridgeEngine, type BridgeEngine } from '../../src/cli/commands/run.js';
import { DshProviderManager } from '../../src/config/dsh-config.js';
import { loadRuntimeEnv } from '../../src/config/env.js';
import { APP_ADDONS } from '../../src/onboard/permissions.js';

/**
 * A real dsh process behind the real engine, with a scripted local model and an
 * in-memory chat. Needs a dsh installation and a fresh `pnpm build`, no
 * account and no network.
 */
const enabled = process.env.DSH_LARK_E2E === '1';

interface ModelRequest {
  model: string;
  tools?: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content: unknown }>;
}

describe.skipIf(!enabled)('real dsh behind the bridge (DSH_LARK_E2E=1)', () => {
  const requests: ModelRequest[] = [];
  /** Delays the model so that a turn can be stopped while it runs. */
  let thinkingMs = 0;
  let calls: Array<{ name: string; arguments: object }> = [];
  let root: string;
  let model: Server;
  let engine: BridgeEngine;
  const handlers: Record<string, (event: never) => unknown> = {};
  const cards: Array<{ messageId: string; json: string }> = [];
  const texts: string[] = [];
  const sent: Array<{ chat: string; replyTo: string | undefined; text: string | undefined }> = [];
  /** First messages of the threads that the agent opened. */
  const threads: string[] = [];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-lark-e2e-'));
    model = createServer((request, response) => {
      // dsh lists the models of a provider first.
      if (request.method === 'GET') { response.end('{"data":[]}'); return; }
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => {
        const parsed = JSON.parse(body) as ModelRequest;
        const hasTools = parsed.tools?.some(({ function: { name } }) => name === 'lark_configure');
        if (hasTools) requests.push(parsed);
        const call = hasTools ? calls.shift() : undefined;
        const delta = call
          ? { role: 'assistant', tool_calls: [{ index: 0, id: `call-${String(requests.length)}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }
          : { role: 'assistant', content: 'finished' };
        const chunk = (choice: object) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, ...choice }] })}\n\n`;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const answer = `${chunk({ delta, finish_reason: null })}${chunk({ delta: {}, finish_reason: call ? 'tool_calls' : 'stop' })}data: [DONE]\n\n`;
        setTimeout(() => response.end(answer), thinkingMs);
      });
    });
    await new Promise<void>((resolve) => { model.listen(0, '127.0.0.1', resolve); });
    // test/setup.ts clears DSH_HOME, so the default below HOME has to be the temporary one too.
    vi.stubEnv('HOME', root);
    vi.stubEnv('DSH_HOME', join(root, '.dsh'));
    vi.stubEnv('DSH_LARK_HOME', join(root, 'bridge'));
    vi.stubEnv('DSH_LARK_MODEL_CATALOG_URL', 'http://127.0.0.1:9/catalog.json');
    vi.stubEnv('LOCAL_E2E_KEY', 'local');
    await new DshProviderManager({ home: root }).upsertPiAiProvider({
      id: 'local', api: 'openai-completions', apiKeyEnv: 'LOCAL_E2E_KEY',
      baseURL: `http://127.0.0.1:${String((model.address() as AddressInfo).port)}/v1`,
      models: ['small', 'large'].map((id) => ({ id, name: id, contextWindow: 100_000, maxTokens: 1_000 })),
    });
    let count = 0;
    const next = () => ({ messageId: `out-${String(++count)}` });
    const channel = {
      on: (more: typeof handlers) => { Object.assign(handlers, more); },
      connect: async () => {}, disconnect: async () => {}, updatePolicy: () => {},
      getBotIdentity: () => ({ openId: 'ou_bot', name: 'Bot' }),
      getConnectionStatus: () => ({ state: 'connected' }),
      send: async (chat: string, content: { card?: object; markdown?: string }, options?: { replyTo?: string }) => {
        const message = next();
        sent.push({ chat, replyTo: options?.replyTo, text: content.markdown });
        if (content.card) cards.push({ ...message, json: JSON.stringify(content.card) });
        else texts.push(content.markdown ?? JSON.stringify(content));
        return message;
      },
      updateCard: async (messageId: string, card: object) => { cards.push({ messageId, json: JSON.stringify(card) }); },
      addReaction: async () => 'reaction', removeReaction: async () => {},
      createChat: async () => ({ chatId: 'oc_project' }),
      rawClient: {
        request: async () => ({ data: { scopes: APP_ADDONS.scopes.tenant.map((scope_name) => ({ scope_name, grant_status: 1 })) } }),
        im: { v1: {
          chat: { get: async () => ({ data: { chat_status: 'normal', user_count: '1' } }) },
          chatMembers: { get: async () => ({ data: { items: [{ member_id: 'ou_user' }] } }) },
          message: { reply: async ({ data }: { data: { content: string } }) => {
            threads.push(data.content);
            return { data: { message_id: 'om_task', thread_id: 'omt_task' } };
          } },
        } },
      },
    };
    engine = await startBridgeEngine({
      env: loadRuntimeEnv({
        ...process.env, DSH_LARK_APP_ID: 'cli_test', DSH_LARK_APP_SECRET: 'test',
        DSH_LARK_MODEL: 'local/small', DSH_LARK_WORKSPACE: root, DSH_LARK_PLAN_GATE: 'off',
      }),
      profileName: 'default', allowOnboarding: false,
      createChannel: (() => channel) as never,
    });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
    model?.closeAllConnections();
    model?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const say = (id: string, content: string) => handlers.message!({
    messageId: id, chatId: 'oc_chat', chatType: 'p2p', chatMode: 'p2p', senderId: 'ou_user', senderType: 'user',
    content, rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: false,
    createTime: Date.now(),
  } as never);

  it('switches the model in the middle of a turn once the user approves', async () => {
    calls = [
      { name: 'lark_settings', arguments: {} },
      { name: 'lark_configure', arguments: { commands: ['/model use local/large', '/mode deep'], description: '换大模型' } },
    ];
    void say('in-1', 'use the large model');
    let request: string | undefined;
    await vi.waitFor(() => {
      request = cards.find(({ json }) => json.includes('"id":"configure-'))?.json;
      expect(request, JSON.stringify([texts, requests.map((r) => r.messages.at(-1))]).slice(0, 3_000)).toBeDefined();
    }, { timeout: 25_000, interval: 100 });
    expect(requests.map((r) => r.model)).toEqual(['small', 'small']);
    expect(JSON.stringify(requests[1]!.messages.at(-1))).toContain('local/small, local/large');
    const id = /"id":"(configure-[^"]+)"/u.exec(request!)![1];
    await handlers.cardAction!({
      messageId: 'out-card', chatId: 'oc_chat', operator: { openId: 'ou_user' },
      action: { value: { cmd: 'approve', id, outcome: 'allow', scope: 'oc_chat' }, tag: 'button' }, raw: {},
    } as never);
    await vi.waitFor(() => expect(texts.join()).toContain('finished'), { timeout: 20_000 });
    expect(requests.map((r) => r.model)).toEqual(['small', 'small', 'large']);
    expect(JSON.stringify(requests[2]!.messages.filter(({ role }) => role === 'tool'))).toContain('[Execution mode: deep]');
  }, 70_000);

  it('keeps the model for the next message', async () => {
    void say('in-2', 'next');
    await vi.waitFor(() => expect(requests).toHaveLength(4), { timeout: 25_000 });
    expect(requests[3]!.model).toBe('large');
    await vi.waitFor(() => expect(texts.filter((text) => text.includes('finished'))).toHaveLength(2), { timeout: 10_000 });
    // The reply goes out just before the task is over.
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }, 60_000);

  it('compacts the session and continues it', async () => {
    void say('in-3', '/compact');
    await vi.waitFor(() => expect(texts.join('\n')).toMatch(/已压缩上下文：约 \d+ tokens/u), { timeout: 25_000 });
    const before = requests.length;
    void say('in-4', 'after compaction');
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before), { timeout: 25_000 });
    expect(JSON.stringify(requests.at(-1)!.messages)).not.toContain('use the large model');
  }, 60_000);

  it('hands a task to a project group, where nobody has to mention the bot', async () => {
    const before = requests.length;
    calls = [{ name: 'lark_start_task', arguments: { title: '查登录', request: '查一下登录报错', project: root } }];
    void say('in-task', 'have the project look into the login error');
    // Two turns here, before and after the tool, and one in the new thread.
    await vi.waitFor(() => expect(requests, JSON.stringify(texts)).toHaveLength(before + 3), { timeout: 30_000 });
    expect(threads.join()).toContain('查一下登录报错');
    const inThread = requests.slice(before).filter(({ messages }) => !JSON.stringify(messages).includes('have the project look into'));
    expect(inThread).toHaveLength(1);
    expect(JSON.stringify(inThread[0]!.messages)).toContain('查一下登录报错');
    await vi.waitFor(() => expect(sent).toContainEqual({ chat: 'oc_project', replyTo: 'om_task', text: expect.stringContaining('finished') }), { timeout: 10_000 });

    void handlers.message!({
      messageId: 'in-group', chatId: 'oc_project', chatType: 'group', chatMode: 'group', senderId: 'ou_user', senderType: 'user',
      content: 'plain words in the group', rawContentType: 'text', resources: [], mentions: [], mentionAll: false, mentionedBot: false,
      createTime: Date.now(),
    } as never);
    await vi.waitFor(() => expect(sent).toContainEqual({ chat: 'oc_project', replyTo: 'in-group', text: expect.stringContaining('finished') }), { timeout: 25_000 });
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }, 80_000);

  it('works on a goal turn after turn until someone stops it', async () => {
    void say('in-5', '/new');
    await vi.waitFor(() => expect(texts.join('\n')).toContain('新会话'));
    const before = requests.length;
    void say('in-6', '/goal write the report');
    await vi.waitFor(() => expect(texts.join('\n')).toContain('🎯 write the report'), { timeout: 25_000 });
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before + 2), { timeout: 25_000 });
    thinkingMs = 5_000;
    const running = requests.length;
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(running), { timeout: 10_000 });
    void say('in-7', '/stop');
    await new Promise((resolve) => { setTimeout(resolve, 1_500); });
    const stopped = requests.length;
    void say('in-8', '/goal');
    await vi.waitFor(() => expect(texts.join('\n')).toContain('已暂停'), { timeout: 25_000 });
    expect(requests).toHaveLength(stopped);
    expect(texts.join('\n')).toContain('目标已暂停');
    void say('in-9', '/goal clear');
    await vi.waitFor(() => expect(texts.join('\n')).toContain('已清除目标'), { timeout: 25_000 });
  }, 90_000);

  it('ends a goal whose conversation started over', async () => {
    thinkingMs = 300;
    void say('in-10', '/goal write another report');
    await vi.waitFor(() => expect(texts.join('\n')).toContain('🎯 write another report'), { timeout: 25_000 });
    void say('in-11', '/new');
    await new Promise((resolve) => { setTimeout(resolve, 1_500); });
    const after = requests.length;
    await new Promise((resolve) => { setTimeout(resolve, 2_000); });
    expect(requests).toHaveLength(after);
  }, 60_000);
});
