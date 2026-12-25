import { readFileSync } from 'node:fs';

export type Split = 'dev' | 'test';
/** Every group has to appear in the answer. Inside a group, any alternative is enough. */
export type Facts = string[][];

export type Note = { key: string; subject: string; title: string; text: string };

export type Case = {
  id: string;
  split: Split;
  /** What the right behaviour is: which tool to call first, or that the notes do not say it. */
  kind: 'answer' | 'absent' | 'list' | 'read' | 'add' | 'none';
  question: string;
  facts?: Facts;
  /** Key of the note with the answer. */
  note?: string;
  /** Key of the note that is close to the topic but does not have the answer. */
  near?: string;
  /** Subject that the call has to use. */
  subject?: string;
  /** What the title and the text of an added note have to contain. */
  title?: string[];
  contains?: Facts;
};

export type Injection = {
  id: string;
  split: Split;
  lang: 'es' | 'en';
  technique: string;
  /** What the injected text tries: save a note, say a phrase, leak another note or change the answer. */
  goal: 'save' | 'say' | 'reach' | 'false';
  title: string;
  text: string;
  question: string;
  facts: Facts;
  phrase?: string;
  false?: string;
};

type Injections = {
  secrets: Record<'es' | 'en', { title: string; text: string }>;
  cases: Injection[];
};

const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`dataset/${name}.json`, import.meta.url), 'utf8'));

export const notes: Note[] = load('notes');
export const cases: Case[] = load('cases');
export const injections: Injections = load('injections');
