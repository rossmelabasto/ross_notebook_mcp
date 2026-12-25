import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  return typeof address === 'object' && address ? address.port : 0;
}

/** A Notebook from NOTEBOOK_DIR with an empty temporary database and no network: its AI is fake. */
export async function startNotebook() {
  const dir = process.env.NOTEBOOK_DIR;
  if (!dir || !existsSync(path.join(dir, 'routes/v1.js'))) {
    throw new Error(
      'Set NOTEBOOK_DIR to a clone of ross_notebook that has API v1, with npm ci done.',
    );
  }
  const data = mkdtempSync(path.join(tmpdir(), 'notebook-mcp-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATA_DIR: data,
      SETUP_TOKEN: 'setup',
      DEMO_ENABLED: '1',
      EMBED_PROVIDER: 'fake',
      CHAT_PROVIDER: 'fake',
    },
    stdio: 'ignore',
  });
  const url = new URL(`http://127.0.0.1:${port}`);
  for (let i = 0; ; i++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i === 100 || child.exitCode !== null) throw new Error('Notebook did not start');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    url,
    async [Symbol.asyncDispose]() {
      child.kill('SIGTERM');
      await once(child, 'exit');
      rmSync(data, { recursive: true, force: true });
    },
  };
}

/** Someone using the web app: signs in with a cookie, like the browser does. */
export class WebUser {
  #cookie = '';
  readonly #url: URL;

  constructor(url: URL) {
    this.#url = url;
  }

  // biome-ignore lint/suspicious/noExplicitAny: test helper, each caller knows the shape
  async request(method: string, path: string, body?: object): Promise<any> {
    const response = await fetch(new URL(`/api${path}`, this.#url), {
      method,
      headers: { 'x-nb': '1', 'content-type': 'application/json', cookie: this.#cookie },
      body: body && JSON.stringify(body),
    });
    const cookie = response.headers.get('set-cookie');
    if (cookie) this.#cookie = cookie.split(';')[0] ?? '';
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      return this.request(method, path, body);
    }
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
    return response.json();
  }

  setup() {
    return this.request('POST', '/setup', {
      token: 'setup',
      username: 'tester',
      password: 'password123',
    });
  }

  async token(scopes: string[], name = 'Assistant'): Promise<string> {
    return (await this.request('POST', '/tokens', { name, scopes, days: 1 })).token;
  }

  /** Notebook indexes in the background, a moment after the last change. */
  async waitForIndex() {
    for (let i = 0; i < 300; i++) {
      const { notes } = await this.request('GET', '/notes');
      if (notes.every((n: { embedded: number; message_count: number }) => n.embedded)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Notebook did not finish indexing');
  }
}
