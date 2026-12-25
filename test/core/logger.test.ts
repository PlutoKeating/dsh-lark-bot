import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, redactFields } from '../../src/core/logger.js';

describe('redactFields', () => {
  it('redacts secret-like keys at any supported depth', () => {
    const redacted = redactFields({
      safe: 'visible',
      appSecret: 'cli_secret',
      nested: {
        token: 'abc',
        count: 1,
      },
    });

    expect(redacted).toEqual({
      safe: 'visible',
      appSecret: '[redacted]',
      nested: {
        token: '[redacted]',
        count: 1,
      },
    });
  });
});

describe('errors in log fields', () => {
  it('keeps the reason and drops the request, even when it refers back to itself', () => {
    const socket: Record<string, unknown> = {};
    socket.owner = { socket };
    const error = Object.assign(new Error('refused'), {
      code: 'ERR_BAD_REQUEST',
      config: { method: 'post', url: 'https://open.feishu.cn/x?ticket=abc', data: '{"app_secret":"hidden-value"}' },
      request: socket,
      response: { status: 400, data: { code: 230002, msg: 'not in chat', error: { log_id: 'log-1' } }, request: socket },
    });
    const logger = createLogger(new PassThrough());

    logger.warn('test', 'failed', { error, socket });

    const line = logger.recent()[0] ?? '';
    expect(JSON.parse(line).fields.error).toMatchObject({
      message: 'refused', code: 'ERR_BAD_REQUEST', method: 'post', url: 'https://open.feishu.cn/x',
      status: 400, feishuCode: 230002, feishuMessage: 'not in chat', logId: 'log-1',
    });
    expect(line).toContain('logger.test.ts');
    expect(line).not.toContain('hidden-value');
    expect(line).not.toContain('ticket=');
  });
});

describe('recent structured logs', () => {
  it('keeps a bounded in-memory tail that is already redacted', () => {
    const logger = createLogger(new PassThrough(), 2);
    logger.info('test', 'one', { token: 'secret-one' });
    logger.warn('test', 'two', { value: 'safe' });
    logger.error('test', 'three', { value: 'latest' });

    const lines = logger.recent(10);
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('secret-one');
    expect(lines[0]).toContain('"event":"two"');
    expect(lines[1]).toContain('"event":"three"');
  });
});
