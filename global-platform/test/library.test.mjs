import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'ottawa';
const event = { title: 'Ottawa', published: true, timezone: 'America/Toronto', startDate: '2028-08-03', applicationOpen: { speaker: true } };
const proposal = { slug, role: 'speaker', name: 'Miriam', title: 'Build a team', track: 'Community', details: 'Practical examples' };

async function fixture() {
  const store = createMemoryStore();
  const mail = [];
  const service = createService({ store, mailer: { async send(m) { mail.push(m); } },
    loginSecret: 'integration-test-key-with-thirty-two-characters',
    now: () => new Date('2028-03-02T10:00:00Z') });
  function client() {
    let cookie;
    return async function request(path, body, expected = 200) {
      const reply = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = reply.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      if (reply.headers.get('content-type')?.includes('text/calendar')) {
        assert.equal(reply.status, expected);
        return reply.text();
      }
      const { data, error } = await reply.json();
      assert.equal(reply.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    };
  }
  async function login(email) {
    const api = client();
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await login('owner@example.org');
  const speaker = await login('miriam@example.org');
  await service.registerApprovedCity({ id: 'ottawa-2028', cityName: event.title, citySlug: slug,
    email: 'owner@example.org', createdAt: new Date().toISOString() });
  await owner('event', { slug, event });
  return { store, owner, speaker, guest: client(), login };
}

const profile = { action: 'profile', name: 'Miriam', url: 'https://example.org/', photoUrl: 'https://example.org/p.jpg',
  translations: [{ language: 'English', title: 'Developer', bio: 'Cloud builder' },
    { language: 'Français', title: 'Développeuse', bio: 'Informatique en nuage' }] };

test('the public speaker directory requires explicit consent, publishes only public fields, and invalidates revoked links', async () => {
  const { owner, speaker, guest } = await fixture();
  await guest('library', undefined, 401);
  await guest('library', profile, 401);
  await speaker('library', { ...profile, published: true }, 400);
  await speaker('library', { ...profile, url: 'javascript:alert(1)' }, 400);
  await speaker('library', { ...profile, translations: [...profile.translations, profile.translations[0]] }, 400);
  await speaker('library', profile);
  const privateProfile = (await speaker('library')).profile;
  assert.equal(privateProfile.published, false);
  assert.deepEqual(await guest('directory'), []);
  await guest('directory?id=' + privateProfile.id, undefined, 404);
  await speaker('library', { ...profile, version: privateProfile.version, published: true, consent: true });
  const published = (await speaker('library')).profile;
  const [entry] = await guest('directory');
  assert.deepEqual(entry.translations, profile.translations);
  assert.doesNotMatch(JSON.stringify(entry), /miriam@|version|published|USER#/);
  assert.deepEqual(await guest('directory?id=' + entry.id), entry);
  await owner('library', { action: 'unpublish', version: published.version }, 409);
  await speaker('library', { action: 'unpublish', version: published.version });
  assert.deepEqual(await guest('directory'), []);
  await guest('directory?id=' + entry.id, undefined, 404);
  const next = (await speaker('library')).profile;
  assert.notEqual(next.id, entry.id);
});

test('talk library is private, reuses submissions without editing the source, and finds open calls', async () => {
  const { owner, speaker } = await fixture();
  const dashboard = await speaker('library');
  assert.equal(dashboard.open[0].slug, slug);
  await speaker('apply', proposal);
  const [current] = (await speaker('library')).sessions;
  assert.equal(current.status, 'submitted');
  await speaker('library', { action: 'talk', title: current.title, details: current.details, track: current.track });
  const [talk] = (await speaker('library')).talks;
  assert.deepEqual((await owner('library')).talks, []);
  assert.deepEqual((await speaker('workspace?slug=' + slug)).cfp.talks, [talk]);
  await owner('library', { action: 'deleteTalk', ...talk }, 409);
  await speaker('library', { action: 'talk', ...talk, title: 'Edited' });
  await speaker('library', { action: 'deleteTalk', ...talk }, 409);
  const now = await speaker('library');
  assert.equal(now.sessions[0].title, current.title);
  assert.equal(now.talks[0].title, 'Edited');
  await speaker('library', { action: 'deleteTalk', ...now.talks[0] });
  assert.deepEqual((await speaker('library')).talks, []);
  await owner('event', { slug, event: { ...event, sections: { speaker: { enabled: false } } } });
  assert.deepEqual((await speaker('library')).open, []);
});

test('revocable personal calendars only include confirmed, scheduled talks, with stable IDs and UTF-8 safe escaping', async () => {
  const { owner, speaker, guest } = await fixture();
  const title = 'Bienvenue, Ottawa; ' + '⚡'.repeat(38);
  const { id } = await speaker('apply', { ...proposal, title });
  const approved = await owner('review', { slug, id, status: 'approved', notes: 'Secret' });
  const slot = { slug, id, action: 'scheduleSpeaker', date: event.startDate, start: '11:00', end: '11:45', room: 'Main, Hall' };
  const scheduled = await owner('participant', { ...slot, version: approved.version });
  await speaker('library', { action: 'subscribe' });
  const { subscription } = await speaker('library');
  const url = 'sessions.ics?key=' + subscription.key;
  assert.doesNotMatch(await guest(url), /VEVENT/);
  const confirmed = await speaker('participant', { slug, id, action: 'confirmSpeaker', version: scheduled.version,
    name: 'Miriam', bio: 'Bio', consent: true, slidesUrl: 'https://example.org/secret-slides' });
  const calendar = await guest(url);
  assert.ok(calendar.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  const unfolded = calendar.replaceAll('\r\n ', '');
  assert.match(unfolded, /DTSTART:20280803T150000Z/);
  assert.ok(unfolded.includes('SUMMARY:Bienvenue\\, Ottawa\\; ' + '⚡'.repeat(38)));
  assert.doesNotMatch(unfolded, /miriam@|secret|Practical/i);
  const changed = await owner('participant', { ...slot, version: confirmed.version, start: '11:15' });
  const updated = (await guest(url)).replaceAll('\r\n ', '');
  assert.equal(updated.match(/UID:(.+)/)[1], unfolded.match(/UID:(.+)/)[1]);
  assert.match(updated, /DTSTART:20280803T151500Z/);
  await speaker('participant', { slug, id, action: 'withdrawSpeaker', version: changed.version, confirm: true });
  assert.doesNotMatch(await guest(url), /VEVENT/);
  await speaker('library', { action: 'subscribe', version: subscription.version });
  await guest(url, undefined, 404);
  const renewed = (await speaker('library')).subscription;
  await speaker('library', { action: 'revoke', version: renewed.version });
  await guest('sessions.ics?key=' + renewed.key, undefined, 404);
  assert.equal((await speaker('library')).subscription, null);
});
