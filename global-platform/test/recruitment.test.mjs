import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { cityKey } from '../platform/editions.mjs';
import { validateEvent } from '../platform/event.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const slug = 'brisbane';
const pk = cityKey(slug);
const ownerEmail = 'owner@example.org';
const applicantEmail = 'applicant@example.org';
const limitedEmail = 'lead@example.org';
const scope = { slug, role: 'sponsor', edition: 'initial' };
const list = { ...scope, action: 'list' };
const invite = card => ({ ...scope, action: 'invite', id: card.id });
const any = [{ type: 'any' }];
const profile = { action: 'save', role: 'sponsor', email: applicantEmail, name: 'José Lee', title: 'Cloud Team',
  details: 'Interested in a booth', locations: [{ type: 'region', id: 'asia-pacific' }], consent: true };

async function fixture() {
  const store = createMemoryStore();
  // DynamoDB rejects a transaction that addresses the same item twice.
  const write = store.write;
  store.write = (...changes) => {
    assert.equal(new Set(changes.map(row => JSON.stringify([row.pk, row.sk]))).size, changes.length);
    return write(...changes);
  };
  let time = '2027-01-01T00:00Z';
  const mail = [];
  const mailer = { async send(message) { mail.push(message); } };
  const service = createService({ store, mailer, now: () => new Date(time), loginSecret: 'invitation-tests-have-a-private-local-secret' });
  const city = { slug, status: 'approved', email: ownerEmail, name: 'Brisbane', country: 'Australia', version: randomUUID() };
  const teamKey = 'TEAM#' + hash(limitedEmail);
  await store.write({ pk: 'CITIES', sk: slug, item: city }, { pk, sk: teamKey, item: {
    email: limitedEmail, role: 'organizer', permissions: ['sponsor'], version: randomUUID(),
  } });
  async function publish(extra = {}) {
    const event = validateEvent({ title: 'AWS Day Brisbane', published: true, startDate: '2027-04-18',
      timezone: 'Australia/Brisbane', applicationOpen: {}, ...extra });
    await store.write({ pk, sk: 'EVENT', item: { event, version: randomUUID() } },
      { pk, sk: 'PUBLIC_EVENT', item: { event, version: randomUUID() } });
  }
  await publish();
  async function signedIn(email) {
    let cookie;
    async function api(path, body, expected = 200) {
      const origin = 'https://awsday.org';
      const response = await service.handle(new Request(origin + '/api/' + path, {
        headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      }));
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.ok([expected].flat().includes(response.status), path + ' ' + response.status + ' ' + (error || 'succeeded'));
      return data;
    }
    if (email) {
      await api('login', { email });
      await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    }
    return api;
  }
  const owner = await signedIn(ownerEmail);
  const lead = await signedIn(limitedEmail);
  const guest = await signedIn();
  const applicant = await signedIn(applicantEmail);
  const other = await signedIn('someone@example.org');
  await applicant('general', profile);
  const card = (await owner('recruitment', list)).items[0];
  const waiting = async () => (await applicant('me')).invitations || [];
  return { store, city, mail, mailer, publish, owner, lead, guest, applicant, other, card, waiting, teamKey,
    advance(value) { time = value; } };
}

test('directory restricts location and committee role, including search and direct invitations', async () => {
  const { guest, applicant, owner, lead, store, card } = await fixture();
  await guest('recruitment', list, 401);
  await applicant('recruitment', list, 403);
  await lead('recruitment', { ...list, role: 'speaker' }, 403);
  await lead('recruitment', { ...invite(card), role: 'volunteer' }, 403);
  await owner('recruitment', { ...list, year: '2026' }, 409);
  await owner('recruitment', { ...invite(card), edition: '2028' }, 409);
  const outside = randomUUID();
  const local = randomUUID();
  await store.write(...[outside, local].map(id => ({ pk: 'GENERAL#sponsor', sk: id, item: {
    ...profile, id, name: 'Another company', details: 'Reach me at private@example.org or +61 402 100 987',
    email: id + '@example.org', version: randomUUID(),
    locations: id === local ? [{ type: 'city', name: 'Brisbane', country: 'AU' }] : [{ type: 'country', id: 'CA' }],
  } })));
  const result = await lead('recruitment', { ...list, country: 'Canada' });
  assert.equal(result.items.length, 2);
  assert.ok(result.items.some(item => item.id === local));
  assert.ok(!JSON.stringify(result).includes(outside));
  assert.doesNotMatch(JSON.stringify(result), /@|402|locations|asia-pacific|version/);
  assert.equal((await lead('recruitment', { ...list, search: 'jose' })).items[0].id, card.id);
  assert.deepEqual((await lead('recruitment', { ...list, search: 'private@example.org' })).items, []);
  await lead('recruitment', { ...invite(card), id: outside }, 404);
  await lead('recruitment', { ...list, cursor: 'bad' }, 400);
});

test('one identity can accept separate invitations into normal speaker, sponsor and volunteer queues exactly once', async () => {
  const { owner, guest, card, mail, applicant, other, waiting, store } = await fixture();
  await applicant('general', { ...profile, role: 'speaker', title: 'Reliable queues', details: 'A full talk abstract', locations: any });
  await applicant('general', { ...profile, role: 'volunteer', title: '', locations: [{ type: 'country', id: 'AU' }] });
  const speaker = (await owner('recruitment', { ...list, role: 'speaker' })).items[0];
  const volunteer = (await owner('recruitment', { ...list, role: 'volunteer' })).items[0];
  await applicant('apply', { ...profile, ...scope, invited: true }, 409);
  assert.deepEqual(await owner('recruitment', invite(card)), { sent: true });
  assert.equal(mail.at(-1).to, applicantEmail);
  assert.match(mail.at(-1).body, /https:\/\/awsday.org\/organize\/\?profile=1/);
  await owner('recruitment', invite(card), 409);
  await owner('recruitment', { ...invite(speaker), role: 'speaker' });
  await owner('recruitment', { ...invite(volunteer), role: 'volunteer' });
  // A speaker invitation does not imply consent to an event-specific release.
  await store.write({ pk, sk: 'CFP_SETTINGS', item: { version: randomUUID(), fields: [
    { id: 'release', label: 'Recording permission', type: 'consent', scope: 'speaker', required: true },
  ] } });
  const pending = await waiting();
  assert.equal(pending.length, 3);
  assert.deepEqual(await store.list(pk, 'APPLICATION#'), []);
  const request = { action: 'accept', id: pending.find(item => item.role === 'sponsor').id,
    slug: 'elsewhere', role: 'speaker', email: ownerEmail, title: 'Changed', status: 'approved' };
  await guest('recruitment', request, 401);
  await other('recruitment', request, 409);
  assert.deepEqual(await applicant('recruitment', request), { accepted: true });
  await applicant('recruitment', request, 409);
  assert.equal((await owner('recruitment', list)).items[0].status, 'accepted');
  for (const item of await waiting()) await applicant('recruitment', { action: 'accept', id: item.id });
  const apps = (await owner('workspace?slug=' + slug)).applications;
  assert.equal(apps.length, 3);
  assert.ok(apps.every(item => item.status === 'submitted' && item.email === applicantEmail));
  assert.equal(apps.find(item => item.role === 'sponsor').title, profile.title);
  assert.equal(apps.find(item => item.role === 'speaker').title, 'Reliable queues');
  assert.equal(new Set(apps.map(item => item.id)).size, 3);
  const stored = (await store.list(pk, 'APPLICATION#')).find(item => item.role === 'speaker');
  assert.deepEqual(stored.answers, {});
  assert.equal(stored.source, 'general-invitation');
  assert.deepEqual(await waiting(), []);
});

test('failed delivery can retry, and declining informs the current committee without submitting', async () => {
  const { mailer, mail, card, lead, applicant, waiting, owner, store, teamKey } = await fixture();
  const send = mailer.send;
  mailer.send = async () => { throw new Error('temporary failure'); };
  await lead('recruitment', invite(card), 503);
  assert.equal((await owner('recruitment', list)).items[0].status, 'failed');
  assert.deepEqual(await waiting(), []);
  mailer.send = send;
  await lead('recruitment', invite(card));
  await store.write({ pk, sk: teamKey });
  const reply = { action: 'decline', id: (await waiting())[0].id };
  assert.equal((await applicant('recruitment', reply)).declined, true);
  assert.equal(mail.at(-1).to, ownerEmail);
  assert.doesNotMatch(mail.at(-1).body, /applicant@example.org/);
  assert.equal((await owner('recruitment', list)).items[0].status, 'declined');
  await owner('recruitment', invite(card), 409);
  await applicant('recruitment', reply, 409);
  assert.deepEqual(await waiting(), []);
  assert.deepEqual(await store.list(pk, 'APPLICATION#'), []);
});

test('a moved or withdrawn applicant, archived edition, unpublished page or past event invalidates an invitation', async () => {
  for (const change of ['moved', 'withdrawn', 'rollover', 'draft', 'ended']) {
    const { card, owner, applicant, waiting, store, city, publish, advance } = await fixture();
    await publish({ sections: { dates: { enabled: false } } });
    await owner('recruitment', invite(card));
    const [invitation] = await waiting();
    assert.equal(invitation.startDate, '');
    const saved = await store.get('GENERAL#sponsor', card.id);
    if (change === 'moved') await applicant('general', { ...profile, version: saved.version, locations: [{ type: 'country', id: 'CA' }] });
    if (change === 'withdrawn') await applicant('general', { action: 'withdraw', role: 'sponsor', version: saved.version });
    if (change === 'rollover') await store.write({ pk: 'CITIES', sk: slug, item: { ...city, version: randomUUID(), edition: '2028' } });
    if (change === 'draft') await publish({ published: false });
    if (change === 'ended') advance('2027-04-18T14:01Z');
    assert.deepEqual(await waiting(), [], change);
    await applicant('recruitment', { action: 'accept', id: invitation.id }, 409);
    assert.deepEqual(await store.list(pk, 'APPLICATION#'), []);
  }
});

test('an existing direct application supersedes a pending invitation without creating a second entry', async () => {
  const { card, owner, applicant, waiting, store, publish } = await fixture();
  await publish({ applicationOpen: { sponsor: true } });
  await owner('recruitment', invite(card));
  const id = (await waiting())[0].id;
  await applicant('apply', { ...scope, name: profile.name, title: profile.title });
  assert.deepEqual(await waiting(), []);
  await applicant('recruitment', { action: 'accept', id }, 409);
  assert.equal((await owner('recruitment', list)).items[0].status, 'applied');
  assert.equal((await store.list(pk, 'APPLICATION#')).length, 1);
});

test('concurrent invites and accepts each result in one delivery and one application', async () => {
  const { owner, lead, card, mail, applicant, waiting, store } = await fixture();
  const before = mail.length;
  const sends = await Promise.all([owner, lead].map(member => member('recruitment', invite(card), [200, 409])));
  assert.equal(sends.filter(item => item?.sent).length, 1);
  assert.equal(mail.length, before + 1);
  const [invitation] = await waiting();
  const accept = () => applicant('recruitment', { action: 'accept', id: invitation.id }, [200, 409]);
  assert.equal((await Promise.all([accept(), accept()])).filter(item => item?.accepted).length, 1);
  assert.equal((await store.list(pk, 'APPLICATION#')).length, 1);
  assert.deepEqual(await waiting(), []);
});

test('pagination returns each matching profile once and rechecks permissions between pages', async () => {
  const { store, lead, teamKey } = await fixture();
  await store.write(...Array.from({ length: 27 }, () => {
    const id = randomUUID();
    return { pk: 'GENERAL#sponsor', sk: id, item: { ...profile, email: id + '@example.org', id, version: randomUUID() } };
  }));
  const first = await lead('recruitment', list);
  assert.equal(first.items.length, 20);
  const next = { ...list, cursor: first.next };
  const second = await lead('recruitment', next);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 28);
  await store.write({ pk, sk: teamKey });
  await lead('recruitment', next, 403);
  await lead('recruitment', invite(first.items[0]), 403);
});

test('a direct talk submitted during acceptance takes precedence over the saved general talk', async () => {
  const { owner, applicant, waiting, store, publish } = await fixture();
  await publish({ applicationOpen: { speaker: true } });
  const talk = { ...profile, role: 'speaker', title: 'Saved talk', details: 'A talk about queues' };
  await applicant('general', talk);
  const [card] = (await owner('recruitment', { ...list, role: 'speaker' })).items;
  await owner('recruitment', { ...invite(card), role: 'speaker' });
  const [{ id }] = await waiting();
  const read = store.get;
  store.get = async (partition, key) => {
    if (partition === pk && key === 'CFP_LIMIT#' + hash(applicantEmail)) {
      store.get = read;
      await applicant('apply', { ...talk, slug, title: 'New direct talk' });
    }
    return read(partition, key);
  };
  await applicant('recruitment', { action: 'accept', id }, 409);
  assert.deepEqual((await store.list(pk, 'APPLICATION#')).map(row => row.title), ['New direct talk']);
  assert.deepEqual(await waiting(), []);
});
