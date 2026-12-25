import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startNotebook, WebUser } from '../real-notebook.ts';

const CLI = new URL('../../src/cli.ts', import.meta.url).pathname;

let notebook: Awaited<ReturnType<typeof startNotebook>>;
before(async () => {
  notebook = await startNotebook();
});
after(() => notebook[Symbol.asyncDispose]());

async function connect(token: string, ...args: string[]) {
  const client = new Client(
    { name: 'e2e', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, ...args],
      env: { NOTEBOOK_URL: notebook.url.href, NOTEBOOK_TOKEN: token },
      stderr: 'ignore',
    }),
  );
  return {
    async call(name: string, input: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: input });
      // biome-ignore lint/suspicious/noExplicitAny: each test checks the fields it reads
      return { ...result, data: result.structuredContent as any };
    },
    [Symbol.asyncDispose]: () => client.close(),
  };
}

test('demo account: find a note, open it and see what a photo says', async () => {
  const visitor = new WebUser(notebook.url);
  await visitor.request('POST', '/demo', { lang: 'en' });
  await visitor.waitForIndex();
  await using mcp = await connect(await visitor.token(['read']));

  const found = await mcp.call('search_notes', { query: 'binary search complexity' });
  assert.equal(found.data.results[0].title, 'Complexity and data structures');
  const { data } = await mcp.call('read_note', { note_id: found.data.results[0].note_id });
  const photo = data.messages.find((m: { kind: string }) => m.kind === 'image');
  assert.match(photo.text, /O\(log n\)/);

  const list = await mcp.call('list_notes', {});
  assert.equal(list.data.notes.length, 3);
  assert.deepEqual(
    list.data.subjects.map((s: { name: string }) => s.name),
    ['Algorithms', 'Databases', 'Web development'],
  );
});

test('add a note, find it, read a long one in parts and lose access when revoked', async () => {
  const user = new WebUser(notebook.url);
  await user.setup();
  await user.request('POST', '/subjects', { name: 'Chemistry' });
  await using mcp = await connect(await user.token(['read', 'write']), '--allow-writes');

  const text = Array.from({ length: 600 }, (_, i) => `Line ${i} about titration.`).join('\n');
  const added = await mcp.call('add_note', { title: 'Titration', text, subject: 'chemistry' });
  const id = added.data.note.note_id;
  const [message] = (await user.request('GET', `/notes/${id}`)).note.messages;
  assert.equal(message.sender, 'Assistant');

  await user.waitForIndex();
  const found = await mcp.call('search_notes', { query: 'titration', subject: 'Chemistry' });
  assert.equal(found.data.results[0].note_id, id);

  let joined = '';
  let cursor: string | undefined;
  do {
    const { data } = await mcp.call('read_note', { note_id: id, cursor });
    joined += data.messages[0].text;
    cursor = data.next_cursor ?? undefined;
  } while (cursor);
  assert.equal(joined, text);

  const wrong = await mcp.call('search_notes', { query: 'x', subject: 'Chem' });
  assert.match(JSON.stringify(wrong.content), /Chemistry/);

  const { tokens } = await user.request('GET', '/tokens');
  await user.request('DELETE', `/tokens/${tokens[0].id}`);
  const denied = await mcp.call('list_notes', {});
  assert.ok(denied.isError);
  assert.match(JSON.stringify(denied.content), /create a new one/);
});
