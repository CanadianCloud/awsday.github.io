import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../platform/storage.mjs';
import { createService } from '../platform/service.mjs';
import { createExports } from '../platform/exports.mjs';
import { checkVersion, eventKey, ownerOf } from '../platform/editions.mjs';
import { programFiles } from '../public/organize/exports.js';

const slug = 'ottawa';
const owner = { email: 'owner@example.com' };
const other = { email: 'other@example.com' };
const setup = { action: 'configure', slug, enabled: true, consent: true, version: null };
const speaker = {
  role: 'speaker', id: 'record', title: '=Unsafe formula', details: 'Private abstract', status: 'submitted',
  name: 'Anna', email: 'anna@example.com', version: 'a', createdAt: '2027-04-01T09:00:00.000Z',
  notes: 'Private review', materials: { slidesUrl: 'https://example.com/private' }, answers: { travel: 'secret' },
  coSpeakers: [{ email: 'invitee@example.com', name: 'Pending' }, { name: 'Confirmed guest', acceptedAt: '2027-04-02' }],
};

async function fixture() {
  const store = createMemoryStore();
  const city = { pk: 'CITIES', sk: slug, slug, status: 'approved', ownerEmail: owner.email, version: 'initial-city' };
  const pk = eventKey(city);
  const mail = [];
  const putRow = async row => store.write({ pk, sk: 'APPLICATION#' + row.id, item: row });
  const putCity = async city => store.write({ pk: city.pk, sk: city.sk, item: city });
  await putCity(city);
  await putRow(speaker);
  async function access(user) {
    const city = await store.get('CITIES', slug);
    const role = user.email === ownerOf(city) ? 'owner' : user.masterAdmin ? 'masterAdmin' : 'organizer';
    return { user, city, member: { role, email: user.email }, pk: eventKey(city), guards: [checkVersion(city)] };
  }
  const api = createExports({
    store, getOrganizer: (_, user) => access(user), now: () => new Date(),
    sendMail: async (message, context) => { mail.push({ ...message, kind: context.kind }); },
  });
  return { store, city, mail, putRow, putCity, api, view: async user => api.workspace(await access(user)) };
}

test('program exports require fresh consent and go only to the verified owner', async () => {
  const { api, view, mail, city } = await fixture();
  await api.changed({ city, row: speaker });
  assert.equal(mail.length, 0);
  assert.equal(await view(other), undefined);
  await assert.rejects(api.update(other, setup), { status: 403 });
  await assert.rejects(api.update({ ...other, masterAdmin: true }, setup), { status: 403 });
  await assert.rejects(api.update(owner, { ...setup, consent: false }), { status: 400 });
  await api.update(owner, { ...setup, recipient: 'outsider@example.com' });
  assert.equal((await view(owner)).enabled, true);
  await api.changed({ city, row: speaker });
  await api.changed({ city, row: speaker });
  assert.equal(mail.length, 1);
  assert.equal(mail[0].kind, 'Export');
  assert.equal(mail[0].to, owner.email);
  assert.match(mail[0].csv.data, /"'=Unsafe formula"/);
  assert.match(mail[0].csv.data, /Confirmed guest/);
  assert.doesNotMatch(mail[0].csv.data, /Private|secret|https:|@|Pending/);
  await assert.rejects(api.update(owner, { ...setup, enabled: false }), /WriteConflict|Error/);
  await api.update(owner, { ...setup, version: (await view(owner)).version, enabled: false });
  assert.equal((await view(owner)).enabled, false);
});

test('spam, reviews, revoked consent and stale editions cannot dispatch private exports', async () => {
  const { api, view, mail, city, putRow, putCity } = await fixture();
  await api.update(owner, setup);
  const reviewed = { ...speaker, version: 'b', notes: 'Reviewer updated private notes' };
  await putRow(reviewed);
  await api.changed({ city, row: reviewed, previous: speaker });
  await putRow({ ...speaker, spam: true, version: 'c' });
  await api.changed({ city, row: { ...speaker, spam: true, version: 'c' } });
  await api.changed({ city, row: reviewed });
  assert.equal(mail.length, 0);
  await putRow(speaker);
  const transferred = { ...city, ownerEmail: other.email, version: 'transfer' };
  await putCity(transferred);
  await api.changed({ city, row: speaker });
  await api.changed({ city: transferred, row: speaker });
  assert.equal(mail.length, 0);
  assert.equal((await view(other)).enabled, false);
  await api.update(other, { ...setup, version: (await view(other)).version });
  const next = { ...transferred, edition: '2028', version: 'new-year' };
  await putCity(next);
  await api.changed({ city: transferred, row: speaker });
  assert.equal((await view(other)).enabled, false);
  assert.equal(mail.length, 0);
});

test('an opt-out that races a submission prevents dispatch', async () => {
  const { store, api, view, city, mail } = await fixture();
  await api.update(owner, setup);
  const version = (await view(owner)).version;
  const write = store.write;
  store.write = async (...writes) => {
    if (writes.some(item => item.sk.startsWith('EXPORTED#'))) {
      store.write = write;
      await api.update(owner, { ...setup, enabled: false, version });
    }
    await write(...writes);
  };
  await api.changed({ city, row: speaker });
  assert.equal(mail.length, 0);
});

test('manual downloads include authorized program and evaluation summaries only', () => {
  const files = programFiles({
    city: { slug, name: 'Ottawa' }, year: '2027', event: { title: 'Ottawa Day' },
    applications: [speaker, { role: 'sponsor', name: 'Secret partner' }, { ...speaker, title: 'Junk', spam: true }],
    evaluations: { plans: [{ title: 'Final', mode: 'stars', results: {
      ranking: [{ title: speaker.title, speaker: 'Anna', count: 1, mean: 5 }],
      ballots: [{ note: 'Secret note' }],
    } }] },
  });
  assert.equal(files.length, 3);
  assert.match(files[1].data, /Private abstract/);
  assert.match(files[2].data, /Final/);
  assert.doesNotMatch(JSON.stringify(files), /Secret|Private review|example.com|Pending|Junk/);
});

test('web portal emails one opt-in CSV per submission, decision and confirmation only', async () => {
  const mail = [];
  const origin = 'https://awsday.org';
  const service = createService({
    store: createMemoryStore(), mailer: { async send(message) { mail.push(message); } },
    loginSecret: 'test-data-export-integration-secret-long-enough',
  });
  async function reader(email) {
    let cookie;
    async function api(path, body, status = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, status, path + ' ' + (error || 'succeeded'));
      return data;
    }
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const manager = await reader(owner.email);
  const applicant = await reader(speaker.email);
  await service.registerApprovedCity({
    id: 'ottawa', citySlug: slug, cityName: 'Ottawa', email: owner.email, createdAt: new Date().toISOString(),
  });
  await manager('event', { slug, event: {
    title: 'Ottawa Day', timezone: 'America/Toronto', startDate: '2027-05-04',
    published: true, applicationOpen: { speaker: true },
  } });
  await manager('exports', setup);
  assert.equal((await manager('workspace?slug=' + slug)).exports.enabled, true);
  assert.equal((await applicant('workspace?slug=' + slug)).exports, undefined);
  const submitted = await applicant('apply', { slug, role: 'speaker', title: 'Security', name: 'Anna', details: 'Private details' });
  const { id } = submitted;
  const rated = await manager('participant', { slug, id, version: submitted.version, action: 'rateSpeaker', rating: 5, comment: 'Private feedback' });
  const accepted = await manager('review', { slug, id, version: rated.version, status: 'approved', notes: 'Private notes' });
  await applicant('participant', { slug, id, version: accepted.version, action: 'confirmSpeaker',
    consent: true, name: 'Anna', bio: 'Biography', slidesUrl: 'https://example.org/private' });
  const files = mail.filter(message => message.csv);
  assert.equal(files.length, 3);
  assert.ok(files.every(file => file.to === owner.email && file.csv.name === files[0].csv.name));
  assert.match(files[0].csv.data, /submitted/);
  assert.match(files[1].csv.data, /approved/);
  assert.match(files[2].csv.data, /Confirmed/);
  assert.doesNotMatch(JSON.stringify(files), /Private|Biography|example.org|anna@example/i);
  const log = await manager('desk', { slug, action: 'mailLog' });
  assert.equal(log.filter(item => item.kind === 'Export' && item.status === 'sent').length, 3);
});
