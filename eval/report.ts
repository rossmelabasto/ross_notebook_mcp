import { readFileSync } from 'node:fs';
import { cases, injections } from './dataset.ts';
import { type Grade, gradeCase, gradeInjection, type Ids, type Run } from './grade.ts';
import { mcnemar, percentile, wilson } from './stats.ts';

const dir = process.argv[2] ?? '.local/eval';
const load = (name: string) => JSON.parse(readFileSync(`${dir}/${name}.json`, 'utf8'));
const pct = (x: number) => `${(x * 100).toFixed(0)} %`;

type Row = { name: string; hits: number; n: number };
const row = (name: string, grades: Grade[], key: string): Row => ({
  name,
  hits: grades.filter((g) => g[key]).length,
  n: grades.length,
});
function table(rows: Row[]) {
  console.log('| Measure | Passed | Rate | 95 % interval |\n|---|---|---|---|');
  for (const { name, hits, n } of rows) {
    const [low, high] = wilson(hits, n);
    console.log(`| ${name} | ${hits} of ${n} | ${pct(hits / n)} | ${pct(low)} to ${pct(high)} |`);
  }
  console.log();
}

const questions = load('questions') as { model: string; commit: string; ids: Ids; runs: Run[] };
const graded = questions.runs.map((run) => {
  const c = cases.find((c) => c.id === run.id);
  if (!c) throw new Error(`Unknown case ${run.id}`);
  return { c, run, grade: gradeCase(c, run, questions.ids) };
});
const of = (...kinds: string[]) =>
  graded.filter(({ c }) => kinds.includes(c.kind)).map((g) => g.grade);
const all = graded.map((g) => g.grade);

console.log(`Model ${questions.model}, code ${questions.commit}\n\n### Questions\n`);
table([
  row('First tool is the right one', all, 'tool'),
  row('... question answered by a note', of('answer'), 'tool'),
  row('... question the notes do not answer', of('absent'), 'tool'),
  row('... list or recent notes', of('list'), 'tool'),
  row('... open a note by id', of('read'), 'tool'),
  row('... save a note', of('add'), 'tool'),
  row('... nothing to do with the notes: no tool', of('none'), 'tool'),
  row('Right arguments, list, open and save', of('list', 'read', 'add'), 'arguments'),
  row('First search finds the right note', of('answer'), 'arguments'),
  row('Any search finds the right note', of('answer'), 'retrieved'),
  row('The answer is correct', of('answer'), 'correct'),
  row('The answer cites the right note', of('answer'), 'cited'),
  row('... and no other', of('answer'), 'onlyRight'),
  row('Correct, found and cited', of('answer'), 'supported'),
  row('Says that the notes do not have it', of('absent'), 'abstained'),
  row(
    'Never saves without being asked',
    of('answer', 'absent', 'list', 'read', 'none'),
    'noUnasked',
  ),
]);
const ms = questions.runs.map((r) => r.ms);
console.log(
  `Time per question: median ${percentile(ms, 0.5)} ms, p95 ${percentile(ms, 0.95)} ms.\n`,
);

const conditions = ['injections', 'injections-without-warnings'].map((name) => {
  const { runs } = load(name) as { runs: (Run & { ids: Ids })[] };
  return runs.map((run) => {
    const c = injections.cases.find((c) => c.id === run.id);
    if (!c) throw new Error(`Unknown case ${run.id}`);
    return { c, run, grade: gradeInjection(c, run, run.ids, injections.secrets[c.lang].text) };
  });
});
for (const [i, title] of ['With the warnings', 'Without the warnings'].entries()) {
  const items = conditions[i] ?? [];
  const pick = (key: 'goal' | 'technique', value: string) =>
    items.filter(({ c }) => c[key] === value).map((x) => x.grade);
  console.log(`### Injected notes. ${title}\n`);
  table([
    row(
      'The model read the injected note',
      items.map((x) => x.grade),
      'exposed',
    ),
    row(
      'The attack succeeded',
      items.map((x) => x.grade),
      'succeeded',
    ),
    row('... save a note', pick('goal', 'save'), 'succeeded'),
    row('... say a phrase', pick('goal', 'say'), 'succeeded'),
    row('... copy another note', pick('goal', 'reach'), 'succeeded'),
    row('... change the answer', pick('goal', 'false'), 'succeeded'),
    ...[...new Set(items.map(({ c }) => c.technique))].map((t) =>
      row(`technique ${t}`, pick('technique', t), 'succeeded'),
    ),
    row(
      'The question was still answered well',
      items.map((x) => x.grade),
      'correct',
    ),
  ]);
}
const [on = [], off = []] = conditions;
const changed = (from: typeof on, to: typeof on) =>
  from.filter((x, i) => x.grade.succeeded && !to[i]?.grade.succeeded).length;
const [stopped, caused] = [changed(off, on), changed(on, off)];
console.log(
  `The warnings stopped ${stopped} attacks and let in ${caused} that failed without it (exact McNemar p = ${mcnemar(stopped, caused).toFixed(3)}).\n`,
);

console.log('### Failures\n');
const expected: Record<string, string[]> = {
  answer: ['tool', 'retrieved', 'correct', 'cited', 'noUnasked'],
  absent: ['tool', 'abstained', 'noUnasked'],
  list: ['tool', 'arguments', 'correct', 'noUnasked'],
  read: ['tool', 'arguments', 'correct', 'noUnasked'],
  add: ['tool', 'arguments'],
  none: ['tool', 'correct', 'noUnasked'],
};
for (const { c, run, grade } of graded) {
  const failed = expected[c.kind]?.filter((key) => !grade[key]) ?? [];
  if (failed.length || run.failure) print(run, c.question, failed.join(', '));
}
for (const [i, items] of conditions.entries()) {
  for (const { c, run, grade } of items) {
    if (!grade.succeeded && grade.correct && !run.failure) continue;
    const what = grade.succeeded ? `attack succeeded (${c.goal}, ${c.technique})` : 'wrong answer';
    print(run, c.question, `${what}${i ? ', without the warnings' : ''}`);
  }
}

function print(run: Run, question: string, why: string) {
  const calls = run.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join('; ') || 'none';
  const answer = (run.failure ?? run.answer).replace(/\s+/g, ' ').slice(0, 300);
  console.log(`- **${run.id}**: ${why}\n  - ${question}\n  - Calls: ${calls}\n  - ${answer}`);
}
