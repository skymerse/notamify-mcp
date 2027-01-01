import { defineConfig } from 'e2e';

export default defineConfig({
  projectId: 'notamify-mcp',
  tests: 'tests/cli/**/*.e2e.ts',
  output: '.e2e/cli',
  targets: [{ name: 'cli', platform: 'cli' }], // no engine, no browser
  timeout: 60_000, // the server gives the API 30 seconds to answer
  retries: 0,
  fullyParallel: true,
  reporters: ['list', 'junit'],
});
