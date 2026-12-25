import type { Writable } from 'node:stream';
import { redactSecrets } from '../config/security.js';

type LogLevel = 'info' | 'warn' | 'error';

export interface LogFields {
  [key: string]: unknown;
}

const REDACTED = '[redacted]';
const SENSITIVE_KEY = /(secret|token|password|api[_-]?key)/i;
const MAX_TEXT = 500;
const MAX_STACK_LINES = 8;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, MAX_TEXT) : undefined;
}

/**
 * What a failure says about itself. A failed HTTP request also carries its body,
 * headers and socket, which hold credentials and refer back to each other, so
 * only where it went and what the server answered are kept.
 */
export function summarizeError(error: unknown): LogFields {
  const { message, code, stack, config, response } = record(error);
  const { method, url } = record(config);
  const { status, data } = record(response);
  const answer = record(data);
  return Object.fromEntries(Object.entries({
    message: text(message),
    code: typeof code === 'number' ? code : text(code),
    method: text(method),
    url: text(url)?.split('?')[0],
    status: typeof status === 'number' ? status : undefined,
    feishuCode: typeof answer.code === 'number' ? answer.code : undefined,
    feishuMessage: text(answer.msg),
    logId: text(record(answer.error).log_id) ?? text(answer.log_id),
    stack: typeof stack === 'string' ? stack.split('\n').slice(1, MAX_STACK_LINES + 1).map((line) => line.trim()) : undefined,
  }).filter(([, value]) => value !== undefined));
}

function redactValue(value: unknown, key: string, depth: number): unknown {
  if (SENSITIVE_KEY.test(key)) return REDACTED;
  if (typeof value === 'string') return redactSecrets(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth === 0) return '[truncated]';
  if (value instanceof Error) return redactValue(summarizeError(value), key, depth);
  if (Array.isArray(value)) {
    return value.map((item, index) => redactValue(item, `${key}.${index}`, depth - 1));
  }
  const out: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    out[childKey] = redactValue(childValue, childKey, depth - 1);
  }
  return out;
}

export function redactFields(fields: LogFields, depth = 4): LogFields {
  return redactValue(fields, '', depth) as LogFields;
}

function serializeMessage(
  level: LogLevel,
  category: string,
  event: string,
  fields: LogFields,
): string {
  const entry = {
    time: new Date().toISOString(),
    level,
    category,
    event,
    fields: redactFields(fields),
  };
  return JSON.stringify(entry);
}

export interface Logger {
  info(category: string, event: string, fields?: LogFields): void;
  warn(category: string, event: string, fields?: LogFields): void;
  error(category: string, event: string, fields?: LogFields): void;
  fail(category: string, error: unknown, fields?: LogFields): void;
  /** Return the newest already-redacted structured entries from this process. */
  recent(limit?: number): string[];
}

export function createLogger(output: Writable = process.stderr, capacity = 200): Logger {
  const recent: string[] = [];
  const write = (level: LogLevel, category: string, event: string, fields: LogFields): void => {
    const line = serializeMessage(level, category, event, fields);
    recent.push(line);
    if (recent.length > Math.max(0, capacity)) recent.splice(0, recent.length - capacity);
    output.write(`${line}\n`);
  };

  return {
    info: (category, event, fields = {}) => write('info', category, event, fields),
    warn: (category, event, fields = {}) => write('warn', category, event, fields),
    error: (category, event, fields = {}) => write('error', category, event, fields),
    fail(category, error, fields = {}) {
      const message = error instanceof Error ? error.message : String(error);
      write('error', category, 'fail', { message, ...fields });
    },
    recent: (limit = capacity) => recent.slice(-Math.max(0, limit)),
  };
}

export const log = createLogger();
