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
const first = {
  slug, version: null, action: 'save', title: 'Hands-on night', timezone: event.timezone,
  start: '2027-01-31T18:00', end: '2027-01-31T20:00', repeat: 'monthly', count: 3, visible: true,
  notes: 'Bring your laptop', venue: 'Community hall', url: 'https://example.com/registration',
};

async function setup() {
  const mail = [];
  let at = new Date('2027-01-01T12:00Z');
  const service = createService({
    store: createMemoryStore(), mailer: { async send(message) { mail.push(message); } },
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
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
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
    owner, website, speaker, meetups: () => service.meetups(slug), advance(value) { at = new Date(value); },
    html: async () => (await route(new Request('https://winnipeg.awsday.org/'))).text(),
  };
}

test('the editor can schedule a monthly series with local wall times and individually editable occurrences', async () => {
  const { owner, website, speaker, meetups, advance, html } = await setup();
  await speaker('meetups', first, 403);
  const created = await website('meetups', first);
  assert.deepEqual(await meetups(), []);
  const enabled = await owner('meetups', { slug, version: created.version, action: 'mode', enabled: true });
  const entries = await meetups();
  assert.deepEqual(entries.map(row => row.start), ['2027-01-31T18:00', '2027-02-28T18:00', '2027-03-31T18:00']);
  assert.match(await html(), /Hands-on night/);
  assert.equal((await speaker(workspace)).meetups, undefined);
  advance('2027-03-01T08:00Z');
  assert.deepEqual((await meetups()).map(row => row.start), [entries[2].start, entries[1].start, entries[0].start]);
  const changed = await website('meetups', { ...first, id: entries[1].id, version: enabled.version, repeat: 'once',
    start: '2027-02-28T19:00', end: '2027-02-28T21:00', notes: '<script>document.write("oops")</script>' });
  assert.doesNotMatch(await html(), /<script>document.write/);
  assert.match(await html(), /&lt;script&gt;/);
  assert.ok((await meetups())[1].past);
  await website('meetups', { slug, action: 'delete', id: entries[0].id, version: enabled.version }, 409);
  await website('meetups', { slug, action: 'delete', id: entries[0].id, version: changed.version });
  assert.equal((await meetups()).length, 2);
  await owner('event', { slug, event: { ...event, published: false } });
  assert.deepEqual(await meetups(), []);
});

test('a conflict or DST gap rejects the whole batch, and rollover separates editions', async () => {
  const { owner, website, meetups } = await setup();
  await website('meetups', { ...first, url: 'data:text/html,test' }, 400);
  await website('meetups', { ...first, count: 25 }, 400);
  await website('meetups', { ...first, talks: ['private'] }, 400);
  // Winnipeg skipped 02:10 on 9 March 2025. Use a recorded gap so this
  // test does not depend on the runtime's forecast for future clock changes.
  await website('meetups', {
    ...first, repeat: 'weekly', start: '2025-03-02T02:10', end: '2025-03-02T03:40',
  }, 400);
  assert.deepEqual((await owner(workspace)).meetups.items, []);
  const result = await website('meetups', first);
  await website('meetups', { ...first, version: result.version, start: '2027-01-31T19:00' }, 409);
  const current = await owner(workspace);
  assert.equal(current.meetups.items.length, 3);
  await owner('edition', { slug, revision: current.revision, year: '2027', nextYear: '2028' });
  await owner('meetups', first, 409);
  assert.deepEqual(await meetups(), []);
  assert.deepEqual((await owner(workspace)).meetups.items, []);
  assert.equal((await owner(workspace + '&year=2027')).meetups.items.length, 3);
});

test('featured speakers use confirmed public names and disappear on withdrawal or hidden schedule', async () => {
  const { owner, website, speaker, meetups } = await setup();
  const application = await speaker('apply', { slug, role: 'speaker', title: 'Workshop', name: 'Rae', details: 'Private abstract' });
  const accepted = await owner('review', { slug, id: application.id, status: 'approved' });
  const confirmed = await speaker('participant', {
    slug, id: application.id, version: accepted.version, action: 'confirmSpeaker', name: 'Rae', bio: 'Speaker', consent: true,
  });
  const view = (await website(workspace)).meetups;
  assert.equal(view.talks.length, 1);
  assert.doesNotMatch(JSON.stringify(view), /speaker@example.com|Private abstract/);
  const plan = await website('meetups', { ...first, talks: [view.talks[0].id] });
  await website('meetups', { slug, version: plan.version, action: 'mode', enabled: true });
  assert.deepEqual((await meetups())[0].sessions, [{ title: 'Workshop', speaker: 'Rae' }]);
  await owner('event', { slug, event: { ...event, sections: { schedule: { enabled: false } } } });
  assert.deepEqual((await meetups())[0].sessions, []);
  await owner('event', { slug, event });
  await speaker('participant', {
    slug, id: confirmed.id, version: confirmed.version, action: 'withdrawSpeaker', confirm: true,
  });
  assert.deepEqual((await meetups())[0].sessions, []);
});
