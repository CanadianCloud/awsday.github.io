import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { createDigests } from '../platform/digest.mjs';
import { eventKey } from '../platform/editions.mjs';
import { createMemoryStore } from '../platform/storage.mjs';

const member = 'sam@people.awstest';
const co = 'lee@people.awstest';
const lead = 'organizer@people.awstest';
const minute = 60_000;

async function fixture() {
  const store = createMemoryStore();
  const sent = [];
  const mailer = { async send(message) { sent.push(message); } };
  let at = Date.parse('2027-06-14T13:00:00Z'); // 23:00 in Brisbane.
  const digest = createDigests({
    store, mailer, now: () => new Date(at),
    portalUrl: (slug, role) => 'https://awsday.org/organize/?city=' + slug + '&role=' + role,
  });
  async function create(slug, edition = 'initial') {
    const city = { slug, name: slug, status: 'approved', version: randomUUID(), edition };
    await store.write({ pk: 'CITIES', sk: slug, item: city }, { pk: eventKey(city), sk: 'EVENT',
      item: { version: randomUUID(), event: { title: 'AWS Day', timezone: 'Australia/Brisbane' } } });
    return city;
  }
  async function join(city, role, email = member, fields = {}) {
    const id = hash(email) + '#' + hash(role + (fields.title || ''));
    const row = { role, email, id, status: 'approved', ...fields, version: randomUUID() };
    await store.write({ pk: eventKey(city), sk: 'APPLICATION#' + id, item: row });
    return row;
  }
  return { store, sent, mailer, digest, create, join, advance: minutes => { at += minutes * minute; } };
}

test('one daily email combines roles and proposals, isolates cities, and respects local midnight', async () => {
  const { store, sent, digest, create, join, advance } = await fixture();
  const a = await create('brisbane');
  const b = await create('sydney');
  const volunteer = await join(a, 'volunteer');
  const sponsor = await join(a, 'sponsor', member, { sponsorship: { amount: '1234.56' } });
  await join(a, 'speaker', member, { title: 'First' });
  await join(a, 'speaker', member, { title: 'Second' });
  const other = await join(b, 'speaker');
  await store.write(digest.application(a, volunteer), digest.application(a, sponsor),
    digest.group(a, 'speaker', 'announcement'), digest.application(b, other));
  advance(9);
  assert.equal((await digest.flush()).sent, 0);
  advance(1);
  await Promise.all([digest.flush(), digest.flush()]);
  assert.equal(sent.length, 2);
  const local = sent.find(item => item.from === 'brisbane@awsday.org');
  assert.equal(local.to, member);
  assert.doesNotMatch(local.body, /sydney|1234\.56|First|Second/);
  for (const role of ['volunteer', 'speaker', 'sponsor']) {
    assert.equal(local.body.split('city=brisbane&role=' + role).length, 2);
  }
  assert.doesNotMatch(sent.find(item => item.from === 'sydney@awsday.org').body, /brisbane|volunteer|sponsor/);
  await store.write(digest.application(a, volunteer));
  advance(49);
  assert.equal((await digest.flush()).sent, 0);
  advance(1);
  assert.equal((await digest.flush()).sent, 1);
  assert.equal(sent.length, 3);
  assert.doesNotMatch(sent[2].body, /sponsor|speaker/);
  assert.equal((await digest.flush()).sent, 0);
});

test('only participant-facing edits create updates and private conversations exclude co-speakers', async () => {
  const { store, sent, digest, create, join, advance } = await fixture();
  const city = await create('brisbane');
  const talk = await join(city, 'speaker', member, {
    status: 'submitted', coSpeakers: [{ email: co, acceptedAt: '2027-06-14' }, { email: 'other@people.awstest' }],
  });
  const updates = (fields, actor = lead, explicit = false) =>
    digest.updates(city, talk, { ...talk, ...fields }, actor, explicit);
  assert.deepEqual(updates({ notes: 'hidden', score: 4, comments: [{}], ratings: [{}], tags: ['private'] }), []);
  assert.deepEqual(updates({ spam: true, status: 'declined' }), []);
  assert.deepEqual(updates({ title: 'Updated by applicant' }, member).map(row => row.item.target), [hash(co)]);
  assert.deepEqual(updates({ status: 'approved' }, lead, true).map(row => row.item.target), [hash(co)]);
  assert.equal(updates({ status: 'approved' }).length, 2);
  assert.deepEqual(updates({ feedback: 'for primary' }).map(row => row.item.target), [hash(member)]);
  await store.write(digest.application(city, talk), digest.group(city, 'speaker', 'announcement'));
  advance(10);
  await digest.flush();
  assert.deepEqual(sent.map(m => m.to), [member]);
  const approved = await join(city, 'speaker', member, { coSpeakers: talk.coSpeakers });
  await store.write(...digest.updates(city, talk, approved, lead));
  advance(50);
  await digest.flush();
  assert.deepEqual(sent.slice(1).map(m => m.to).sort(), [co, member].sort());
});

test('assignment, payment, published event logistics and private instructions trigger updates without draft leakage', async () => {
  const { digest, create, join } = await fixture();
  const city = await create('brisbane');
  const row = await join(city, 'volunteer');
  const sponsor = await join(city, 'sponsor');
  const assignment = { duty: 'Doors', instructions: 'Private' };
  assert.equal(digest.updates(city, row, { ...row, assignment }, lead).length, 1);
  assert.equal(digest.updates(city, { ...row, assignment }, row, lead).length, 1);
  assert.equal(digest.updates(city, sponsor, { ...sponsor, sponsorship: { paid: true } }, lead).length, 1);
  assert.equal(digest.updates(city, sponsor, { ...sponsor, agreementDraft: {} }, lead).length, 0);
  assert.equal(digest.updates(city, sponsor, { ...sponsor, agreements: [{}] }, lead).length, 1);
  assert.deepEqual(digest.settings(city, {}, { venue: 'Draft' }), []);
  assert.equal(digest.settings(city, {}, { published: true, venue: 'New' }).length, 3);
  const changed = digest.settings(city, {}, { roleInfo: { volunteer: { instructions: assignment.instructions } } });
  assert.deepEqual(changed.map(row => row.item.role), ['volunteer']);
  assert.doesNotMatch(JSON.stringify(changed), /Private/);
});

test('withdrawal, spam, synthetic mail, revoked access, and archived editions cannot receive group notifications', async () => {
  const { store, sent, digest, create, join, advance } = await fixture();
  const city = await create('brisbane');
  await join(city, 'speaker', member, { coSpeakers: [{ email: co, acceptedAt: '2027-06-14' }] });
  for (const email of ['test@example.com', 'user@mail.example.org', 'nobody@local.invalid', 'fake@dummy.test',
    'success@simulator.amazonses.com', 'invalid']) await join(city, 'speaker', email);
  await join(city, 'speaker', 'spam@people.awstest', { spam: true });
  await join(city, 'speaker', 'demo@people.awstest', { demo: true });
  await join(city, 'speaker', 'withdrawn@people.awstest', { withdrawnAt: '2027-06-14' });
  await store.write(digest.group(city, 'speaker', 'announcement'));
  await digest.flush();
  await join(city, 'speaker', member, { status: 'declined' });
  advance(10);
  await digest.flush();
  assert.deepEqual(sent, []);
  const volunteer = await join(city, 'volunteer');
  await store.write(digest.application(city, volunteer), digest.group(city, 'volunteer', 'instructions'));
  const next = await create(city.slug, '2028');
  await join(next, 'volunteer');
  advance(10);
  await digest.flush();
  assert.deepEqual(sent, []);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
  assert.deepEqual(await store.list('PORTAL_DIGEST_GROUPS'), []);
});

test('an ambiguous handoff blocks same-day retries but leaves the next-day notice pending', async () => {
  const { store, sent, mailer, digest, create, join, advance } = await fixture();
  const city = await create('brisbane');
  const row = await join(city, 'volunteer');
  await store.write(digest.application(city, row));
  const send = mailer.send;
  mailer.send = async message => { sent.push(message); throw new Error('Timed out'); };
  advance(11);
  assert.equal((await digest.flush()).failed, 1);
  await digest.flush();
  assert.equal(sent.length, 1);
  mailer.send = send;
  advance(60);
  assert.equal((await digest.flush()).sent, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('large group fan-out is resumable and a failed explicit announcement reaches only its failed addresses', async () => {
  const { store, sent, digest, create, join, advance } = await fixture();
  const city = await create('brisbane');
  for (let i = 0; i < 102; ++i) await join(city, 'sponsor', 'recipient' + i + '@people.awstest');
  await store.write(digest.group(city, 'sponsor', 'announcement'));
  advance(10);
  assert.equal((await digest.flush({ deadline: 1 })).sent, 0);
  for (const count of [50, 50, 2]) assert.equal((await digest.flush()).sent, count);
  assert.equal(new Set(sent.map(message => message.to)).size, 102);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
  await store.write(digest.group(city, 'sponsor', 'announcement', ['recipient42@people.awstest']));
  advance(60);
  assert.equal((await digest.flush()).sent, 1);
  assert.equal(sent.at(-1).to, 'recipient42@people.awstest');
});
