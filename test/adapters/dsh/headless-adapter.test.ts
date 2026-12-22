import { describe, expect, it } from 'vitest';
import { DshAdapter } from '../../../src/adapters/dsh/adapter.js';
import type { AgentEvent } from '../../../src/adapters/types.js';

async function runScript(script: string): Promise<AgentEvent[]> {
  const run = new DshAdapter({ command: process.execPath, args: ['-e', script] }).run({
    runId: 'run-1',
    prompt: 'hello',
    cwd: process.cwd(),
    sessionId: undefined,
    model: undefined,
    images: undefined,
    stopGraceMs: undefined,
  });
  const events: AgentEvent[] = [];
  for await (const event of run.events) events.push(event);
  return events.slice(1);
}

describe('headless DshAdapter', () => {
  it('returns the whole output as the answer, including blank and JSON lines', async () => {
    const answer = 'first\n\n{"type":"error","message":"an example"}\n  indented';
    expect(await runScript(`process.stdout.write(${JSON.stringify(answer)})`)).toEqual([
      { type: 'final_text', content: answer },
      { type: 'done', sessionId: undefined, terminationReason: 'normal' },
    ]);
  });

  it('reports a failed process with its error output', async () => {
    expect(await runScript("console.error('no model'); process.exit(3)")).toEqual([
      { type: 'error', message: 'dsh exited with code 3: no model', terminationReason: 'failed' },
    ]);
  });
});
