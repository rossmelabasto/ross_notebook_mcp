import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export type Config = {
  url: URL;
  token: string;
  allowWrites: boolean;
  http?: { port: number; key: string };
};

export class ConfigError extends Error {}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function loadConfig(argv: string[], env: NodeJS.ProcessEnv): Config {
  const { values } = attempt(() =>
    parseArgs({
      args: argv,
      options: { 'allow-writes': { type: 'boolean', default: false }, http: { type: 'string' } },
    }),
  );

  if (!env.NOTEBOOK_URL) throw new ConfigError('Set NOTEBOOK_URL to the address of your Notebook.');
  if (!URL.canParse(env.NOTEBOOK_URL)) throw new ConfigError('NOTEBOOK_URL is not a valid URL.');
  const url = new URL(env.NOTEBOOK_URL);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new ConfigError('NOTEBOOK_URL must use https, or the token would travel in the clear.');
  }

  const file = env.NOTEBOOK_TOKEN_FILE;
  const token = (
    file ? attempt(() => readFileSync(file, 'utf8')) : (env.NOTEBOOK_TOKEN ?? '')
  ).trim();
  if (!token) {
    throw new ConfigError(
      'Set NOTEBOOK_TOKEN or NOTEBOOK_TOKEN_FILE. Create a token in Notebook: Account, Access tokens.',
    );
  }

  const config: Config = { url, token, allowWrites: values['allow-writes'] };
  if (values.http !== undefined) {
    const port = Number(values.http);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new ConfigError('--http needs a port number.');
    }
    const key = env.NOTEBOOK_MCP_KEY ?? '';
    if (key.length < 32) {
      throw new ConfigError(
        'With --http, set NOTEBOOK_MCP_KEY to a random value of 32 characters or more. Clients send it as a bearer token.',
      );
    }
    config.http = { port, key };
  }
  return config;
}

function attempt<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}
