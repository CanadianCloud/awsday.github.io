import assert from 'node:assert/strict';
import test from 'node:test';
import { eventbriteEvents } from '../platform/eventbrite.mjs';

const account = { organizationId: '1001', token: 'example-secret' };
const options = {
  slug: 'vancouver', organizerId: '2002', now: Date.UTC(2027, 0, 1),
  credentials: async () => account,
};
const event = {
  organizer_id: '2002', organization_id: '1001', listed: true, status: 'live',
  name: { text: ' AWS  Vancouver ', html: '<b>secret</b>' }, description: { text: 'Secret meeting room' },
  url: 'https://www.eventbrite.ca/e/aws-vancouver-tickets-8453?aff=example#fragment',
  start: { utc: '2027-06-01T01:00:00Z' }, end: { utc: '2027-06-01T03:00:00Z' },
};
const listing = {
  title: 'AWS Vancouver', url: 'https://www.eventbrite.ca/e/aws-vancouver-tickets-8453',
  startAt: Date.UTC(2027, 5, 1, 1), endAt: Date.UTC(2027, 5, 1, 3),
};
const page = (events, continuation) => Response.json({
  events, pagination: { has_more_items: !!continuation, continuation },
});
const unavailable = { message: 'Could not refresh Eventbrite listings.' };

test('Eventbrite with no city and organizer binding stays link-only without a request', async () => {
  const signal = new AbortController().signal;
  let lookup, requests = 0;
  const result = await eventbriteEvents({
    ...options, signal, credentials: async (...args) => { lookup = args; return null; },
    fetcher: async () => { requests++; },
  });
  assert.deepEqual(lookup, ['vancouver', '2002', signal]);
  assert.equal(result, null);
  assert.equal(requests, 0);
});

test('Eventbrite uses the bound organization and organizer, follows continuations and projects public fields', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const earlier = { ...event, start: { utc: '2027-05-31T23:59:59Z' } };
  const results = await eventbriteEvents({
    ...options, signal,
    fetcher: async (url, init) => {
      calls.push([new URL(url), init]);
      return calls.length === 1 ? page([event], 'next+/=%') : page([earlier, event]);
    },
  });
  assert.deepEqual(results, [{ ...listing, startAt: Date.UTC(2027, 4, 31, 23, 59, 59) }, listing]);
  assert.equal(calls.length, 2);
  for (const [i, [url, init]] of calls.entries()) {
    assert.equal(url.origin + url.pathname, 'https://www.eventbriteapi.com/v3/organizations/1001/events/');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      organizer_filter: '2002', status: 'live', time_filter: 'current_future', page_size: '50',
      ...(i ? { continuation: 'next+/=%' } : {}),
    });
    assert.equal(init.redirect, 'error');
    assert.equal(init.signal, signal);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + account.token);
  }
});

test('Eventbrite skips private, off-scope, unsafe, malformed and ended rows', async () => {
  const rows = [
    { organizer_id: '99' }, { organizer_id: undefined }, { organization_id: '99' },
    { listed: false }, { listed: 'true' }, { listed: undefined }, { invite_only: true }, { password: 'secret' },
    { status: 'canceled' }, { status: 'draft' }, { is_private: true }, { is_series_parent: true },
    { url: 'https://www.eventbrite.com.example.org/e/some-event' }, { url: 'https://www.eventbrite.ca/o/group-2002' },
    { url: 'https://example.com@www.eventbrite.ca/e/example-1' }, { url: 'http://www.eventbrite.com/e/example-1' },
    { start: { utc: '2027-02-31T04:00:00Z' } }, { start: event.end }, { end: {} }, { name: { text: ' ' } },
    { start: { utc: '2026-12-31T20:00:00Z' }, end: { utc: '2027-01-01T00:00:00Z' } },
  ].map(changes => ({ ...event, ...changes }));
  assert.deepEqual(await eventbriteEvents({ ...options, fetcher: async () => page(rows) }), []);
  assert.deepEqual(await eventbriteEvents({ ...options, fetcher: async () => page([]) }), []);
});

test('Eventbrite rejects partial snapshots, unsafe responses and provider errors without exposing details', async () => {
  for (const fetcher of [
    async () => Response.redirect('https://example.org'),
    async () => new Response(account.token, { status: 403 }),
    async () => { throw new Error(account.token); },
    async () => Response.json({ events: [event] }),
    async () => Response.json({ events: [], pagination: { has_more_items: true } }),
    async () => page([event], 'repeated'),
    async () => page(Array(51).fill(event)),
    async () => page([{ ...event, description: 'x'.repeat(2 * 1024 * 1024) }]),
  ]) {
    await assert.rejects(eventbriteEvents({ ...options, fetcher }), unavailable);
  }
  let count = 0;
  const fetcher = async () => page([event], String(++count));
  await assert.rejects(eventbriteEvents({ ...options, fetcher }), unavailable);
  assert.equal(count, 10);
});

test('Eventbrite never requests a malformed binding or an aborted refresh', async () => {
  let requests = 0;
  const fetcher = async () => { requests++; return page([]); };
  for (const changes of [
    { organizerId: '../2002' }, { signal: AbortSignal.abort() },
    { credentials: async () => { throw new Error(account.token); } },
    { credentials: async () => ({ ...account, organizationId: '../bad' }) },
    { credentials: async () => ({ ...account, token: 'bad\nheader' }) },
  ]) {
    await assert.rejects(eventbriteEvents({ ...options, ...changes, fetcher }), unavailable);
  }
  assert.equal(requests, 0);
});
