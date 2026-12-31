import { expect } from 'e2e';
import type { Reply } from '../../support/fake-api.ts';
import { releaseVersion } from '../../support/installed.ts';
import { notam, paged } from '../../support/notams.ts';
import { test } from './fixtures.ts';

const DAY = { starts_at: '2026-11-08T00:00:00Z', ends_at: '2026-11-09T00:00:00Z' };
const TOOLS = ['get_notams', 'get_affected_elements'];

test.describe('get_notams', () => {
  test('gives the NOTAMs of every page as one list', async ({ api, connect, key }) => {
    const notams = Array.from({ length: 65 }, (_, index) => notam(`n-${index}`));
    api.on('GET /api/notams', paged(notams));
    const { call } = await connect();

    const result = await call('get_notams', { locations: [' kjfk ', 'EGLL'], ...DAY });

    expect(result.failed).toBe(false);
    expect(result.structured).toEqual({ notams, total_count: 65, page: 1, per_page: 65 });
    expect(JSON.parse(result.text)).toEqual(result.structured);
    expect(api.requests().map(({ query }) => query)).toEqual(
      ['1', '2', '3'].map((page) => ({ location: ['KJFK', 'EGLL'], starts_at: [DAY.starts_at], ends_at: [DAY.ends_at], per_page: ['30'], page: [page] })),
    );
    expect(api.requests()[0]?.headers).toMatchObject({ authorization: `Bearer ${key}`, 'user-agent': `Notamify-MCP-Server/${releaseVersion}` });
  });

  test('asks for the next 24 hours, or as many as it is told', async ({ api, connect }) => {
    api.on('GET /api/notams', paged([]));
    const { call } = await connect();
    const before = Math.floor(Date.now() / 1000) * 1000;

    await call('get_notams', { locations: ['KJFK'] });
    await call('get_notams', { locations: ['KJFK'], hours_from_now: 48 });

    const windows = api.requests().map(({ query }) => ({ start: Date.parse(query.starts_at?.[0] ?? ''), end: Date.parse(query.ends_at?.[0] ?? '') }));
    expect(windows.map(({ start, end }) => (end - start) / 3_600_000)).toEqual([24, 48]);
    expect(windows[0]?.start).toBeGreaterThanOrEqual(before);
    expect(windows[1]?.start).toBeLessThanOrEqual(Date.now());
  });
});

test.describe('get_affected_elements', () => {
  test('sums up what is affected at each airport, closures of runways first', async ({ api, connect }) => {
    api.on('GET /api/notams', paged([
      notam('n-1', 'KJFK', 'AERODROME', [
        { type: 'TAXIWAY', identifier: 'B', effect: 'CLOSED' },
        { type: 'RUNWAY', identifier: '13L/31R', effect: 'RESTRICTED' },
        { type: 'RUNWAY', identifier: '04L/22R', effect: 'CLOSED', details: 'Maintenance' },
      ]),
      notam('n-2', 'KJFK', 'NAVIGATION', [{ type: 'NAVAID', identifier: 'JFK VOR', effect: 'UNSERVICEABLE' }]),
      notam('n-3', 'EGLL', 'OBSTACLES'),
    ]));
    const { call } = await connect();

    const result = await call('get_affected_elements', { locations: ['KJFK', 'EGLL'], ...DAY });

    expect(result.failed).toBe(false);
    expect(result.text.split('\n')).toEqual([
      'NOTAM AFFECTED ELEMENTS SUMMARY',
      'Remember to inform user: The following summary is for informational purposes only. Always refer to official sources for the most accurate and up-to-date information.',
      '==================================================',
      'Time Period: 2026-11-08T00:00:00Z to 2026-11-09T00:00:00Z',
      'Total NOTAMs: 3',
      'Airports: KJFK, EGLL',
      '',
      'NOTAM Categories:',
      '  • AERODROME: 1 NOTAMs',
      '  • NAVIGATION: 1 NOTAMs',
      '  • OBSTACLES: 1 NOTAMs',
      '',
      '   AIRPORT: KJFK',
      '   NOTAMs: 2',
      '   Categories: AERODROME, NAVIGATION',
      '   Affected Elements (sorted by priority):',
      '     RUNWAY:',
      '       • 04L/22R',
      '         Effect: CLOSED',
      '         Details: Maintenance',
      '       • 13L/31R',
      '         Effect: RESTRICTED',
      '     TAXIWAY:',
      '       • B',
      '         Effect: CLOSED',
      '     NAVAID:',
      '       • JFK VOR',
      '         Effect: UNSERVICEABLE',
      '',
      '   AIRPORT: EGLL',
      '   NOTAMs: 1',
      '   Categories: OBSTACLES',
      '',
    ]);
  });

  test('says there are none only when the API says so', async ({ api, connect }) => {
    api.on('GET /api/notams', paged([]));
    const { call } = await connect();

    const result = await call('get_affected_elements', { locations: ['KJFK', 'EGLL'], ...DAY });

    expect(result).toMatchObject({ failed: false, text: 'No active NOTAMs found for KJFK, EGLL in the specified time period.' });
    expect(api.requests()).toHaveLength(1);
  });
});

test.describe('both tools', () => {
  const failures: { name: string; reply: Reply; says: string }[] = [
    { name: 'refuses the key', reply: { status: 401, json: { error: 'text from the API' } }, says: ': Notamify API authentication failed. Check NOTAMIFY_API_KEY.' },
    { name: 'forbids the request', reply: { status: 403, json: { error: 'text from the API' } }, says: ': Notamify API authentication failed. Check NOTAMIFY_API_KEY.' },
    { name: 'is down', reply: { status: 503, body: 'text from the API' }, says: ': Notamify API request failed with HTTP 503.' },
    { name: 'drops the connection half way', reply: { cutOff: true, body: '{"notams": []' }, says: ': Unable to reach the Notamify API.' },
    { name: 'answers with a web page', reply: { body: '<html>text from a proxy</html>' }, says: '' },
  ];
  test.for(failures)('fail in plain words, and never report no NOTAMs, when the API $name', async ({ reply, says }, { api, connect }) => {
    api.on('GET /api/notams', reply);
    const { call } = await connect();

    const results = [await call('get_notams', { locations: ['KJFK'] }), await call('get_affected_elements', { locations: ['KJFK'] })];

    expect(results.map(({ failed, text }) => ({ failed, text }))).toEqual(TOOLS.map((name) => ({ failed: true, text: `Error executing tool ${name}${says}` })));
  });

  test('fail when the API does not answer in 30 seconds', async ({ api, connect }) => {
    api.on('GET /api/notams', { delayMs: 40_000, json: { notams: [], total_count: 0 } });
    const { call } = await connect();

    const results = await Promise.all(TOOLS.map((name) => call(name, { locations: ['KJFK'] })));

    expect(results.map(({ failed, text }) => ({ failed, text }))).toEqual(
      TOOLS.map((name) => ({ failed: true, text: `Error executing tool ${name}: Unable to reach the Notamify API.` })),
    );
  });

  test('fail when a later page fails, instead of giving the first page as everything', async ({ api, connect }) => {
    const all = paged(Array.from({ length: 45 }, (_, index) => notam(`n-${index}`)));
    api.on('GET /api/notams', (request) => (request.query.page?.[0] === '2' ? { status: 503 } : all(request)));
    const { call } = await connect();

    const results = [await call('get_notams', { locations: ['KJFK'] }), await call('get_affected_elements', { locations: ['KJFK'] })];

    expect(results.map(({ failed, text }) => ({ failed, text }))).toEqual(
      TOOLS.map((name) => ({ failed: true, text: `Error executing tool ${name}: Notamify API request failed with HTTP 503.` })),
    );
  });

  test('refuse codes that are not ICAO airports and more than five of them, without calling the API', async ({ api, connect }) => {
    const { call } = await connect();
    const refused: unknown[] = [];

    for (const name of TOOLS) {
      for (const locations of [['JFK'], ['KJFK', 'E1LL'], [], ['KJFK', 'KLAX', 'EGLL', 'EDDM', 'EPWA', 'EPKK']]) {
        const { failed, text } = await call(name, { locations });
        refused.push([failed, text.split('\n').slice(1, 3).map((line) => line.trim().split(' [')[0])]);
      }
    }

    const reasons = [
      [true, ['locations.0', "String should match pattern '^[A-Za-z]{4}$'"]],
      [true, ['locations.1', "String should match pattern '^[A-Za-z]{4}$'"]],
      [true, ['locations', 'List should have at least 1 item after validation, not 0']],
      [true, ['locations', 'List should have at most 5 items after validation, not 6']],
    ];
    expect(refused).toEqual([...reasons, ...reasons]);
    expect(api.requests()).toEqual([]);
  });

  test('never show the API key, in an answer or in the log', async ({ api, connect, key }) => {
    const replies: Reply[] = [{ json: { notams: [], total_count: 0 } }, { status: 401, json: { error: key } }, { body: '<html>' }];
    api.on('GET /api/notams', () => replies.shift() ?? { status: 500 });
    const { call, log } = await connect();

    const answers = [await call('get_notams', { locations: ['KJFK'] }), await call('get_notams', { locations: ['KJFK'] }), await call('get_notams', { locations: ['KJFK'] })];

    expect(answers.map(({ failed }) => failed)).toEqual([false, true, true]);
    expect(JSON.stringify(answers)).not.toContain(key);
    // The log has the requests and the crash on the web page, so there was something to leak into.
    expect(log()).toContain('/api/notams?');
    expect(log()).toContain('Traceback');
    expect(log()).not.toContain(key);
  });
});
