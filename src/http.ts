import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from '@modelcontextprotocol/node';
import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Streamable HTTP for clients on this machine. `key` is not the Notebook token: the specification
 * forbids passing tokens through, so clients prove themselves here and the Notebook token stays inside.
 */
export function serveHttp(factory: () => McpServer, key: string, port: number): Promise<Server> {
  const handler = createMcpHandler(factory);
  const mcp = toNodeHandler(handler);
  const validHost = localhostHostValidation();
  const validOrigin = localhostOriginValidation();
  const expected = digest(`Bearer ${key}`);

  const server = createHttpServer((req, res) => {
    if (!validHost(req, res) || !validOrigin(req, res)) return;
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    void mcp(req, res);
  });
  server.on('close', () => void handler.close());
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
