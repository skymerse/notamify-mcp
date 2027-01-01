import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';

export interface Reply {
  readonly status?: number;
  readonly json?: unknown;
  /** Sent as it is, for a body that is not JSON. */
  readonly body?: string;
  readonly headers?: Record<string, string>;
  readonly delayMs?: number;
  /** Announces more bytes than it sends, then drops the connection. */
  readonly cutOff?: boolean;
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string[]>;
  readonly headers: IncomingMessage['headers'];
  /** The parsed JSON body, or null without one. */
  readonly body: unknown;
}

type Handler = Reply | ((request: Recorded) => Reply);

export interface FakeApi {
  readonly url: string;
  /** Answers one "METHOD /path". Without an answer a request gets 501 and fails the test. */
  readonly on: (route: string, handler: Handler) => void;
  /** Every request so far, or those of one "METHOD /path", oldest first. */
  readonly requests: (route?: string) => Recorded[];
  readonly unexpected: () => string[];
  /** Outside hosts a program tried to reach, and could not, since the last call. */
  readonly takeBlockedHosts: () => string[];
  readonly close: () => Promise<void>;
}

/**
 * One local server that stands in for the Notamify API. Each test starts its
 * own, so tests never see each other's requests.
 *
 * It also answers as an HTTP proxy that refuses every host, so a call to a real
 * server is refused and recorded instead of leaving the machine.
 */
export async function startFakeApi(): Promise<FakeApi> {
  const handlers = new Map<string, Handler>();
  const requests: Recorded[] = [];
  const unexpected: string[] = [];
  const blocked: string[] = [];

  const server = createServer(async (request, response) => {
    const target = request.url ?? '/';
    if (/^https?:\/\//.test(target)) {
      blocked.push(new URL(target).host);
      response.writeHead(403).end('blocked: tests never reach a real host');
      return;
    }
    const url = new URL(target, 'http://stub');
    const query: Record<string, string[]> = {};
    for (const [name, value] of url.searchParams) (query[name] ??= []).push(value);
    const raw = await text(request);
    // The path stays as it was sent, so a test can see how an id was encoded.
    const recorded: Recorded = {
      method: request.method ?? '',
      path: target.split('?')[0] ?? target,
      query,
      headers: request.headers,
      body: raw === '' ? null : JSON.parse(raw),
    };
    requests.push(recorded);
    const handler = handlers.get(`${recorded.method} ${recorded.path}`);
    if (handler === undefined) {
      unexpected.push(`${recorded.method} ${target}`);
      response.writeHead(501, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'no stub for this request' }));
      return;
    }
    const reply = typeof handler === 'function' ? handler(recorded) : handler;
    if (reply.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, reply.delayMs).unref());
    const body = reply.body ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
    const length = reply.cutOff === true ? { 'content-length': String(Buffer.byteLength(body) + 100) } : {};
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...length, ...reply.headers });
    if (reply.cutOff === true) response.write(body, () => response.destroy());
    else response.end(body);
  });
  server.on('connect', (request, socket) => {
    blocked.push(request.url ?? 'unknown');
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });

  server.listen({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the stub has no TCP address');

  return {
    url: `http://127.0.0.1:${address.port}`,
    on: (route, handler) => { handlers.set(route, handler); },
    requests: (route) => requests.filter((entry) => route === undefined || `${entry.method} ${entry.path}` === route),
    unexpected: () => [...unexpected],
    takeBlockedHosts: () => blocked.splice(0),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
