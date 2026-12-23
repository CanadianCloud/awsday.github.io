import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, createService } from '../platform/service.mjs';

const email = 'sam@example.com';
const sponsor = { action: 'save', role: 'sponsor', name: 'Sam', title: 'Cloud Labs', email,
  locations: [{ type: 'any' }], consent: true, alertsEnabled: true };
const speaker = { ...sponsor, role: 'speaker', title: 'Running queues', details: 'Resilient queue design',
  locations: [{ type: 'region', id: 'asia-pacific' }] };
const volunteer = { ...sponsor, role: 'volunteer', title: '', locations: [{ type: 'city', name: 'Brisbane' }] };
const origin = 'https://awsday.org';

function setup() {
  const mail = [];
  const store = createMemoryStore();
  let clock = Date.parse('2027-01-04T12:00Z');
  const service = createService({ store, now: () => new Date(clock), loginSecret: 'private-test-session-key-32-bytes-long',
    mailer: { async send(message) { mail.push(message); } } });
  function client() {
    let cookie;
    return async function api(body, status = 200, path = 'general', from = origin) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: { origin: from, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const result = await response.json();
      assert.equal(response.status, status, result.error || path);
      return result.data;
    };
  }
  const guest = client();
  async function signIn(address = email) {
    const api = client();
    await api({ email: address }, 200, 'login');
    await api({ email: address, code: mail.at(-1).body.match(/\d{8}/)[0] }, 200, 'verify');
    return api;
  }
  async function request(body) {
    assert.deepEqual(await guest(body), { verificationRequired: true });
    return mail.at(-1).body.match(/#confirm\/([\w-]{43})/)[1];
  }
  return { guest, store, mail, service, signIn, request, advance: minutes => { clock += minutes * 60000; } };
}

test('a general application confirms only one role and never creates an event submission or a login session', async () => {
  const { guest, request, store, signIn } = setup();
  await guest(sponsor, 403, 'general', 'https://other.awsday.org');
  await guest({ ...sponsor, consent: false }, 400);
  await guest({ ...speaker, details: '' }, 400);
  await guest({ ...speaker, role: ['speaker', 'sponsor'] }, 400);
  await guest({ ...sponsor, locations: [] }, 400);
  await guest({ ...sponsor, role: 'organizer' }, 400);
  const token = await request(sponsor);
  assert.equal((await guest({ action: 'preview', token })).title, sponsor.title);
  assert.equal((await store.list('GENERAL#sponsor')).length, 0);
  await guest({ action: 'confirm', token, role: 'speaker', title: 'Substitution' });
  await guest({ action: 'confirm', token }, 410);
  assert.equal(await guest(null, 200, 'me'), null);
  const api = await signIn();
  const me = await api(null, 200, 'me');
  assert.deepEqual(me.generalApplications.map(item => item.title), [sponsor.title]);
  assert.deepEqual(me.participations, []);
  assert.deepEqual(me.invitations, []);
  assert.deepEqual((await guest(null, 200, 'general?role=sponsor')), { email: '', application: null });
  const changed = await request({ ...sponsor, title: 'New company' });
  await guest({ action: 'confirm', token: changed }, 409);
  const other = await signIn('another@example.org');
  await other(sponsor, 403);
  assert.equal((await other(null, 200, 'general?role=sponsor')).application, null);
});

test('role-specific confirmation links expire and the latest link supersedes only that role', async () => {
  const { guest, request, advance, signIn } = setup();
  const a = await request(speaker);
  const b = await request(sponsor);
  const c = await request(speaker);
  await guest({ action: 'confirm', token: a }, 410);
  const other = await signIn('someone@example.org');
  await other({ action: 'confirm', token: b }, 403);
  await guest({ action: 'confirm', token: b });
  advance(31);
  await guest({ action: 'confirm', token: c }, 410);
});

test('concurrent roles merge alerts and stay independently editable and withdrawable', async () => {
  const { store, signIn } = setup();
  const api = await signIn();
  await Promise.all([speaker, sponsor, volunteer].map(row => api(row)));
  const view = () => api(null, 200, 'me');
  const [sub] = await store.list('ALERT_SUBSCRIBERS');
  assert.deepEqual(Object.keys(sub.preferences.roles).sort(), ['speaker', 'sponsor', 'volunteer']);
  const before = (await view()).generalApplications;
  const talk = before.find(row => row.role === 'speaker');
  await api({ ...speaker, version: talk.version, title: 'Another talk', alertsEnabled: false });
  await api({ ...speaker, version: talk.version }, 409);
  await api({ action: 'withdraw', role: 'speaker', version: talk.version }, 409);
  await api({ action: 'withdraw', role: 'volunteer', version: before.find(row => row.role === 'volunteer').version });
  assert.equal((await store.list('GENERAL#volunteer')).length, 0);
  const after = (await view()).generalApplications;
  assert.deepEqual(after.find(row => row.role === 'sponsor'), before.find(row => row.role === 'sponsor'));
  assert.equal(after.find(row => row.role === 'speaker').alertsEnabled, false);
  assert.equal(after.find(row => row.role === 'speaker').title, 'Another talk');
  assert.deepEqual(Object.keys((await store.list('ALERT_SUBSCRIBERS'))[0].preferences.roles), ['sponsor']);
  await api({ action: 'unsubscribe', key: sub.unsubscribeKey }, 200, 'alerts');
  assert.equal((await store.list('ALERT_SUBSCRIBERS')).length, 0);
  assert.deepEqual((await view()).generalApplications.map(row => row.alertsEnabled), [false, false]);
});

test('date announcements and corrections use the visible date and group overlapping roles without duplicates', async () => {
  const { store, signIn, mail, service, advance } = setup();
  const api = await signIn();
  await api(sponsor);
  await api(speaker);
  const city = { name: 'Brisbane', slug: 'brisbane', country: 'Australia', status: 'approved', version: 'city' };
  await store.write({ pk: 'CITIES', sk: city.slug, item: city });
  async function publish(date, enabled, version) {
    const event = { published: true, startDate: date, timezone: 'Australia/Brisbane', sections: { dates: { enabled } } };
    await store.write({ pk: 'CITY#brisbane', sk: 'PUBLIC_EVENT', item: { version, event } });
    advance(5);
    return (await service.alerts.flush()).sent;
  }
  assert.equal(await publish('2027-09-15', false, 'a'), 0);
  assert.equal(await publish('2027-09-15', true, 'b'), 1);
  assert.match(mail.at(-1).body, /15 September 2027\nEvent date announced/);
  assert.equal(await publish('2027-09-15', true, 'c'), 0);
  assert.equal(await publish('2027-09-19', true, 'd'), 1);
  assert.match(mail.at(-1).body, /19 September 2027\nEvent date changed/);
  assert.doesNotMatch(mail.at(-1).body, /role=/);
});
