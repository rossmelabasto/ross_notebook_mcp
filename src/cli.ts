#!/usr/bin/env node
import type { AddressInfo } from 'node:net';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { ConfigError, loadConfig } from './config.ts';
import { serveHttp } from './http.ts';
import { Notebook, NotebookError } from './notebook.ts';
import { createServer } from './server.ts';

// In stdio mode stdout belongs to the protocol, so everything for people goes to stderr.
const log = (message: string) => console.error(`ross_notebook_mcp: ${message}`);

try {
  const config = loadConfig(process.argv.slice(2), process.env);
  const notebook = new Notebook(config.url, config.token);
  const { token } = await notebook.me();
  if (!token.scopes.includes('read')) throw new ConfigError('The token needs the read scope.');
  const canWrite = token.scopes.includes('write');
  if (config.allowWrites && !canWrite) {
    throw new ConfigError('--allow-writes needs a token that can add notes.');
  }
  if (!config.allowWrites && canWrite) {
    log('writing is off, but this token could write. A read-only token is safer.');
  }

  const factory = () => createServer(notebook, { allowWrites: config.allowWrites });
  if (config.http) {
    const server = await serveHttp(factory, config.http.key, config.http.port);
    log(`listening on http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        server.close();
        server.closeAllConnections();
      });
    }
  } else {
    serveStdio(factory);
  }
} catch (error) {
  if (!(error instanceof ConfigError || error instanceof NotebookError)) throw error;
  log(error.message);
  process.exitCode = 1;
}
