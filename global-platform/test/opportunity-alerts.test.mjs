import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { cityKey } from '../platform/editions.mjs';
import { validateEvent } from '../platform/event.mjs';
import { runWorker } from '../platform/mail-worker.mjs';
import { reminderDate } from '../platform/opportunity-alerts.mjs';
import { createService } from '../platform/service.mjs';
import { createMemoryStore } from '../platform/storage.mjs';

const anywhere = [{ type: 'any' }];
const allRoles = { sponsor: true, speaker: true, volunteer: true };
const recipient = 'member@example.org';

function fixture() {
  let clock = Date.parse('2027-02-27T13:00:00Z'); // 23:00 in Brisbane.
  const now = () => new Date(clock);
  const advance = (hours = 1) => { clock += hours * 3600_000; };
  const store = createMemoryStore();
  const sent = [];
  const mailer = { async send(message) { sent.push(message); } };
  const service = createService({ store, mailer, now, loginSecret: 'opportunity-alerts-test-secret-for-local-use' });

  async function subscribe(triggers = ['open'], roles = { sponsor: anywhere }, email = recipient) {
    const unsubscribeKey = randomBytes(32).toString('base64url');
    const item = { email, preferences: { triggers, roles }, createdAt: now().toISOString(), unsubscribeKey, version: randomUUID() };
    await store.write(
      { pk: 'ALERT_SUBSCRIBERS', sk: hash(email), item },
      { pk: 'ALERT_UNSUBSCRIBE', sk: hash(unsubscribeKey), item: { target: hash(email), version: randomUUID() } },
    );
    return unsubscribeKey;
  }

  async function publish(slug, input = {}, fields = {}) {
    const city = { slug, name: slug, country: 'Australia', status: 'approved', decidedAt: '2026-12-01T00:00:00.000Z',
      version: randomUUID(), ...fields };
    const event = input.comingSoon ? input : validateEvent({ title: 'AWS Community Day', published: true,
      timezone: 'Australia/Brisbane', applicationOpen: allRoles, ...input });
    await store.write({ pk: 'CITIES', sk: slug, item: city },
      { pk: cityKey(slug), sk: 'PUBLIC_EVENT', item: { event, version: randomUUID() } });
  }
  return { advance, now, store, sent, mailer, service, handle: service.handle, subscribe, publish, flush: service.alerts.flush };
}

test('three calendar months respects local midnight, short months, leap years and the year boundary', async () => {
  assert.equal(reminderDate('2027-05-31'), '2027-02-28');
  assert.equal(reminderDate('2028-05-31'), '2028-02-29');
  assert.equal(reminderDate('2027-01-31'), '2026-10-31');
  const { advance, subscribe, publish, flush, sent } = fixture();
  await subscribe(['reminder']);
  await publish('brisbane', { startDate: '2027-05-31', applicationOpen: {} });
  await publish('la', { startDate: '2027-05-31', timezone: 'America/Los_Angeles' }, { country: 'US' });
  assert.equal((await flush()).sent, 0);
  advance();
  assert.equal((await flush()).sent, 1);
  assert.match(sent[0].body, /brisbane, Australia · 31 May 2027\nThree months to go/);
  assert.doesNotMatch(sent[0].body, /Applications open|role=|city=la/);
  advance(17);
  assert.equal((await flush()).sent, 0);
  advance();
  assert.equal((await flush()).sent, 1);
  assert.match(sent[1].body, /city=la&role=sponsor/);
  advance(24);
  assert.equal((await flush()).sent, 0);
});

test('one email combines matching cities and triggers with separate locations and application links for each role', async () => {
  const { advance, subscribe, publish, now, flush, sent } = fixture();
  const key = await subscribe(['city', 'open', 'reminder'], {
    sponsor: anywhere, speaker: [{ type: 'region', id: 'oceania' }, { type: 'country', id: 'AU' }],
    volunteer: [{ type: 'city', name: 'Vancouver', country: 'CA' }],
  });
  advance();
  const date = { startDate: '2027-05-31' };
  await publish('brisbane', date, { name: 'Brisbane', decidedAt: now().toISOString() });
  await publish('vancouver', {}, { name: 'Vancouver', country: 'Canada' });
  await publish('paris', { applicationOpen: { speaker: true } }, { name: 'Paris', country: 'France' });
  assert.deepEqual(await flush(), { sent: 1, checked: 1, failed: 0 });
  const [message] = sent;
  assert.equal(message.to, recipient);
  assert.equal(message.opportunityAlert, true);
  assert.match(message.subject, /2 cities/);
  assert.match(message.body, /New AWS Day city · Three months to go · Applications open/);
  assert.match(message.body, /Vancouver, Canada/);
  assert.ok(message.body.includes('https://awsday.org/#alerts/unsubscribe/' + key));
  assert.ok(message.body.includes('https://awsday.org/organize/?profile=1'));
  assert.doesNotMatch(message.body, /Paris, France|paris\.awsday\.org/);
  assert.deepEqual(message.body.match(/city=[a-z]+&role=[a-z]+/g),
    ['city=brisbane&role=sponsor', 'city=brisbane&role=speaker', 'city=vancouver&role=sponsor', 'city=vancouver&role=volunteer']);
  advance();
  await publish('brisbane', { ...date, title: 'Updated title' }, { name: 'Brisbane', decidedAt: now().toISOString() });
  assert.equal((await flush()).sent, 0);
});

test('only newly approved, publicly reachable cities are announced, including coming-soon sites', async () => {
  const { advance, subscribe, publish, now, flush, sent, store } = fixture();
  await subscribe(['city']);
  advance();
  const fresh = { decidedAt: now().toISOString() };
  const page = { comingSoon: true, published: false };
  await publish('existing', page);
  await publish('pending', page, { ...fresh, status: 'pending' });
  await publish('declined', page, { ...fresh, status: 'declined' });
  await publish('missing', page, fresh);
  await store.write({ pk: cityKey('missing'), sk: 'PUBLIC_EVENT' });
  await publish('newcity', page, fresh);
  assert.equal((await flush()).sent, 1);
  assert.match(sent[0].body, /New AWS Day city\nhttps:\/\/newcity.awsday.org\//);
  assert.doesNotMatch(sent[0].body, /existing|pending|declined|missing|role=/);
  advance();
  await publish('newcity', {}, fresh);
  await publish('pending', page, { decidedAt: now().toISOString() });
  assert.equal((await flush()).sent, 1);
  assert.match(sent[1].body, /pending.awsday.org/);
  assert.doesNotMatch(sent[1].body, /newcity/);
});

test('drafts, past dates and hidden calls are excluded, and hidden dates do not leak through open calls', async () => {
  const { subscribe, publish, flush, sent, advance } = fixture();
  await subscribe(['open', 'reminder']);
  await publish('past', { startDate: '2027-02-25', endDate: '2027-02-26' });
  await publish('draft', { published: false });
  await publish('disabled', { sections: { sponsor: { enabled: false } } });
  await publish('closed', { applicationOpen: { sponsor: false } });
  await publish('hidden', { startDate: '2027-03-15', sections: { dates: { enabled: false } } });
  assert.equal((await flush()).sent, 1);
  assert.match(sent[0].body, /city=hidden&role=sponsor/);
  assert.doesNotMatch(sent[0].body, /(?:past|draft|disabled|closed)\.awsday\.org|March 2027|Coming up|Three months/);
  advance();
  await publish('hidden', { startDate: '2027-03-15' });
  assert.equal((await flush()).sent, 1);
  assert.match(sent[1].body, /15 March 2027\nComing up/);
});

test('a scheduled call opens, closes and reopens without repeating after unrelated edits', async () => {
  const { advance, subscribe, publish, flush, sent } = fixture();
  await subscribe(['open'], { speaker: anywhere });
  const sections = { speaker: { from: '2027-02-28T00:00', until: '2027-02-28T02:00' } };
  await publish('brisbane', { sections });
  assert.equal((await flush()).sent, 0);
  advance();
  assert.equal((await flush()).sent, 1);
  advance();
  await publish('brisbane', { sections, summary: 'An update' });
  assert.equal((await flush()).sent, 0);
  advance();
  assert.equal((await flush()).sent, 0);
  advance();
  await publish('brisbane', { sections: { speaker: { from: '2027-02-28T03:00' } } });
  assert.equal((await flush()).sent, 1);
  advance();
  await publish('brisbane', {}, { edition: '2028' });
  assert.equal((await flush()).sent, 1);
  assert.equal(sent.length, 3);
});

test('an unsubscribe or public-page withdrawal after the worker reads its batch prevents a stale send', async () => {
  for (const withdraw of ['subscriber', 'page']) {
    const { subscribe, publish, flush, handle, store, sent } = fixture();
    const key = await subscribe();
    await publish('brisbane');
    const write = store.write;
    let intercepted = false;
    store.write = async (...writes) => {
      if (!intercepted && writes.some(change => change.pk.startsWith('ALERT_LOG#'))) {
        intercepted = true;
        if (withdraw === 'subscriber') {
          const response = await handle(new Request('https://awsday.org/api/alerts', {
            method: 'POST', headers: { origin: 'https://awsday.org', 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'unsubscribe', key }),
          }), { clientIp: '127.0.0.1' });
          assert.equal(response.status, 200);
        } else await write({ pk: cityKey('brisbane'), sk: 'PUBLIC_EVENT' });
      }
      return write(...writes);
    };
    assert.deepEqual(await flush(), { sent: 0, failed: 0, checked: 1 });
    assert.equal(intercepted, true);
    assert.equal(sent.length, 0);
  }
});

test('a deadline defers work and concurrent workers resume across subscriber pages without duplicates', async () => {
  const { subscribe, publish, flush, sent, advance } = fixture();
  const addresses = ['amy@example.org', 'bob@example.org', 'cam@example.org'];
  for (const address of addresses) await subscribe(['open'], { sponsor: anywhere }, address);
  await publish('brisbane');
  assert.equal((await flush({ deadline: Date.now() })).checked, 0);
  assert.deepEqual(await flush({ limit: 1 }), { checked: 1, failed: 0, sent: 1 });
  await Promise.all([flush({ limit: 1 }), flush({ limit: 1 })]);
  assert.equal(sent.length, 2);
  assert.equal((await flush({ limit: 1 })).sent, 1);
  assert.deepEqual(sent.map(item => item.to).sort(), addresses);
  assert.equal((await flush()).checked, 0);
  advance();
  assert.deepEqual(await flush(), { checked: 3, failed: 0, sent: 0 });
});

test('a definite rate rejection is retried, but an ambiguous mail timeout never resends the same alert', async () => {
  for (const retriable of [true, false]) {
    const { subscribe, publish, flush, advance, mailer } = fixture();
    await subscribe();
    await publish('brisbane');
    let attempts = 0;
    mailer.send = async () => {
      if (++attempts > 1) return;
      if (retriable) throw Object.assign(new Error('Throttled'), { $metadata: { httpStatusCode: 429 } });
      throw new Error('Timeout');
    };
    assert.equal((await flush()).failed, 1);
    advance();
    assert.equal((await flush()).sent, retriable ? 1 : 0);
    assert.equal(attempts, retriable ? 2 : 1);
  }
});

test('the scheduled mail worker delivers overflow on a later pass without repeating the first thirty cities', async () => {
  const { service, subscribe, publish, advance, sent } = fixture();
  const run = () => runWorker({ source: 'aws.events', 'detail-type': 'Scheduled Event' }, service);
  await subscribe();
  const cities = Array.from({ length: 31 }, (_, i) => 'city-' + i);
  for (const slug of cities) await publish(slug);
  assert.equal((await run()).alerts.sent, 1);
  assert.equal(sent[0].body.match(/role=sponsor/g).length, 30);
  advance();
  assert.equal((await run()).alerts.sent, 1);
  const delivered = sent.flatMap(message => [...message.body.matchAll(/city=(city-\d+)&role=sponsor/g)].map(match => match[1]));
  assert.deepEqual(delivered.sort(), cities.sort());
  advance();
  assert.equal((await run()).alerts.sent, 0);
});
