import * as z from 'zod';

const summary = z.object({
  id: z.number(),
  title: z.string(),
  subject: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
const me = z.object({ token: z.object({ scopes: z.array(z.string()), expires_at: z.string() }) });
const subjects = z.object({
  subjects: z.array(z.object({ name: z.string(), note_count: z.number() })),
});
const noteList = z.object({
  notes: z.array(summary.extend({ message_count: z.number() })),
  next_cursor: z.string().nullable(),
});
const notePage = z.object({
  note: summary,
  messages: z.array(
    z.object({
      id: z.number(),
      kind: z.string(),
      sender: z.string().nullable(),
      created_at: z.string(),
      text: z.string(),
      partial: z.boolean(),
    }),
  ),
  next_cursor: z.string().nullable(),
});
const search = z.object({
  results: z.array(
    z.object({
      note_id: z.number(),
      title: z.string(),
      subject: z.string().nullable(),
      updated_at: z.string(),
      text: z.string(),
    }),
  ),
});
const created = z.object({ note: summary });

export type NotePage = z.infer<typeof notePage>;

/** Its message is written here, never taken from the response, and is safe to show to a model. */
export class NotebookError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MESSAGES: Record<string, string> = {
  invalid_token:
    'Notebook rejected the access token: it is wrong, expired or revoked. The user has to create a new one in Notebook (Account, Access tokens). Do not retry.',
  insufficient_scope: 'The access token does not allow this. Do not retry.',
  note_not_found:
    'There is no note with that id. Use search_notes or list_notes to find the right id.',
  bad_cursor: 'That cursor is not valid. Call again without cursor to start over.',
  bad_subject: 'There is no subject with that name.',
  demo_limit: 'This is a demo account and it reached its limit. Do not retry.',
};

type Query = Record<string, string | number | undefined>;

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1024 * 1024;

export class Notebook {
  readonly #base: string;
  readonly #token: string;

  constructor(url: URL, token: string) {
    this.#base = `${url.href.replace(/\/$/, '')}/api/v1`;
    this.#token = token;
  }

  me() {
    return this.#request(me, '/me');
  }

  subjects() {
    return this.#request(subjects, '/subjects');
  }

  search(query: { q: string; subject?: string; limit: number }) {
    return this.#request(search, '/search', query);
  }

  list(query: { subject?: string; limit: number; cursor?: string }) {
    return this.#request(noteList, '/notes', query);
  }

  read(id: number, query: { max_chars: number; cursor?: string }) {
    return this.#request(notePage, `/notes/${id}`, query);
  }

  add(note: { title: string; text: string; subject?: string }) {
    return this.#request(created, '/notes', {}, note);
  }

  async #request<T>(schema: z.ZodType<T>, path: string, query: Query = {}, body?: object) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.#base}${path}${params.size ? `?${params}` : ''}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${this.#token}`,
          ...(body && { 'content-type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        // A redirect could lead to a page that is not the API, such as a login wall.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await readCapped(response);
    } catch (error) {
      if (error instanceof NotebookError) throw error;
      throw new NotebookError(
        'unreachable',
        body
          ? 'Notebook did not answer. The note may or may not have been saved: check with list_notes before trying again.'
          : 'Notebook did not answer. Try again in a moment.',
      );
    }

    const data = parseJson(text);
    if (!response.ok) throw errorFrom(response, data);
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new NotebookError(
        'bad_response',
        'The answer is not from a Notebook with API v1. Check NOTEBOOK_URL and the Notebook version.',
      );
    }
    return parsed.data;
  }
}

async function readCapped(response: Response) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES)
      throw new NotebookError('too_large', 'The answer from Notebook is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorFrom(response: Response, data: unknown) {
  const code =
    z.object({ code: z.string() }).safeParse(data).data?.code ?? `http_${response.status}`;
  if (response.status === 429 && code !== 'demo_limit') {
    const seconds = Number(response.headers.get('retry-after')) || 60;
    return new NotebookError(
      code,
      `Too many requests. Wait ${seconds} seconds before trying again.`,
    );
  }
  return new NotebookError(
    code,
    MESSAGES[code] ?? `Notebook answered with an error (${response.status}).`,
  );
}
