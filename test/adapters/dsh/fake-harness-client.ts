import type { HarnessClient, HarnessNotification } from '@deepseek-ai/dsh-sdk-client';
import type { AgentEvent, AgentRun } from '../../../src/adapters/types.js';
import {
  LARK_ASSISTANT_STREAM,
  LARK_INTERRUPT,
  LARK_MODEL,
  LARK_PERMISSION,
  LARK_STEER,
  LARK_WITHDRAW,
} from '../../../src/adapters/dsh/sdk-extension.js';

type RuntimeRequestHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/**
 * In-memory stand-in for one dsh SDK process. It keeps the published client's
 * lifecycle contract: `onRequest` needs a started client, `close` is permanent,
 * and a subscription drains what was delivered and then rejects once the
 * process is gone.
 */
export class FakeHarnessClient {
  /** Every call in wire order, e.g. `initialize`, `resume:s1`, `lark/permission`, `prompt:s1`. */
  readonly calls: string[] = [];
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  readonly initializations: unknown[] = [];
  readonly prompts: Array<{ sessionId: string; blocks: unknown[] }> = [];
  readonly resumed: string[] = [];
  closeCount = 0;

  onInitialize: () => Promise<void> = () => Promise.resolve();
  onResume: (sessionId: string) => Promise<void> = () => Promise.resolve();
  onQuery: (line: string) => Promise<unknown> = () =>
    Promise.resolve({ kind: 'command', execution: { commandId: 'c1', result: { kind: 'success', text: 'done' } } });
  onSteer: (sessionId: string) => Promise<unknown> = () =>
    Promise.resolve({ accepted: true, messageId: 'steer-1' });
  onInterrupt: (sessionId: string) => Promise<unknown> = (sessionId) => {
    this.endTurn(sessionId, { kind: 'aborted', reason: { kind: 'user' } });
    return Promise.resolve({ interrupted: true });
  };

  private started = false;
  private handler: RuntimeRequestHandler | undefined;
  private failure: Error | undefined;
  private readonly queue: HarnessNotification[] = [];
  private wake: (() => void) | undefined;

  asClient(): HarnessClient {
    return this as unknown as HarnessClient;
  }

  start(): void {
    if (this.closeCount > 0) throw new Error('client is closed');
    this.started = true;
  }

  onRequest(handler: RuntimeRequestHandler): void {
    if (!this.started) throw new Error('start the client before installing a request handler');
    this.handler = handler;
  }

  async initialize(params: unknown): Promise<{ serverInfo: { name: string; version: string } }> {
    this.start();
    this.calls.push('initialize');
    this.initializations.push(params);
    await this.onInitialize();
    return { serverInfo: { name: 'fake-dsh', version: '1.2.3' } };
  }

  async resumeSession(sessionId: string): Promise<void> {
    this.calls.push(`resume:${sessionId}`);
    this.resumed.push(sessionId);
    await this.onResume(sessionId);
  }

  prompt(sessionId: string, blocks: unknown[]): Promise<string> {
    this.calls.push(`prompt:${sessionId}`);
    this.prompts.push({ sessionId, blocks });
    return Promise.resolve(`prompt-${this.prompts.length}`);
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push(method);
    this.requests.push({ method, params });
    const sessionId = String(params.sessionId);
    if (method === LARK_PERMISSION || method === LARK_WITHDRAW) return Promise.resolve({});
    if (method === LARK_MODEL) return Promise.resolve({ selected: true });
    if (method === 'session/query') return this.onQuery((params.contentBlocks as Array<{ text: string }>)[0]!.text);
    if (method === LARK_STEER) return this.onSteer(sessionId);
    if (method === LARK_INTERRUPT) return this.onInterrupt(sessionId);
    return Promise.reject(new Error(`unknown method: ${method}`));
  }

  async *subscribe(): AsyncGenerator<HarnessNotification> {
    for (;;) {
      const next = this.queue.shift();
      if (next !== undefined) yield next;
      else if (this.failure !== undefined) throw this.failure;
      else await new Promise<void>((resolve) => { this.wake = resolve; });
    }
  }

  close(): Promise<void> {
    this.closeCount += 1;
    this.die('runtime closed');
    return Promise.resolve();
  }

  /** The process is gone: pending and future notification reads reject. */
  die(message: string): void {
    this.failure ??= new Error(message);
    this.wake?.();
  }

  /** A server-to-client request, answered by whatever the adapter installed. */
  ask(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.handler) throw new Error('no request handler installed');
    return this.handler(method, params);
  }

  emit(method: string, params: Record<string, unknown>): void {
    this.queue.push({ method, params });
    this.wake?.();
  }

  status(sessionId: string, status: 'running' | 'idle'): void {
    this.emit('session.status', { sessionId, status });
  }

  event(sessionId: string, type: string, data: unknown): void {
    this.emit('session.event', { sessionId, event: { type, data } });
  }

  chunk(sessionId: string, chunk: unknown): void {
    this.emit(LARK_ASSISTANT_STREAM, { sessionId, frame: { type: 'chunk', chunk } });
  }

  endTurn(sessionId: string, reason: unknown = { kind: 'completed' }): void {
    this.event(sessionId, 'turn/end', { turn: 1, reason });
    this.status(sessionId, 'idle');
  }

  /** One whole turn that answers with a single text block. */
  answer(sessionId: string, text: string): void {
    this.status(sessionId, 'running');
    this.event(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text }] } });
    this.endTurn(sessionId);
  }
}

export async function collect(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events;
}
