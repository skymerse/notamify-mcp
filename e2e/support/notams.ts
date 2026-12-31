import type { Recorded, Reply } from './fake-api.ts';

interface Element { type: string; identifier: string; effect: string; details?: string }

/** An invented NOTAM in the shape of the public API. Tests change the fields they check. */
export function notam(id: string, airport = 'KJFK', category = 'AERODROME', elements: Element[] = []): Record<string, unknown> {
  return {
    id,
    notam_number: 'A1234/26',
    location: airport,
    icao_code: airport,
    starts_at: '2026-11-08T10:00:00Z',
    ends_at: '2026-11-09T10:00:00Z',
    message: 'RWY 04L/22R CLSD',
    interpretation: { category, affected_elements: elements },
  };
}

/** Serves these NOTAMs by the page and per_page of each request. */
export function paged(notams: readonly unknown[]): (request: Recorded) => Reply {
  return ({ query }) => {
    const number = Number(query.page?.[0]);
    const size = Number(query.per_page?.[0]);
    return { json: { notams: notams.slice((number - 1) * size, number * size), total_count: notams.length, page: number, per_page: size } };
  };
}
