import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { createDigests } from '../platform/digest.mjs';
import { eventKey } from '../platform/editions.mjs';
import { createService } from '../platform/service.mjs';
import { createMemoryStore, WriteConflict } from '../platform/storage.mjs';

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
  return { store, sent, mailer, digest, create, join, now: () => new Date(at), advance: minutes => { at += minutes * minute; } };
}

test('one summary per event after local midnight combines multiple roles, proposals and late replies', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const a = await create('brisbane');
  const b = await create('sydney');
  const volunteer = await join(a, 'volunteer');
  const sponsor = await join(a, 'sponsor', member, { sponsorship: { amount: '1234.56' } });
  const first = await join(a, 'speaker', member, { title: 'First' });
  const second = await join(a, 'speaker', member, { title: 'Second' });
  const other = await join(b, 'speaker');
  const reply = (row, city = a) => digest.chat(city, row, now().toISOString());
  await store.write(reply(volunteer), reply(sponsor), reply(first), reply(second), reply(other, b));
  advance(59);
  assert.equal((await digest.flush()).sent, 0, 'No early sends or individual message emails');
  await store.write(reply(first));
  advance(1);
  await store.write(reply(volunteer)); // 00:00 belongs in the next summary.
  await Promise.all([digest.flush(), digest.flush()]);
  assert.equal(sent.length, 2);
  const local = sent.find(item => item.from === 'brisbane@awsday.org');
  assert.equal(local.to, member);
  assert.match(local.subject, /Daily chat summary/);
  assert.match(local.body, /Speaker · 3 new messages in 2 chats/);
  assert.match(local.body, /Sponsor · 1 new message\n/);
  assert.match(local.body, /Volunteer · 1 new message\n/);
  assert.match(local.body, /11:59/);
  assert.doesNotMatch(local.body, /sydney|1234\.56|First|Second|mailbox|@people/);
  for (const role of ['volunteer', 'speaker', 'sponsor']) {
    assert.equal(local.body.split('city=brisbane&role=' + role + '#chat').length, 2);
  }
  assert.doesNotMatch(sent.find(item => item.from === 'sydney@awsday.org').body, /brisbane|volunteer|sponsor/);
  advance(1439);
  assert.equal((await digest.flush()).sent, 0);
  advance(1);
  assert.equal((await digest.flush()).sent, 1);
  assert.doesNotMatch(sent.at(-1).body, /sponsor|speaker/);
  advance(1440);
  assert.equal((await digest.flush()).sent, 0, 'No summary after a quiet day');
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('only the current applicant receives private chat counts, even before approval', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const talk = await join(city, 'speaker', member, {
    status: 'submitted', coSpeakers: [{ email: co, acceptedAt: '2027-06-14' }, { email: 'other@people.awstest' }],
  });
  const reply = digest.chat(city, talk, now().toISOString());
  assert.doesNotMatch(JSON.stringify(reply), /@people|coSpeakers/);
  await store.write(reply);
  advance(60);
  await digest.flush();
  assert.deepEqual(sent.map(m => m.to), [member]);
  await store.write(digest.chat(city, talk, now().toISOString()));
  await join(city, 'speaker', member, { email: 'different@people.awstest' });
  advance(1440);
  await digest.flush();
  assert.equal(sent.length, 1, 'A changed email cannot inherit the old chat');
});

test('legacy portal markers and time changes cannot send a summary on a quiet day', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const talk = await join(city, 'speaker');
  const legacy = ['instructions', 'announcement', 'alert', 'followup', 'application', 'session'].map(kind => {
    const marker = digest.chat(city, talk, now().toISOString());
    marker.item.kind = kind;
    if (!['application', 'session'].includes(kind)) marker.pk = 'PORTAL_DIGEST_GROUPS';
    return marker;
  });
  await store.write(...legacy, digest.schedule(city, talk));
  advance(60);
  await digest.flush();
  assert.deepEqual(sent, []);
  assert.deepEqual(await store.list('PORTAL_DIGEST_GROUPS'), []);
  advance(7 * 1440);
  await digest.flush();
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
  assert.deepEqual(sent, []);
});

test('withdrawal, spam, synthetic addresses, expired markers and archived editions cannot receive chat summaries', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const queue = async row => store.write(digest.chat(city, row, now().toISOString()));
  for (const email of ['test@example.com', 'user@mail.example.org', 'nobody@local.invalid', 'fake@dummy.test',
    'success@simulator.amazonses.com', 'invalid']) await queue(await join(city, 'speaker', email));
  await queue(await join(city, 'speaker', 'spam@people.awstest', { spam: true }));
  await queue(await join(city, 'speaker', 'demo@people.awstest', { demo: true }));
  await queue(await join(city, 'speaker', member));
  await join(city, 'speaker', member, { withdrawnAt: '2027-06-14' });
  advance(60);
  await digest.flush();
  assert.deepEqual(sent, []);
  const volunteer = await join(city, 'volunteer');
  await queue(volunteer);
  const next = await create(city.slug, '2028');
  await join(next, 'volunteer');
  advance(1440);
  await digest.flush();
  assert.deepEqual(sent, []);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
  await store.write(digest.chat(next, volunteer, now().toISOString()));
  advance(7 * 1440);
  await digest.flush();
  assert.deepEqual(sent, []);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('an ambiguous handoff blocks same-day retries but leaves the next-day notice pending', async () => {
  const { store, sent, mailer, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const row = await join(city, 'volunteer');
  await store.write(digest.chat(city, row, now().toISOString()));
  const send = mailer.send;
  mailer.send = async message => { sent.push(message); throw new Error('Timed out'); };
  advance(60);
  assert.equal((await digest.flush()).failed, 1);
  await digest.flush();
  assert.equal(sent.length, 1);
  mailer.send = send;
  advance(1440);
  assert.equal((await digest.flush()).sent, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('long conversations and large queues resume across worker limits without duplicate recipients', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const volunteer = await join(city, 'volunteer');
  for (let i = 0; i < 102; ++i) {
    const row = await join(city, 'sponsor', 'recipient' + i + '@people.awstest');
    await store.write(digest.chat(city, row, now().toISOString()), digest.chat(city, volunteer, now().toISOString()));
  }
  advance(60);
  assert.equal((await digest.flush({ deadline: 1 })).sent, 0);
  for (const count of [50, 50, 3]) assert.equal((await digest.flush()).sent, count);
  assert.equal(new Set(sent.map(message => message.to)).size, 103);
  assert.match(sent.find(message => message.to === member).body, /Volunteer · 102 new messages/);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('a worker interruption after delivery cannot turn a long chat into a second summary', async () => {
  const { store, sent, digest, create, join, advance, now } = await fixture();
  const city = await create('brisbane');
  const write = store.write;
  let interrupt = true;
  store.write = async (...ops) => {
    assert.ok(ops.length <= 100);
    if (interrupt && sent.length && ops.every(op => op.pk === 'PORTAL_DIGEST_PENDING' && !op.item)) {
      interrupt = false;
      throw new WriteConflict();
    }
    return write(...ops);
  };
  for (let i = 0; i < 102; ++i) {
    const row = await join(city, 'speaker', member, { title: 'Proposal ' + i });
    await store.write(digest.chat(city, row, now().toISOString()));
  }
  advance(60);
  await digest.flush();
  assert.equal(interrupt, false);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /102 new messages in 102 chats/);
  advance(1440);
  await digest.flush();
  assert.equal(sent.length, 1);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

async function inboundFixture() {
  const { store, sent, mailer, create, join, now, advance } = await fixture();
  const service = createService({
    store, mailer, now, loginSecret: 'digest-test-only-more-than-thirty-two-characters',
    masterAdminEmail: 'global@people.awstest',
  });
  const city = { ...await create('brisbane'), email: lead, ownerEmail: lead };
  await store.write({ pk: 'CITIES', sk: city.slug, item: city });
  async function grant(email, permissions, slug = city.slug) {
    await store.write({ pk: 'CITY#' + slug, sk: 'TEAM#' + hash(email),
      item: permissions ? { email, role: 'organizer', permissions, version: randomUUID() } : undefined });
  }
  const receive = (id, fields) => service.mailbox.receive({
    slug: city.slug, from: 'private-sender@people.awstest', messageId: id + '@inbound.awstest',
    subject: 'Confidential subject', body: 'Secret contract terms', ...fields,
  });
  const flush = () => service.digest.flush();
  return { store, sent, city, grant, receive, flush, service, join, advance, now };
}

test('incoming mail combines with completed chat days once per local day, even for concurrent SES redelivery and workers', async () => {
  const { store, sent, city, grant, receive, flush, service, join, advance, now } = await inboundFixture();
  await grant(member, ['communications']);
  const volunteer = await join(city, 'volunteer', lead);
  const sponsor = await join(city, 'sponsor', member);
  await store.write(service.digest.chat(city, volunteer, now().toISOString()), service.digest.chat(city, sponsor, now().toISOString()));
  advance(60);
  const copies = await Promise.all([receive('first'), receive('first')]);
  assert.equal(copies[0].id, copies[1].id);
  assert.equal(copies.filter(entry => entry.duplicate).length, 1);
  advance(5); // A mailbox tick must never include replies from the day in progress.
  await Promise.all([flush(), flush()]);
  assert.deepEqual(sent.map(m => m.to).sort(), [lead, member].sort());
  for (const mail of sent) {
    assert.equal(mail.from, 'brisbane@awsday.org');
    assert.match(mail.body, /mail/i);
    assert.equal(mail.body.split('https://awsday.org/organize/?city=brisbane&tab=mailbox').length, 2);
    assert.match(mail.body, mail.to === lead ? /&role=volunteer/ : /&role=sponsor/);
    assert.doesNotMatch(mail.body, mail.to === lead ? /&role=sponsor/ : /&role=volunteer/);
    assert.doesNotMatch(JSON.stringify(mail), /private-sender|Confidential subject|Secret contract terms|inbound\.awstest/i);
  }
  await receive('second', { inReplyTo: 'first@inbound.awstest' });
  advance(1434);
  await flush();
  assert.equal(sent.length, 2);
  advance(1); // Midnight in Brisbane.
  await Promise.all([flush(), flush()]);
  assert.deepEqual(sent.slice(2).map(m => m.to).sort(), [lead, member].sort());
  assert.ok(sent.slice(2).every(m => m.body.includes('&tab=mailbox') && !m.body.includes('&role=')));
  assert.equal((await receive('second')).duplicate, true);
  advance(24 * 60);
  await flush();
  assert.equal(sent.length, 4, 'A later SES redelivery never creates another notification');
});

test('mail notifications exclude sibling committees, limited roles and revoked recipients at dispatch', async () => {
  const { city, grant, store, receive, sent, flush, advance } = await inboundFixture();
  await store.write({ pk: 'CITIES', sk: 'sydney', item: {
    ...city, slug: 'sydney', ownerEmail: 'sydney-owner@people.awstest', version: randomUUID(),
  } });
  await grant('sydney-mail@people.awstest', ['communications'], 'sydney');
  // City inboxes must never set off a chain of committee alerts.
  await grant('sydney@awsday.org', ['communications']);
  await grant('brisbane@awsday.org', ['communications']);
  await grant('speaker-only@people.awstest', ['speaker']);
  await grant('reader@people.awstest', ['reader']);
  await grant(member, ['communications']);
  await grant(co, ['speaker', 'communications']);
  await receive('revocation');
  await grant(member, null);
  await grant(co, ['speaker']);
  advance(10);
  await flush();
  assert.deepEqual(sent.map(mail => mail.to), [lead]);
  assert.match(sent[0].body, /city=brisbane&tab=mailbox/);
  assert.doesNotMatch(sent[0].body, /sydney/);
});

test('a rollover suppresses pending mail alerts and late replies to archived conversations', async () => {
  const { store, sent, city, grant, receive, flush, advance } = await inboundFixture();
  await grant(member, ['communications']);
  const first = await receive('old-edition');
  await store.write(
    { pk: 'CITIES', sk: city.slug, item: { ...city, edition: '2028', version: randomUUID() } },
    { pk: eventKey(city), sk: 'ARCHIVE#2027', item: { edition: 'initial', year: '2027' } },
    { pk: eventKey(city, '2028'), sk: 'EVENT', item: { version: randomUUID(), event: { timezone: 'Australia/Brisbane' } } },
  );
  const late = await receive('late-reply', { inReplyTo: '<old-edition@inbound.awstest>' });
  assert.equal(late.id, first.id);
  advance(15);
  await flush();
  assert.deepEqual(sent, []);
  await receive('new-edition');
  advance(15);
  await flush();
  assert.deepEqual(sent.map(mail => mail.to).sort(), [lead, member].sort());
});

test('cities without an EVENT record deliver inbound alerts and reset the daily cap at UTC midnight', async () => {
  const { store, city, sent, receive, flush, advance } = await inboundFixture();
  await store.write({ pk: eventKey(city), sk: 'EVENT' });
  await receive('new-city');
  advance(10);
  await flush();
  assert.deepEqual(sent.map(mail => mail.to), [lead]);
  await receive('same-day');
  advance(10 * 60 + 49); // 23:59 UTC
  await flush();
  assert.equal(sent.length, 1);
  advance(1);
  await flush();
  assert.deepEqual(sent.map(mail => mail.to), [lead, lead]);
  assert.ok(sent.every(mail => mail.body.includes('city=brisbane&tab=mailbox')));
});
