import { Readable } from 'node:stream';
import { createLarkChannel, type LarkChannel, type LarkChannelOptions } from '@larksuite/channel';
import { log, summarizeError, type Logger } from '../core/logger.js';

type SdkLogger = NonNullable<LarkChannelOptions['logger']>;

/** The SDK logs errors as plain copies too, so every object is reduced like an error, plus its own plain values. */
function describe(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const plain = Object.entries(value).filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item));
  return { ...Object.fromEntries(plain), ...summarizeError(value) };
}

/** Sends the Feishu SDK's own log lines through the bridge's redacted log. */
function createSdkLogger(target: Logger): SdkLogger {
  const at = (level: 'info' | 'warn' | 'error') => (...args: unknown[]): void => {
    target[level]('lark-sdk', level, { details: args.flat(2).map(describe) });
  };
  const silent = (): void => {};
  return { error: at('error'), warn: at('warn'), info: at('info'), debug: silent, trace: silent };
}

interface FailedRequest {
  config?: { method?: unknown; url?: unknown } | undefined;
  request?: unknown;
  response?: { status?: unknown; statusText?: unknown; data?: unknown } | undefined;
  cause?: unknown;
}

/** The SDK types its shared axios instance without the interceptors. */
interface SdkHttp {
  interceptors: { response: { use(done: undefined, failed: (error: FailedRequest) => Promise<never>): void } };
}

const guarded = new WeakSet<object>();

/**
 * Failed requests carry the App Secret or an access token in their body and
 * headers. Dropping both where requests leave keeps them out of every error,
 * including one nobody catches, which Node prints in full.
 */
function stripCredentials(http: SdkHttp): void {
  if (guarded.has(http)) return;
  guarded.add(http);
  http.interceptors.response.use(undefined, (error: FailedRequest) => {
    const { config, response } = error;
    error.config = config && { method: config.method, url: config.url };
    // A failed download answers with a stream, which leads back to the request and its token.
    const data = response?.data instanceof Readable ? undefined : response?.data;
    error.response = response && { status: response.status, statusText: response.statusText, data };
    delete error.request;
    delete error.cause;
    return Promise.reject(error);
  });
}

/** The only way to open a Feishu channel: its logs and errors never hold credentials. */
export function openLarkChannel(options: Omit<LarkChannelOptions, 'logger'>, target: Logger = log): LarkChannel {
  const channel = createLarkChannel({ ...options, logger: createSdkLogger(target) });
  stripCredentials(channel.rawClient.httpInstance as unknown as SdkHttp);
  return channel;
}
