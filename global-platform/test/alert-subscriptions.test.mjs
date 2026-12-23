import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuth, hash } from '../platform/auth.mjs';
import { createMemoryStore } from '../platform/storage.mjs';
import { createSubscriptions } from '../platform/alert-subscriptions.mjs';
import { createHttpHandler } from '../platform/http.mjs';
import { createService } from '../platform/service.mjs';
import { runWorker } from '../platform/mail-worker.mjs';

const email = 'speaker@example.org';
const preferences = {
  roles: {
    sponsor: [{ type: 'any' }],
    speaker: [{ type: 'region', id: 'europe' }, { type: 'country', id: 'AU' }],
    volunteer: [{ type: 'city', name: 'Brisbane', country: 'AU' }],
  },
  triggers: ['city', 'open', 'reminder'],
};

function fixture() {
  const out = [];
  let clock = Date.parse('2027-01-01T00:00:00Z');
  const advance = seconds => { clock += seconds * 1000; };
  const store = createMemoryStore();
  const mailer = { async send(message) { out.push(message); } };
  const options = { store, mailer, loginSecret: 'an-independent-key-for-testing-alerts', admins: [email] };
  const auth = createAuth(options);
  const alerts = createSubscriptions({ ...options, auth, now: () => new Date(clock) });
  const act = body => alerts.act(body, '127.0.0.1');
  const read = () => store.get('ALERT_SUBSCRIBERS', hash(email));
  const verify = code => act({ action: 'verify', email, code });
  const save = (token, input = preferences) => act({ action: 'save', token, preferences: input, consent: true });
  async function request() {
    const response = await act({ action: 'request', email: '  ' + email.toUpperCase() + ' ' });
    assert.deepEqual(response, { requested: true });
    assert.equal(out.at(-1).to, email);
    return out.at(-1).body.match(/\b\d{8}\b/)[0];
  }
  async function access() {
    advance(60);
    return verify(await request());
  }
  return { store, auth, act, read, mailer, out, advance, verify, save, request, access };
}

test('opportunity alerts require a dedicated verified address, explicit consent and valid scope', async () => {
  const { act, auth, read, verify, save, request, store } = fixture();
  const code = await request();
  const pending = await store.get('ALERT_CODE', hash(email));
  assert.ok(pending.proof && !pending.code && !pending.email);
  await assert.rejects(auth.verify({ email, code }), { status: 401 });
  assert.equal(await read(), null);
  const session = await verify(code);
  assert.equal(session.preferences, null);
  const { token } = session;
  await assert.rejects(verify(code), { status: 401 });
  assert.deepEqual(await store.list('SESSION'), []);
  await assert.rejects(act({ action: 'save', token, preferences, consent: 'true' }), { status: 400 });
  for (const input of [
    null, { roles: {}, triggers: ['city'] }, { ...preferences, roles: { admin: [{ type: 'any' }] } },
    { ...preferences, roles: { speaker: [] } }, { ...preferences, triggers: ['all'] }, { ...preferences, triggers: [] },
  ]) await assert.rejects(save(token, input), { status: 400 });
  assert.equal(await read(), null);
  assert.deepEqual(await act({ action: 'save', token, consent: true, preferences, email: 'other@example.org' }), { saved: true });
  const row = await read();
  assert.equal(row.email, email);
  assert.deepEqual(row.preferences, preferences);
  assert.equal(row.createdAt, row.consentAt);
  assert.equal((await store.list('ALERT_SUBSCRIBERS')).length, 1);
  await assert.rejects(act({ action: 'remove', token }), { status: 401 });
  await assert.rejects(save(row.unsubscribeKey), { status: 401 });
});

test('codes and edit tokens expire, resend and verification limits apply, and mail failure is recoverable', async () => {
  const { mailer, access, request, verify, save, out, advance, read } = fixture();
  const send = mailer.send;
  mailer.send = async () => { throw new Error('unavailable'); };
  await assert.rejects(request(), { status: 503 });
  mailer.send = send;
  const code = await request();
  await assert.rejects(request(), { status: 429 });
  const wrong = code === '00000000' ? '00000001' : '00000000';
  for (let i = 0; i < 6; i++) await assert.rejects(verify(wrong), { status: 401 });
  await assert.rejects(verify(code), { status: 401 });
  advance(45);
  const expired = await request();
  advance(720);
  await assert.rejects(verify(expired), { status: 401 });
  const { token } = await access();
  advance(1200);
  await assert.rejects(save(token), { status: 401 });
  await access();
  await access();
  await assert.rejects(access(), { status: 429 });
  assert.equal(out.length, 5);
  assert.equal(await read(), null);
});

test('updating preferences keeps the unsubscribe key, and an old email cannot remove a later enrollment', async () => {
  const { access, read, save, act, store } = fixture();
  await save((await access()).token);
  const { createdAt, unsubscribeKey: key } = await read();
  const session = await access();
  assert.deepEqual(session.preferences, preferences);
  assert.deepEqual(Object.keys(session).sort(), ['preferences', 'token']);
  const updated = { roles: { volunteer: preferences.roles.volunteer }, triggers: ['open'] };
  await save(session.token, updated);
  const revised = await read();
  assert.equal(revised.createdAt, createdAt);
  assert.ok(revised.consentAt > createdAt);
  assert.equal(revised.unsubscribeKey, key);
  const stale = await access();
  assert.deepEqual(stale.preferences, updated);
  assert.deepEqual(await act({ action: 'unsubscribe', key }), { removed: true });
  await assert.rejects(save(stale.token), { status: 409 });
  assert.equal(await read(), null);
  await save((await access()).token);
  await act({ action: 'unsubscribe', key });
  assert.notEqual((await read()).unsubscribeKey, key);
  assert.deepEqual(await act({ action: 'remove', token: (await access()).token }), { removed: true });
  assert.equal(await read(), null);
  assert.deepEqual(await store.list('ALERT_UNSUBSCRIBE'), []);
});

test('only the latest editor can save and concurrent verification cannot replay a code', async () => {
  const { access, request, verify, act, save, read } = fixture();
  const code = await request();
  const results = await Promise.allSettled([verify(code), verify(code)]);
  const valid = results.filter(result => result.status === 'fulfilled');
  assert.equal(valid.length, 1);
  const old = valid[0].value;
  const { token } = await access();
  await assert.rejects(save(old.token), { status: 401 });
  const saves = await Promise.allSettled([save(token), save(token)]);
  assert.equal(saves.filter(result => result.status === 'fulfilled').length, 1);
  await act({ action: 'unsubscribe', key: (await read()).unsubscribeKey });
  await assert.rejects(save(old.token), { status: 401 });
  assert.equal(await read(), null);
});

test('public HTTP signup, scheduled opportunity email and explicit opt-out work without portal access', async () => {
  const store = createMemoryStore();
  const out = [];
  let clock = '2027-01-01T00:00:00Z';
  const service = createService({
    store, loginSecret: 'a-temporary-secret-for-alert-integration', now: () => new Date(clock),
    mailer: { async send(message) { out.push(message); } },
  });
  const route = createHttpHandler({ service });
  const origin = 'https://awsday.org';
  const url = origin + '/api/alerts';
  async function post(body, from = origin, status = 200) {
    const response = await route(new Request(url, {
      method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { clientIp: '127.0.0.1' });
    assert.equal(response.status, status);
    assert.equal(response.headers.has('set-cookie'), false);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).data;
  }
  const tick = () => runWorker({ source: 'aws.events', 'detail-type': 'Scheduled Event' }, service);
  await post({ action: 'request', email }, 'https://brisbane.awsday.org', 403);
  assert.equal(out.length, 0);
  await post({ action: 'request', email });
  const code = out.at(-1).body.match(/\b\d{8}\b/)[0];
  const { token } = await post({ action: 'verify', email, code });
  await post({ action: 'save', token, consent: true, preferences });
  const options = (await (await route(new Request(url))).json()).data;
  assert.deepEqual(Object.keys(options).sort(), ['countries', 'regions']);
  assert.ok(options.countries.some(item => item.id === 'AU'));
  assert.ok(options.regions.some(item => item.id === 'europe'));

  const city = { slug: 'brisbane', name: 'Brisbane', country: 'Australia', status: 'approved',
    decidedAt: '2027-01-02T00:00:00.000Z', version: 'approved' };
  const event = { title: 'AWS Community Day Brisbane', published: true, startDate: '2027-04-02',
    timezone: 'Australia/Brisbane', applicationOpen: { sponsor: true, volunteer: true } };
  await store.write(
    { pk: 'CITIES', sk: city.slug, item: city },
    { pk: 'CITY#brisbane', sk: 'PUBLIC_EVENT', item: { event, version: 'first' } },
  );
  clock = '2027-01-02T00:30:00Z';
  assert.equal((await tick()).alerts.sent, 1);
  const alert = out.at(-1);
  assert.equal(alert.to, email);
  assert.match(alert.body, /Brisbane, Australia/);
  assert.match(alert.body, /https:\/\/awsday\.org\/organize\/\?city=brisbane&role=sponsor/);
  assert.match(alert.body, /role=volunteer/);
  assert.doesNotMatch(alert.body, /role=speaker/);
  const link = alert.body.match(/https:\/\/awsday\.org\/#alerts\/unsubscribe\/([\w-]+)/);
  assert.ok(link);
  assert.equal((await route(new Request(link[0]))).status, 200);
  assert.equal((await store.list('ALERT_SUBSCRIBERS')).length, 1);
  assert.deepEqual(await post({ action: 'unsubscribe', key: link[1] }), { removed: true });
  event.applicationOpen.speaker = true;
  await store.write({ pk: 'CITY#brisbane', sk: 'PUBLIC_EVENT', item: { event, version: 'second' } });
  clock = '2027-01-03T00:30:00Z';
  assert.equal((await tick()).alerts.sent, 0);
  assert.equal(out.length, 2);
});
