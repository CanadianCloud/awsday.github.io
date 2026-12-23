import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventbriteCredentials, pullSource, sourceFor } from '../platform/calendar-sources.mjs';
import { handleInvocation } from '../platform/lambda.mjs';
import { providerFor } from '../platform/event-links.mjs';

test('normalizes public group, subscription and organizer URLs and drops tracking', () => {
  assert.deepEqual(sourceFor('https://meetup.com/en-AU/aws-group/events/calendar/?utm=1'), {
    provider: 'Meetup', groupSlug: 'aws-group', url: 'https://www.meetup.com/aws-group/',
  });
  const luma = { provider: 'Luma', calendarId: 'cal-1234567', url: 'https://luma.com/calendar/cal-1234567' };
  assert.deepEqual(sourceFor('webcal://api.luma.com/ics/get?id=cal-1234567&entity=calendar'), luma);
  assert.deepEqual(sourceFor('https://lu.ma/calendar/cal-1234567'), luma);
  assert.deepEqual(sourceFor('https://lu.ma/awsvan?ref=123'), { provider: 'Luma', url: 'https://luma.com/awsvan' });
  assert.deepEqual(sourceFor('https://www.eventbrite.co.uk/o/uk-aws-9876543?ref=1'), {
    provider: 'Eventbrite', url: 'https://www.eventbrite.co.uk/o/uk-aws-9876543', organizerId: '9876543',
  });
});

test('no private subscriptions, credentials, single-event URLs, alternate hosts or open fetch proxy', () => {
  for (const url of ['file:///test', 'https://127.0.0.1', 'https://www.meetup.com/group/events/123/',
    'https://meetup.com/group/events/ical/rsvps/', 'https://example.org/events.ics',
    'https://api.lu.ma/ics/get?entity=user&id=cal-1234567', 'https://luma.com/calendar/manage/cal-1234567',
    'https://user:pass@luma.com/slug', 'https://api.luma.com/ics/get?entity=calendar&id=cal-abcde%26x=1',
    'https://luma.com.bad.test/foo', 'https://www.eventbrite.co.uk/e/my-event-123',
    'https://meetup.com:8080/test', 'https://api.meetup.com/slug', 'http://luma.com/foo',
  ]) assert.throws(() => sourceFor(url), { status: 400 }, url);
  for (const url of ['https://luma.com.example.com/', 'https://notmeetup.com/', 'https://eventbrite.ca.bad.test/']) {
    assert.equal(providerFor(url), null);
  }
});

test('feed requests fail closed on an external redirect, oversized response or incorrect Luma page', async () => {
  for (const response of [
    Response.redirect('https://example.org/slug'), Response.redirect('https://luma.com/other'),
    new Response('x'.repeat(2_000_001)), new Response('', { headers: { 'content-length': '3000000' } }),
    new Response('<script id="__NEXT_DATA__">{"props":{"pageProps":{"initialData":{"data":{"event":{}}}}}}</script>'),
  ]) {
    let count = 0;
    const fetcher = async () => { count++; return response; };
    await assert.rejects(pullSource(sourceFor('https://luma.com/slug'), { fetcher }));
    assert.equal(count, 1);
  }
});

test('Eventbrite credentials match both city and public organizer ID and stay server-side', async () => {
  const binding = { organizationId: '888', token: 'test-only' };
  const credentials = eventbriteCredentials(JSON.stringify({ 'victoria/777': binding }));
  assert.equal(await credentials('victoria', '888'), null);
  assert.equal(await credentials('toronto', '777'), null);
  assert.deepEqual(await credentials('victoria', '777'), binding);
  const source = sourceFor('https://www.eventbrite.ca/o/cloud-777');
  const result = await pullSource(source, {
    credentials, slug: 'victoria', now: 0, fetcher: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer test-only');
      return Response.json({ events: [], pagination: { has_more_items: false } });
    },
  });
  assert.deepEqual(result, { items: [] });
});

test('scheduler accepts only the direct invocation and ignores HTTP bodies', async () => {
  let syncs = 0;
  const load = async () => ({ syncCalendars() { syncs++; return { checked: 2 }; } });
  const event = { operation: 'syncCommunityCalendars' };
  assert.deepEqual(await handleInvocation(event, load), { checked: 2 });
  assert.equal((await handleInvocation({ ...event, body: '{}' }, load)).statusCode, 403);
  assert.equal((await handleInvocation({ body: JSON.stringify(event) }, load)).statusCode, 403);
  assert.equal(syncs, 1);
});
