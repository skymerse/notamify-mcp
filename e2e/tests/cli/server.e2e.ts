import { spawnSync } from 'node:child_process';
import { expect } from 'e2e';
import { command, releaseVersion } from '../../support/installed.ts';
import { test } from './fixtures.ts';

test.describe('an assistant that connects to the server', () => {
  const clients = [
    { mode: 'auto', protocol: '2026-07-28' },
    { mode: 'legacy', protocol: '2025-11-25' },
  ] as const;
  test.for(clients)('finds two read-only tools, a resource and a prompt over MCP $protocol', async ({ mode, protocol }, { connect }) => {
    const { client } = await connect({ mode });

    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    const { prompts } = await client.listPrompts();

    expect(client.getNegotiatedProtocolVersion()).toBe(protocol);
    expect(client.getServerVersion()).toMatchObject({ name: 'Notamify', version: releaseVersion });
    expect(client.getInstructions()).toContain('direct users to official aviation sources for operational decisions');
    expect(tools.map(({ name, annotations }) => ({ name, annotations }))).toEqual(
      ['get_notams', 'get_affected_elements'].map((name) => ({
        name,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      })),
    );
    for (const { inputSchema } of tools) {
      expect(inputSchema.required).toEqual(['locations']);
      expect(Object.keys(inputSchema.properties ?? {})).toEqual(['locations', 'starts_at', 'ends_at', 'hours_from_now']);
      expect(inputSchema.properties?.locations).toMatchObject({ type: 'array', minItems: 1, maxItems: 5 });
    }
    expect(resources.map(({ uri }) => uri)).toEqual(['config://api']);
    expect(prompts.map(({ name, arguments: args }) => [name, args?.map((arg) => arg.name)])).toEqual([['analyze_notams', ['airport_codes']]]);
  });

  test('can read the limits and get a prompt for its airports', async ({ connect }) => {
    const { client } = await connect();

    const { contents } = await client.readResource({ uri: 'config://api' });
    const { messages } = await client.getPrompt({ name: 'analyze_notams', arguments: { airport_codes: 'KJFK, EGLL' } });

    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: 'config://api', text: expect.stringContaining('- Maximum 5 ICAO codes per request') });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: { type: 'text', text: expect.stringContaining('NOTAMs for the following airports: KJFK, EGLL\n') },
    });
  });
});

test('the server does not start without an API key, and says which variable is missing', async ({ env, workdir }) => {
  const { NOTAMIFY_API_KEY: _, ...withoutKey } = env;

  const run = spawnSync(command, [], { cwd: workdir, env: withoutKey, input: '', encoding: 'utf8', timeout: 20_000 });

  expect({ code: run.status, stdout: run.stdout }).toEqual({ code: 1, stdout: '' });
  expect(run.stderr).toContain('NOTAMIFY_API_KEY environment variable is required.');
});

test('the server cannot reach an outside host while under test', async ({ api, connect }) => {
  const { call } = await connect({ env: { NOTAMIFY_BASE_URL: 'https://made-up.example.test' } });

  const result = await call('get_notams', { locations: ['KJFK'] });

  expect(result).toMatchObject({ failed: true, text: 'Error executing tool get_notams: Unable to reach the Notamify API.' });
  expect(api.takeBlockedHosts()).toEqual(['made-up.example.test:443']);
});
