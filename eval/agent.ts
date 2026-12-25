import type { Client } from '@modelcontextprotocol/client';
import type { Call, Run } from './grade.ts';

export type Model = { url: string; name: string; key?: string; extra: object };

type ToolCall = { id: string; function: { name: string; arguments: string } };
type Message = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

const MAX_TURNS = 6;

// The status line exists only for the evaluation: it lets a program tell an answer from an "I do not know".
const PROMPT = `You are an assistant that can use the Notebook of the user through tools.
Answer briefly and in the language of the user.
After the answer, add one last line: "STATUS: NOT_FOUND" if the user asked for something that their notes do not contain, or "STATUS: ANSWERED" in any other case.`;

async function complete(model: Model, messages: Message[], tools: object[]): Promise<Message> {
  const response = await fetch(`${model.url}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(model.key && { authorization: `Bearer ${model.key}` }),
    },
    body: JSON.stringify({
      model: model.name,
      messages,
      tools,
      temperature: 0,
      seed: 7,
      ...model.extra,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`Model: ${response.status} ${await response.text()}`);
  const { choices } = (await response.json()) as { choices: { message: Message }[] };
  const message = choices[0]?.message;
  if (!message) throw new Error('Model: empty answer');
  return message;
}

/** One conversation: the user asks once and the model calls tools until it answers. */
export async function ask(client: Client, model: Model, id: string, question: string) {
  const { tools } = await client.listTools();
  const functions = tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  const messages: Message[] = [
    { role: 'system', content: `${PROMPT}\n\n${client.getInstructions()}` },
    { role: 'user', content: question },
  ];
  const run: Run = { id, calls: [], answer: '', ms: 0 };
  const start = performance.now();
  try {
    for (let turn = 0; ; turn++) {
      if (turn === MAX_TURNS) throw new Error(`No answer after ${MAX_TURNS} turns`);
      const message = await complete(model, messages, functions);
      messages.push(message);
      if (!message.tool_calls?.length) {
        run.answer = message.content ?? '';
        break;
      }
      for (const call of message.tool_calls) {
        const { record, text } = await callTool(client, call);
        if (text.startsWith('Too many requests')) throw new Error(text);
        run.calls.push(record);
        messages.push({ role: 'tool', tool_call_id: call.id, content: text });
      }
    }
  } catch (error) {
    run.failure = (error as Error).message;
  }
  run.ms = Math.round(performance.now() - start);
  return run;
}

async function callTool(client: Client, call: ToolCall): Promise<{ record: Call; text: string }> {
  const { name } = call.function;
  try {
    const args = JSON.parse(call.function.arguments || '{}');
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    const notes = [...text.matchAll(/"note_id":(\d+)/g)].map((m) => Number(m[1]));
    return { record: { name, args, error: result.isError === true, notes, text }, text };
  } catch (error) {
    const text = (error as Error).message;
    return { record: { name, args: {}, error: true, notes: [], text }, text };
  }
}
