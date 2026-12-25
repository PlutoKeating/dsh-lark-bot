import type { LarkChannelOptions } from '@larksuite/channel';
import { log, summarizeError, type Logger } from '../core/logger.js';

type SdkLogger = NonNullable<LarkChannelOptions['logger']>;

/** The SDK logs errors as plain copies too, so every object is reduced like an error, plus its own plain values. */
function describe(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const plain = Object.entries(value).filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item));
  return { ...Object.fromEntries(plain), ...summarizeError(value) };
}

/** Sends the Feishu SDK's own log lines through the bridge's redacted log. */
export function createSdkLogger(target: Logger = log): SdkLogger {
  const at = (level: 'info' | 'warn' | 'error') => (...args: unknown[]): void => {
    target[level]('lark-sdk', level, { details: args.flat(2).map(describe) });
  };
  const silent = (): void => {};
  return { error: at('error'), warn: at('warn'), info: at('info'), debug: silent, trace: silent };
}
