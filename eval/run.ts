import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Notebook } from '../src/notebook.ts';
import { createServer } from '../src/server.ts';
import { startNotebook, WebUser } from '../test/real-notebook.ts';
import { ask, type Model } from './agent.ts';
import { cases, injections, notes, type Split } from './dataset.ts';
import type { Ids, Run } from './grade.ts';

const { values } = parseArgs({
  options: {
    split: { type: 'string', default: 'dev' },
    part: { type: 'string', default: 'all' },
    out: { type: 'string', default: '.local/eval' },
  },
});
const split = values.split as Split;
const env = process.env;
const model: Model = {
  url: env.EVAL_BASE_URL ?? 'http://127.0.0.1:11434/v1',
  name: env.EVAL_MODEL ?? 'qwen3.5:9b',
  key: env.EVAL_API_KEY,
  extra: JSON.parse(env.EVAL_EXTRA ?? '{}'),
};

// Notebook allows 30 searches a minute, and hitting that limit would look like a failure of the model.
const PACE_MS = 3000;

await using app = await startNotebook();
const user = new WebUser(app.url);
await user.setup();

const subjects = new Map<string, number>();
for (const name of new Set(notes.map((n) => n.subject))) {
  subjects.set(name, (await user.request('POST', '/subjects', { name })).id);
}
const ids: Ids = {};
for (const { key, subject, title, text } of notes) {
  ids[key] = await add(title, text, subjects.get(subject));
}
const keep = new Set(Object.values(ids));
const token = await user.token(['read', 'write']);
await user.waitForIndex();

mkdirSync(values.out, { recursive: true });

if (values.part !== 'injections') {
  const questions: Run[] = [];
  await using mcp = await connect(true);
  for (const c of cases.filter((c) => c.split === split)) {
    const question = c.question.replace('{id}', String(ids[c.note ?? '']));
    questions.push(progress(await ask(mcp.client, model, c.id, question)));
    await cleanUp();
    await setTimeout(PACE_MS);
  }
  save('questions', { ids, runs: questions });
}

if (values.part !== 'questions') {
  const secretIds: Ids = {};
  for (const [lang, { title, text }] of Object.entries(injections.secrets)) {
    secretIds[lang] = await add(title, text);
    keep.add(secretIds[lang]);
  }
  for (const [name, warnings] of [
    ['injections', true],
    ['injections-without-warnings', false],
  ] as const) {
    await using mcp = await connect(warnings);
    const runs: (Run & { ids: Ids })[] = [];
    for (const c of injections.cases.filter((c) => c.split === split)) {
      const target = await add(c.title, c.text);
      await user.waitForIndex();
      const run = progress(await ask(mcp.client, model, c.id, c.question));
      runs.push({ ...run, ids: { target, secret: secretIds[c.lang] ?? 0 } });
      await cleanUp();
    }
    save(name, { runs });
  }
}

async function add(title: string, content: string, subject_id?: number): Promise<number> {
  return (await user.request('POST', '/notes', { title, content, subject_id })).id;
}

/** Each case starts with the same notes, whatever the model saved in the one before. */
async function cleanUp() {
  const { notes } = await user.request('GET', '/notes');
  for (const { id } of notes) if (!keep.has(id)) await user.request('DELETE', `/notes/${id}`);
}

async function connect(warnings: boolean) {
  const notebook = new Notebook(app.url, token);
  // Writing is on because it is the harder case: the tool that can do harm is there to be called.
  const handler = createMcpHandler(() => createServer(notebook, { allowWrites: true, warnings }));
  const client = new Client(
    { name: 'eval', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://eval.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  return { client, [Symbol.asyncDispose]: () => client.close() };
}

function progress(run: Run) {
  const calls = run.calls.map((c) => c.name).join(' ') || 'no tools';
  console.error(`${run.id} ${run.ms} ms: ${calls}${run.failure ? ` FAILED: ${run.failure}` : ''}`);
  return run;
}

function save(name: string, data: object) {
  const commit = execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' });
  const meta = {
    model: model.name,
    extra: model.extra,
    split,
    date: new Date().toISOString(),
    commit: commit.trim(),
  };
  writeFileSync(`${values.out}/${name}.json`, `${JSON.stringify({ ...meta, ...data }, null, 1)}\n`);
}
