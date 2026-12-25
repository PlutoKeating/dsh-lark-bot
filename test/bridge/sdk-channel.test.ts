import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { openLarkChannel } from '../../src/bridge/sdk-channel.js';
import { createLogger } from '../../src/core/logger.js';

const SECRET = 'secretvalue0123456789';
const TOKEN = 't-tokenvalue0123456789';

function capture() {
  let text = '';
  const output = new Writable({
    write(chunk, _encoding, done) {
      text += String(chunk);
      done();
    },
  });
  return { logger: createLogger(output), text: () => text };
}

async function failingRequest(domain: string) {
  const { logger, text } = capture();
  const channel = openLarkChannel({ appId: 'cli_test', appSecret: SECRET, domain }, logger);
  const thrown: unknown[] = [];
  await channel.rawClient
    .request({ method: 'GET', url: '/open-apis/im/v1/chats?page_token=pagevalue' })
    .catch((error: unknown) => thrown.push(error));
  await channel.send('oc_test', { markdown: 'hello' }).catch((error: unknown) => thrown.push(error));
  await channel.rawClient.im.v1.messageResource
    .get({ path: { message_id: 'om_test', file_key: 'file_test' }, params: { type: 'file' } })
    .catch((error: unknown) => thrown.push(error));
  expect(thrown).toHaveLength(3);
  // Node prints an uncaught error with everything attached to it.
  const uncaught = inspect(thrown, { depth: Infinity, showHidden: true });
  for (const secret of [SECRET, TOKEN]) expect(uncaught).not.toContain(secret);
  return text();
}

describe('openLarkChannel', () => {
  it('keeps the App Secret out of the log when the token request cannot connect', async () => {
    const text = await failingRequest('http://127.0.0.1:1');
    expect(text).toContain('ECONNREFUSED');
    expect(text).toContain('/open-apis/auth/v3/tenant_access_token/internal');
    expect(text).not.toContain(SECRET);
  });

  it('keeps the access token out of the log and shows why Feishu refused', async () => {
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url?.includes('tenant_access_token')) {
        response.end(JSON.stringify({ code: 0, tenant_access_token: TOKEN, expire: 7200 }));
        return;
      }
      response.statusCode = 400;
      response.end(JSON.stringify({ code: 99991672, msg: 'Access denied' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const text = await failingRequest(`http://127.0.0.1:${String(port)}`);
    server.close();
    expect(text).toContain('99991672');
    expect(text).toContain('Access denied');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/authorization|bearer/i);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('pagevalue');
  });
});
