import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export const TOKEN = 'nbk_test-token';

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
export type Handler = (request: { method: string; url: URL; body: unknown }) => Reply;

const at = '2026-12-01T10:00:00Z';
export const note = (id: number, title = `Note ${id}`) => ({
  id,
  title,
  subject: 'Biology',
  created_at: at,
  updated_at: at,
});

/** The API v1 of Notebook with canned answers. `handler` replaces any of them. */
export async function startFake(handler: Partial<Record<string, Handler>> = {}) {
  const requests: { method: string; path: string; auth?: string; body: unknown }[] = [];
  const defaults: Record<string, Handler> = {
    'GET /me': () => ({ body: { token: { scopes: ['read', 'write'], expires_at: at } } }),
    'GET /subjects': () => ({ body: { subjects: [{ name: 'Biology', note_count: 2 }] } }),
    'GET /notes': ({ url }) => ({
      body: {
        notes: [{ ...note(url.searchParams.has('cursor') ? 1 : 2), message_count: 1 }],
        next_cursor: url.searchParams.has('cursor') ? null : 'page-2',
      },
    }),
    'GET /notes/1': () => ({
      body: {
        note: note(1),
        messages: [
          { id: 9, kind: 'text', sender: null, created_at: at, text: 'Cells.', partial: false },
        ],
        next_cursor: null,
      },
    }),
    'GET /search': () => ({
      body: {
        results: [1, 1, 2].map((id) => ({
          note_id: id,
          title: `Note ${id}`,
          subject: null,
          updated_at: at,
          text: 'Mitochondria make ATP.',
        })),
      },
    }),
    'POST /notes': ({ body }) => ({
      status: 201,
      body: { note: note(3, (body as { title: string }).title) },
    }),
  };
  const routes = { ...defaults, ...handler };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = url.pathname.replace('/api/v1', '');
    const method = req.method ?? 'GET';
    const body = await readJson(req);
    requests.push({ method, path: path + url.search, auth: req.headers.authorization, body });
    const reply: Reply = routes[`${method} ${path}`]?.({ method, url, body }) ?? {
      status: 404,
      body: { error: 'Note not found', code: 'note_not_found' },
    };
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    requests,
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function readJson(req: IncomingMessage) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : undefined;
}
