import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryStore, createService } from '../platform/service.mjs';
import { proposalCsv } from '../public/organize/speakers.js';

const origin = 'https://awsday.org';
const slug = 'london';
const workspace = 'workspace?slug=' + slug;
const event = {
  title: 'London', startDate: '2027-03-28', endDate: '2027-03-29', timezone: 'Europe/London',
  applicationOpen: { speaker: true }, published: true,
};
const proposal = {
  slug, role: 'speaker', title: 'AWS and community', name: 'Robin', track: 'Open source', details: 'Internal abstract',
};
const slot = { action: 'scheduleSpeaker', date: event.startDate, room: 'Green Hall', start: '10:00', end: '11:00' };
const confirm = {
  action: 'confirmSpeaker', name: 'Robin Fox', title: 'Engineer', photoUrl: 'https://example.com/photo.jpg',
  bio: 'Speaker bio', consent: true, slidesUrl: 'https://example.com/private-deck', demoUrl: 'https://example.com/private-demo',
  needs: 'Private requirements',
};
const vote = { action: 'rateSpeaker', rating: 5, comment: 'My private notes' };

async function setup() {
  const store = createMemoryStore();
  const mail = [];
  const service = createService({
    store, mailer: { async send(message) { mail.push(message); } },
    masterAdminEmail: 'master@example.com', loginSecret: 'long-login-secret-for-speaker-integration-tests',
  });
  async function signIn(email) {
    let cookie;
    async function api(path, body, expected = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    }
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await signIn('owner@example.com');
  const manager = await signIn('speaker-lead@example.com');
  const speaker = await signIn('speaker@example.com');
  const other = await signIn('other@example.com');
  await service.registerApprovedCity({
    id: 'london-2027', citySlug: slug, cityName: 'London', email: 'owner@example.com', createdAt: new Date().toISOString(),
  });
  await owner('event', { slug, event });
  await owner('team', { slug, email: 'speaker-lead@example.com', action: 'add', permissions: ['speaker'] });
  async function submit(actor, title = proposal.title, name = proposal.name) {
    const application = await actor('apply', { ...proposal, title, name });
    return owner('review', { slug, id: application.id, status: 'approved' });
  }
  const page = async () => (await service.getPublicEvent(slug)).event;
  return { store, owner, manager, speaker, other, page, submit };
}

const edit = (actor, { id, version }, action, expected) => actor('participant', { slug, id, version, ...action }, expected);

test('speaker confirmation publishes safe fields and synchronizes edits, rescheduling, withdrawal and reapproval', async () => {
  const { speaker, manager, page, submit, owner } = await setup();
  const invitation = await submit(speaker, 'T'.repeat(180));
  const reserved = await edit(manager, invitation, slot);
  assert.deepEqual((await page()).schedule, []);
  assert.deepEqual((await page()).speakers, []);
  await edit(speaker, invitation, confirm, 409);
  const accepted = await edit(speaker, reserved, confirm);
  const live = await page();
  assert.equal(live.speakers[0].name, confirm.name);
  assert.equal(live.schedule[0].speaker, confirm.name);
  assert.equal(live.schedule[0].track, 'Open source · Green Hall');
  assert.equal(live.schedule[0].title.length, 180);
  assert.doesNotMatch(JSON.stringify(live), /private|@example|internal abstract/i);
  assert.equal((await manager(workspace)).applications[0].materials.slidesUrl, confirm.slidesUrl);
  const moved = await edit(manager, accepted, { ...slot, room: 'Room 2', start: '09:15' });
  assert.equal((await page()).schedule.length, 1);
  assert.equal((await page()).schedule[0].start, '09:15');
  const changed = await edit(speaker, moved, { ...confirm, bio: 'New biography' });
  assert.equal((await page()).speakers[0].bio, 'New biography');
  const withdrawn = await edit(speaker, changed, { action: 'withdrawSpeaker', confirm: true });
  assert.equal(withdrawn.slot, undefined);
  assert.deepEqual((await page()).speakers, []);
  assert.deepEqual((await page()).schedule, []);
  await edit(manager, withdrawn, slot, 409);
  const back = await edit(speaker, withdrawn, confirm);
  assert.equal((await page()).speakers.length, 1);
  assert.deepEqual((await page()).schedule, []);
  await edit(manager, back, slot);
  await owner('review', { slug, id: back.id, status: 'declined' });
  const reapproved = await manager('review', { slug, id: back.id, status: 'approved' });
  assert.equal(reapproved.confirmedAt, undefined);
  assert.equal(reapproved.slot, undefined);
  assert.deepEqual((await page()).speakers, []);
  assert.deepEqual((await page()).schedule, []);
});

test('only an approved speaker can confirm with consent and valid public and private links', async () => {
  const { owner, speaker, manager, other } = await setup();
  const draft = await speaker('apply', proposal);
  await edit(speaker, draft, confirm, 409);
  await edit(manager, draft, slot, 409);
  const accepted = await owner('review', { slug, id: draft.id, status: 'approved' });
  await edit(other, accepted, confirm, 403);
  await edit(manager, accepted, confirm, 403);
  await edit(speaker, accepted, slot, 403);
  await edit(speaker, accepted, { action: 'withdrawSpeaker' }, 400);
  for (const invalid of [
    { consent: false }, { name: '  ' }, { bio: '' }, { photoUrl: 'http://example.com/image' },
    { slidesUrl: 'javascript:alert(1)' }, { demoUrl: 'https://name:password@example.org/' },
  ]) await edit(speaker, accepted, { ...confirm, ...invalid }, 400);
  await owner('team', { slug, action: 'add', email: 'speaker@example.com', permissions: ['speaker'] });
  await edit(speaker, accepted, vote, 403);
  await edit(speaker, accepted, slot, 403);
  await speaker('review', { slug, id: draft.id, status: 'declined' }, 403);
});

test('private independent ratings replace one vote without changing the shared score', async () => {
  const { owner, manager, speaker } = await setup();
  const draft = await speaker('apply', proposal);
  await edit(manager, draft, { ...vote, rating: 6 }, 400);
  await edit(manager, draft, { ...vote, rating: '4' }, 400);
  const first = await edit(manager, draft, vote);
  const second = await edit(owner, first, { ...vote, rating: 0, comment: 'Owner only' });
  assert.equal(second.ratingCount, 2);
  assert.equal(second.averageRating, 2.5);
  assert.doesNotMatch(JSON.stringify(second), /My private notes/);
  const updated = await edit(manager, second, { ...vote, rating: 3 });
  assert.equal(updated.ratingCount, 2);
  assert.equal(updated.averageRating, 1.5);
  assert.equal(updated.myRating.comment, vote.comment);
  assert.doesNotMatch(JSON.stringify(updated), /Owner only/);
  const decided = await manager('review', { slug, id: draft.id, status: 'shortlisted', score: 4 });
  assert.equal(decided.averageRating, 1.5);
  assert.equal(decided.score, 4);
  assert.doesNotMatch(JSON.stringify(await speaker(workspace)), /rating|score|private notes|owner only/i);
});

test('slot checks cover event dates, DST gaps, speaker and room clashes, manual edits and adjacent sessions', async () => {
  const { owner, manager, speaker, other, submit } = await setup();
  const one = await submit(speaker);
  const two = await submit(speaker, 'Second proposal');
  const three = await submit(other, 'Another proposal', 'Lee');
  for (const invalid of [
    { room: '' }, { room: 'Bad\nLabel' }, { start: '01:15' }, { start: '11:00' }, { end: '24:00' },
  ]) await edit(manager, one, { ...slot, ...invalid }, 400);
  await edit(manager, one, { ...slot, date: '2027-03-30' }, 409);
  const first = await edit(manager, one, slot);
  await edit(manager, two, { ...slot, room: 'Other room' }, 409);
  await edit(manager, three, { ...slot, room: ' green   hall ', start: '10:30' }, 409);
  await owner('event', { slug, event: { ...event, startDate: event.endDate } }, 409);
  const clash = { title: 'Opening', track: slot.room, start: '10:15' };
  await owner('event', { slug, event: { ...event, schedule: [clash] } }, 409);
  await owner('event', { slug, event: { ...event, schedule: [{ ...clash, track: '', speaker: 'Robin' }] } }, 409);
  await edit(manager, two, { ...slot, start: '11:00', end: '11:30' });
  await edit(manager, first, { action: 'clearSpeakerSlot' });
  await edit(manager, three, slot);
});

test('competing committee bookings cannot commit overlapping reservations', async () => {
  const { owner, manager, speaker, other, store, submit } = await setup();
  const first = await submit(speaker);
  const second = await submit(other, 'Another proposal', 'Lee');
  const original = store.write;
  store.write = async (...writes) => {
    if (writes.some(write => write.sk === 'PROGRAM')) {
      store.write = original;
      await edit(owner, second, slot);
    }
    await original(...writes);
  };
  await edit(manager, first, slot, 409);
  const view = await owner(workspace);
  assert.deepEqual(view.applications.filter(record => record.slot).map(record => record.id), [second.id]);
});

test('automatic entries respect section controls and frozen editions without duplicating manual content', async () => {
  const { owner, manager, speaker, page, submit } = await setup();
  const hidden = {
    ...event, schedule: [{ title: 'Welcome', start: '08:00' }],
    sections: { schedule: { enabled: false }, speakers: { enabled: false } },
  };
  await owner('event', { slug, event: hidden });
  const talk = await submit(speaker);
  const accepted = await edit(speaker, talk, confirm);
  const scheduled = await edit(manager, accepted, slot);
  assert.deepEqual((await page()).schedule, []);
  assert.deepEqual((await page()).speakers, []);
  const editor = (await owner(workspace)).event;
  assert.equal(editor.schedule.length, 1);
  assert.deepEqual(editor.speakers, []);
  await owner('event', { slug, event: { ...editor, sections: {} } });
  assert.deepEqual((await page()).schedule.map(item => item.title), ['Welcome', proposal.title]);
  assert.equal((await page()).speakers.length, 1);
  const { revision, edition } = await owner(workspace);
  await owner('edition', { slug, revision, edition, year: '2027', nextYear: '2028' });
  await edit(manager, scheduled, slot, 409);
  assert.deepEqual((await owner(workspace)).applications, []);
  const archive = await owner('city?slug=' + slug + '&year=2027');
  assert.deepEqual(archive.event.schedule.map(item => item.title), ['Welcome', proposal.title]);
  assert.equal(archive.event.speakers[0].bio, confirm.bio);
  assert.doesNotMatch(JSON.stringify(archive), /private|@example|internal abstract/i);
});

test('proposal CSV escapes spreadsheet formulas and excludes private fields', () => {
  const csv = proposalCsv([{
    ...proposal, title: '=HYPERLINK("spreadsheet")', name: '\t+cell', materials: { needs: 'Private' }, ...vote,
  }]);
  assert.ok(csv.includes("'=HYPERLINK("));
  assert.ok(csv.includes("' +cell"));
  assert.doesNotMatch(csv, /private|internal abstract/i);
});
