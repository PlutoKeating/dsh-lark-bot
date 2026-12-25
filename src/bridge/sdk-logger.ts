import type { LarkChannelOptions } from '@larksuite/channel';
import { log, type LogFields, type Logger } from '../core/logger.js';

type SdkLogger = NonNullable<LarkChannelOptions['logger']>;

const MAX_TEXT = 500;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/**
 * A failed request carries its body and headers, which hold the App Secret and
 * access tokens. Only an object's own plain values are kept, plus where the
 * request went and what Feishu answered.
 */
function describe(value: unknown): unknown {
  if (typeof value === 'string') return value.slice(0, MAX_TEXT);
  if (value === null || typeof value !== 'object') return value;
  const fields: LogFields = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') fields[key] = item.slice(0, MAX_TEXT);
    else if (typeof item === 'number' || typeof item === 'boolean') fields[key] = item;
  }
  if (value instanceof Error) fields.message = value.message;
  const { config, response } = record(value);
  const { method, url } = record(config);
  if (typeof method === 'string') fields.method = method;
  if (typeof url === 'string') fields.url = url.split('?')[0];
  const { status, data } = record(response);
  if (typeof status === 'number') fields.status = status;
  const { code, msg } = record(data);
  if (typeof code === 'number') fields.feishuCode = code;
  if (typeof msg === 'string') fields.feishuMessage = msg.slice(0, MAX_TEXT);
  return fields;
}

/** Sends the Feishu SDK's own log lines through the bridge's redacted log. */
export function createSdkLogger(target: Logger = log): SdkLogger {
  const at = (level: 'info' | 'warn' | 'error') => (...args: unknown[]): void => {
    target[level]('lark-sdk', level, { details: args.flat(2).map(describe) });
  };
  const silent = (): void => {};
  return { error: at('error'), warn: at('warn'), info: at('info'), debug: silent, trace: silent };
}
