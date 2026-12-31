import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect, test as base } from 'e2e';
import { startFakeApi, type FakeApi } from '../../support/fake-api.ts';
import { command } from '../../support/installed.ts';

export interface Session {
  readonly client: Client;
  /** Everything the server has written to stderr, which assistants keep in their logs. */
  readonly log: () => string;
  /** Calls a tool and gives its text, its structured result and whether it failed. */
  readonly call: (name: string, args: Record<string, unknown>) => Promise<{ failed: boolean; text: string; structured: unknown }>;
}

export const test = base.extend<{
  /** An empty folder of this test's own: the server's working and home directory. */
  workdir: string;
  /** The Notamify API, at /api. */
  api: FakeApi;
  /** The API key of this test. */
  key: string;
  /** What the server gets: the key, the address of `api`, and no way out. */
  env: Record<string, string>;
  /**
   * Starts the installed server and connects to it over stdio, as an assistant does.
   * `auto` is a current client, `legacy` one from before MCP 2026-07-28.
   */
  connect: (options?: { mode?: 'auto' | 'legacy'; env?: Record<string, string> }) => Promise<Session>;
}>({
  workdir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'notamify-mcp-e2e-'));
    try {
      await use(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  api: async ({}, use) => {
    const api = await startFakeApi();
    try {
      await use(api);
      expect(api.unexpected(), 'requests the test gave no answer for').toEqual([]);
      expect(api.takeBlockedHosts(), 'outside hosts the server tried to reach').toEqual([]);
    } finally {
      await api.close();
    }
  },
  key: async ({}, use) => {
    await use(`key-${randomUUID()}`);
  },
  env: async ({ api, key, workdir }, use) => {
    await use({
      HOME: workdir,
      NOTAMIFY_API_KEY: key,
      NOTAMIFY_BASE_URL: `${api.url}/api`,
      HTTP_PROXY: api.url,
      HTTPS_PROXY: api.url,
      NO_PROXY: '127.0.0.1,localhost',
      COLUMNS: '1000', // the server's log wraps lines at this width, which could split a key
    });
  },
  connect: async ({ env, key, workdir }, use) => {
    const sessions: Session[] = [];
    try {
      await use(async (options = {}) => {
        const client = new Client({ name: 'notamify-mcp-e2e', version: '1.0.0' }, { versionNegotiation: { mode: options.mode ?? 'auto' } });
        const transport = new StdioClientTransport({ command, cwd: workdir, env: { ...env, ...options.env }, stderr: 'pipe' });
        let log = '';
        transport.stderr?.on('data', (chunk: Buffer) => { log += chunk.toString('utf8'); });
        const session: Session = {
          client,
          log: () => log,
          call: (name, args) =>
            base.step(`call ${name}`, async () => {
              const result = await client.callTool({ name, arguments: args }, { timeout: 45_000 });
              const [content] = result.content;
              return { failed: result.isError === true, text: content?.type === 'text' ? content.text : '', structured: result.structuredContent };
            }),
        };
        sessions.push(session);
        await client.connect(transport);
        return session;
      });
      for (const session of sessions) expect(session.log(), 'the log of the server').not.toContain(key);
    } finally {
      for (const { client } of sessions) await client.close();
    }
  },
});
