import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const slug = 'winnipeg';
const origin = 'https://awsday.org';
const workspace = 'workspace?slug=' + slug;
const event = {
  title: 'AWS Community Day Winnipeg', published: true, timezone: 'America/Winnipeg',
  startDate: '2027-09-15', applicationOpen: { speaker: true },
};
const group = 'https://www.meetup.com/aws-winnipeg/';
const calendar = 'https://luma.com/awsvan';
const profile = 'https://www.eventbrite.ca/o/aws-winnipeg-12345';
const feed = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
const entry = (title, url, start = '20270317T230000Z') =>
  ['BEGIN:VEVENT', 'DTSTART:' + start, 'SUMMARY:' + title, 'URL:' + url, 'END:VEVENT'].join('\r\n');
const meetup = entry('AWS Build night', group + 'events/12345/');
const pageData = { props: { pageProps: { initialData: { data: { calendar: { api_id: 'cal-1234567' } } } } } };
const page = '<script type="application/json" id="__NEXT_DATA__">' + JSON.stringify(pageData) + '</script>';

async function setup(options = {}) {
  const requests = [];
  const data = { meetup: feed(meetup), luma: feed(entry('AWS serverless', 'https://lu.ma/labs', '20270220T000000Z')),
    page };
  const store = createMemoryStore();
  const mail = [];
  let at = new Date('2027-01-01T12:00Z');
  const service = createService({
    store, calendarFetch: async (url, init) => {
      requests.push(url);
      if (options.fetch) return options.fetch(url, init);
      assert.equal(init.redirect, 'manual');
      assert.ok(init.signal);
      if (url === calendar) return new Response(data.page);
      if (url === 'https://api.lu.ma/ics/get?entity=calendar&id=cal-1234567' ||
          url === 'https://api.lu.ma/ics/get?entity=calendar&id=cal-7654321') return new Response(data.luma);
      if (url === group + 'events/ical/') return new Response(data.meetup);
      throw new Error('Unexpected destination');
    }, mailer: { async send(message) { mail.push(message); } },
    loginSecret: 'meetups-only-for-local-tests-32-characters',
    now: () => at,
  });
  async function signIn(email) {
    let cookie;
    async function api(path, body, expected = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
        body: JSON.stringify(body),
      }));
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const result = await response.json();
      assert.equal(response.status, expected, path + ' ' + (result.error || 'succeeded'));
      return result.data;
    }
    await api('login', { email });
    const message = mail.at(-1).body;
    const token = message.match(/#magic=([a-zA-Z0-9_-]{43})/)?.[1];
    await api('verify', token ? { token } : { email, code: message.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await signIn('owner@example.com');
  const website = await signIn('editor@example.com');
  const speaker = await signIn('speaker@example.com');
  await service.registerApprovedCity({
    id: 'meetup-win', citySlug: slug, cityName: 'Winnipeg', email: 'owner@example.com', createdAt: new Date().toISOString(),
  });
  await owner('event', { slug, event });
  await owner('team', { slug, email: 'editor@example.com', action: 'add', permissions: ['website'] });
  const route = createHttpHandler({ service });
  return {
    data, store, service, requests, owner, website, speaker,
    plan: async () => (await website(workspace)).meetups,
    edit: async (payload, expected = 200) => website('meetups', { slug, version: (await website(workspace)).meetups.version, ...payload }, expected),
    meetups: () => service.meetups(slug), advance(value) { at = new Date(value); },
    html: async () => (await route(new Request('https://winnipeg.awsday.org/'))).text(),
  };
}

test('only website editors can connect calendars and the first source needs explicit publication', async () => {
  const { owner, speaker, edit, plan, html, requests, data } = await setup();
  await speaker('meetups', { slug, action: 'connect', version: null, url: group }, 403);
  assert.equal((await speaker(workspace)).meetups, undefined);
  await edit({ action: 'save', title: 'Manual meeting', start: '2027-04-23' }, 400);
  assert.deepEqual(requests, []);
  data.luma = feed(entry('AWS <script>Test</script>', 'https://lu.ma/labs', '20270201T160000Z'),
    entry('Unrelated', 'https://luma.com/other'), entry('Community Day', 'https://luma.com/annual'));
  await edit({ action: 'connect', url: group + '?tracking=1' });
  await edit({ action: 'connect', url: calendar, filter: 'aws', label: 'Show & tell' });
  assert.deepEqual(requests, [group + 'events/ical/', calendar, 'https://api.lu.ma/ics/get?entity=calendar&id=cal-1234567']);
  assert.equal((await plan()).items.length, 2);
  assert.doesNotMatch(await html(), /Build night|id="meetups"/);
  await owner('meetups', { slug, action: 'mode', enabled: true, version: null }, 409);
  await edit({ action: 'mode', enabled: true });
  const site = await html();
  assert.match(site, /href="#meetups">Regular events<\/a>/);
  assert.match(site, /<h2>Regular events<\/h2>/);
  assert.match(site, /AWS &lt;script&gt;Test&lt;\/script&gt;[\s\S]+AWS Build night/);
  assert.match(site, /Show &amp; tell/);
  assert.match(site, /href="https:\/\/luma.com\/labs"/);
  assert.match(site, /RSVP on Meetup/);
  assert.doesNotMatch(site, /Unrelated|api\.lu\.ma|calendarId|\/ical\/|<script>Test/);
  assert.equal(requests.length, 3, 'page views never fetch provider content');
  const id = (await plan()).items[0].id;
  await edit({ action: 'visibility', id, hidden: true });
  assert.doesNotMatch(await html(), /luma.com\/labs/);
  await edit({ action: 'visibility', id, hidden: false });
  await edit({ action: 'refresh', id: (await plan()).sources[1].id });
  assert.equal(requests.filter(url => url === calendar).length, 1, 'reuse resolved calendar ID');
  assert.match(await html(), /luma.com\/labs/);
  await edit({ action: 'remove', id: (await plan()).sources[1].id });
  assert.doesNotMatch(await html(), /luma.com/);
  await edit({ action: 'mode', enabled: false });
  assert.doesNotMatch(await html(), /Build night/);
});

test('refresh handles changes, cancellation, temporary failures, stale data and recovery without public fetches', async () => {
  const { service, data, edit, plan, advance, html, requests } = await setup();
  await edit({ action: 'connect', url: group });
  await edit({ action: 'mode', enabled: true });
  assert.equal((await service.syncCalendars()).checked, 0);
  data.meetup = '<html>Unavailable</html>';
  advance('2027-01-01T13:01Z');
  await service.syncCalendars();
  assert.equal((await plan()).sources[0].failed, true);
  assert.match(await html(), /Build night/);
  advance('2027-01-02T12:05Z');
  assert.doesNotMatch(await html(), /Build night/);
  assert.match(await html(), /View events on Meetup/);
  data.meetup = feed(entry('New date', group + 'events/8888/'));
  await service.syncCalendars();
  assert.match(await html(), /New date/);
  assert.equal((await plan()).sources[0].failed, false);
  advance('2027-01-02T13:10Z');
  data.meetup = feed();
  await service.syncCalendars();
  assert.doesNotMatch(await html(), /New date/);
  assert.equal(requests.length, 4);
  await edit({ action: 'remove', id: (await plan()).sources[0].id });
  advance('2027-01-02T15:10Z');
  assert.equal((await service.syncCalendars()).checked, 0);
  assert.equal((await plan()).enabled, false);
});

test('city calendars work between editions, never in an archive, and automatically drop past listings', async () => {
  const { owner, edit, html, advance, plan, service, store } = await setup();
  await store.write({ pk: 'CITY#winnipeg', sk: 'MEETUPS', item: {
    enabled: true, items: [{ title: 'Previous entry', start: '2027-02-01T12:00', notes: 'Legacy text' }],
  } });
  assert.equal((await plan()).legacy[0].title, 'Previous entry');
  await edit({ action: 'connect', url: group });
  await edit({ action: 'mode', enabled: true });
  assert.doesNotMatch(await html(), /Previous entry|Legacy text/);
  const current = await owner(workspace);
  await owner('edition', { slug, revision: current.revision, year: '2027', nextYear: '2028' });
  assert.match(await html(), /Coming soon[\s\S]+AWS Build night/);
  const archive = await createHttpHandler({ service })(new Request('https://winnipeg.awsday.org/past-events/2027/'));
  assert.doesNotMatch(await archive.text(), /Build night|meetup\.com/);
  assert.equal((await owner(workspace + '&year=2027')).meetups.sources, undefined);
  assert.equal((await plan()).sources.length, 1);
  await edit({ action: 'mode', enabled: false }, 409);
  advance('2027-03-17T22:59Z');
  await service.syncCalendars();
  assert.match(await html(), /Build night/);
  advance('2027-03-17T23:01Z');
  assert.doesNotMatch(await html(), /Build night/);
});

test('external registration stays on the ticketing site and hidden RSVP windows cannot be bypassed by imports', async () => {
  const { edit, owner, html } = await setup();
  await edit({ action: 'connect', url: calendar });
  await edit({ action: 'mode', enabled: true });
  for (const [rsvpUrl, label] of [
    ['https://www.eventbrite.ca/e/aws-winnipeg-123?aff=awsday', 'Eventbrite'],
    ['https://www.eventbrite.com.au/e/aws-winnipeg-123', 'Eventbrite'],
    ['https://events.humanitix.com/aws-winnipeg', 'Humanitix'],
    ['https://lu.ma/labs?utm_source=awsday', 'Luma'],
  ]) {
    await owner('event', { slug, event: { ...event, rsvpUrl } });
    assert.ok((await html()).includes('href="' + rsvpUrl + '">RSVP on ' + label));
  }
  assert.doesNotMatch(await html(), /AWS serverless/);
  await owner('event', { slug, event: { ...event, rsvpUrl: 'https://luma.com/labs', sections: { rsvp: { enabled: false } } } });
  assert.doesNotMatch(await html(), /RSVP on Luma|AWS serverless|luma.com\/labs/);
  await owner('event', { slug, event: { ...event, rsvpUrl: 'https://eventbrite.ca.example.org/e/bad' } }, 400);
});

test('Eventbrite without credentials and link-only providers never trigger scraping or attendee handling', async () => {
  const { requests, edit, plan, html } = await setup();
  await edit({ action: 'connect', url: profile });
  await edit({ action: 'connect', url: 'https://events.humanitix.com/host/aws' });
  await edit({ action: 'mode', enabled: true });
  assert.ok((await plan()).sources.every(s => s.linkOnly));
  assert.deepEqual(requests, []);
  assert.match(await html(), /View events on Eventbrite/);
  assert.match(await html(), /View events on Humanitix/);
  assert.doesNotMatch(await html(), /Refresh now|token|organizerId|connection/);
});

test('a stale scheduler result cannot recreate a removed connection', async () => {
  let pause = false;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { edit, plan, html, service, advance } = await setup({ fetch: async () => {
    if (pause) { started.resolve(); await resume.promise; }
    return new Response(feed(meetup));
  } });
  await edit({ action: 'connect', url: group });
  await edit({ action: 'mode', enabled: true });
  advance('2027-01-01T14:00Z');
  pause = true;
  const sync = service.syncCalendars();
  await started.promise;
  await edit({ action: 'remove', id: (await plan()).sources[0].id });
  resume.resolve();
  assert.equal((await sync).conflictsOrErrors, 1);
  assert.doesNotMatch(await html(), /Build night/);
});

test('duplicate calendars and repeated event URLs stay out of the public list', async () => {
  const { data, edit, plan, html } = await setup();
  data.luma = feed(...Array.from({ length: 7 }, (_, n) => entry('Lab ' + n, 'https://luma.com/lab-' + n)));
  await edit({ action: 'connect', url: calendar });
  await edit({ action: 'connect', url: 'https://luma.com/calendar/cal-1234567' }, 409);
  await edit({ action: 'connect', url: 'https://luma.com/calendar/cal-7654321' });
  await edit({ action: 'mode', enabled: true });
  assert.ok((await plan()).sources.every(s => !s.failed));
  assert.equal((await plan()).items.length, 7);
  assert.match(await html(), /Show 2 more/);
  assert.match(await html(), /Lab 6/);
});
