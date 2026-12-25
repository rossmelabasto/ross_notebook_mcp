import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';

const env = { NOTEBOOK_URL: 'https://notes.example', NOTEBOOK_TOKEN: 'nbk_x' };

test('writing is off unless it is asked for', () => {
  assert.equal(loadConfig([], env).allowWrites, false);
  assert.equal(loadConfig(['--allow-writes'], env).allowWrites, true);
});

test('the token only travels in the clear inside this machine', () => {
  const load = (url: string) => loadConfig([], { ...env, NOTEBOOK_URL: url });
  assert.ok(load('http://127.0.0.1:8094'));
  assert.ok(load('http://localhost:8094'));
  assert.throws(() => load('http://notes.example'), /https/);
  assert.throws(() => load('http://127.0.0.1.evil.example'), /https/);
  assert.throws(() => load('ftp://notes.example'), /https/);
});

test('mistakes in the configuration have a readable message', () => {
  const bad: [string[], NodeJS.ProcessEnv][] = [
    [[], {}],
    [[], { ...env, NOTEBOOK_URL: 'nope' }],
    [[], { ...env, NOTEBOOK_TOKEN: ' ' }],
    [[], { ...env, NOTEBOOK_TOKEN_FILE: '/does/not/exist' }],
    [['--wat'], env],
    [['--http', 'abc'], { ...env, NOTEBOOK_MCP_KEY: 'k'.repeat(32) }],
    [['--http', '3000'], env],
    [['--http', '3000'], { ...env, NOTEBOOK_MCP_KEY: 'short' }],
  ];
  for (const [argv, vars] of bad) assert.throws(() => loadConfig(argv, vars), ConfigError);
});
