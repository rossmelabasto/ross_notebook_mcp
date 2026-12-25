import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startFake, TOKEN } from './fake-notebook.ts';

const CLI = new URL('../src/cli.ts', import.meta.url).pathname;
const KEY = 'k'.repeat(32);

function start(args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return { child, stderr: () => stderr };
}

for (const mode of ['legacy', 'auto'] as const) {
  test(`stdio with version negotiation ${mode}`, async () => {
    await using fake = await startFake();
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI],
        env: { NOTEBOOK_URL: fake.url.href, NOTEBOOK_TOKEN: TOKEN },
        stderr: 'ignore',
      }),
    );
    assert.equal(client.getProtocolEra(), mode === 'auto' ? 'modern' : 'legacy');
    const result = await client.callTool({ name: 'read_note', arguments: { note_id: 1 } });
    assert.ok(result.structuredContent);
    await client.close();
  });
}

test('it does not start when the token cannot do what was asked', async () => {
  await using fake = await startFake({
    'GET /me': () => ({ body: { token: { scopes: ['read'], expires_at: '' } } }),
  });
  const env = { NOTEBOOK_URL: fake.url.href, NOTEBOOK_TOKEN: TOKEN };
  const { child, stderr } = start(['--allow-writes'], env);
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  assert.match(stderr(), /needs a token that can add notes/);
});

test('http: asks for its own key, checks the origin and never takes the Notebook token', async () => {
  await using fake = await startFake();
  const { child, stderr } = start(['--http', '0'], {
    NOTEBOOK_URL: fake.url.href,
    NOTEBOOK_TOKEN: TOKEN,
    NOTEBOOK_MCP_KEY: KEY,
  });
  try {
    while (!stderr().includes('listening')) await once(child.stderr, 'data');
    const url = new URL(/http:\S+/.exec(stderr())?.[0] ?? '');
    const status = async (headers: Record<string, string>, target: string | URL = url) =>
      (await fetch(target, { method: 'POST', headers, body: '{}' })).status;
    assert.equal(await status({}), 401);
    assert.equal(await status({ authorization: `Bearer ${TOKEN}` }), 401);
    const authorization = `Bearer ${KEY}`;
    assert.equal(await status({ authorization, origin: 'https://evil.example' }), 403);
    assert.equal(await status({ authorization }, new URL('/other', url)), 404);

    // fetch does not let a program choose the Host header.
    const rebound = request(url, {
      method: 'POST',
      headers: { authorization, host: 'evil.example' },
    });
    const [response] = await once(rebound.end('{}'), 'response');
    response.resume();
    assert.equal(response.statusCode, 403);

    for (const mode of ['auto', 'legacy'] as const) {
      const client = new Client(
        { name: 'test', version: '1.0.0' },
        { versionNegotiation: { mode } },
      );
      await client.connect(
        new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization } } }),
      );
      assert.equal((await client.listTools()).tools.length, 3);
      await client.close();
    }
  } finally {
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  }
});
