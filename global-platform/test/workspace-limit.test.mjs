import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const organizer = 'organizer@example.com';
const admin = 'admin@example.com';
const limitMessage = /limit of 3 event workspaces/;
const request = slug => ({
  slug, name: slug, country: 'Canada', groupUrl: 'https://example.org/group', leadershipNotes: 'Group leader',
});

function fixture() {
  const mail = [];
  const store = createMemoryStore();
  const service = createService({
    store, mailer: { async send(message) { mail.push(message); } },
    masterAdminEmail: admin, loginSecret: 'workspace-limits-test-key-at-least-32-chars',
  });
  const register = (slug, email = organizer) => service.registerApprovedCity({
    id: 'application-' + slug, citySlug: slug, cityName: slug, email, createdAt: '2026-01-01T00:00:00.000Z',
  });
  async function signIn(email) {
    let cookie;
    const origin = 'https://awsday.org';
    async function api(path, body, expected = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }));
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, expected, path + ' ' + (error || 'succeeded'));
      if (expected === 409) assert.match(error, limitMessage);
      return data;
    }
    await api('login', { email });
    const code = mail.at(-1).body.match(/\b\d{8}\b/)[0];
    const signedIn = await api('verify', { email, code });
    assert.equal(signedIn.workspaceLimit, 3);
    return api;
  }
  return { signIn, register, store, mail };
}

test('web approvals, app registrations and team memberships share three slots per account', async () => {
  const { signIn, register, store, mail } = fixture();
  const master = await signIn(admin);
  const owner = await signIn(organizer);
  for (const slug of ['ottawa', 'regina', 'kelowna']) await owner('city-request', request(slug));
  await master('approve-city', { slug: 'ottawa' });
  await register('halifax');
  await register('edmonton', 'lead@example.com');
  await register('winnipeg', 'lead@example.com');
  const add = { action: 'add', email: organizer.toUpperCase(), slug: 'edmonton', permissions: ['speaker'] };
  await master('team', add);
  assert.equal((await owner('me')).workspaceCount, 3);
  const all = await master('me');
  assert.equal(all.workspaceCount, 0);
  assert.deepEqual(all.personalCities, []);
  assert.equal(all.cities.length, 4);

  const sent = mail.length;
  await owner('city-request', request('london'), 409);
  await master('approve-city', { slug: 'regina' }, 409);
  await master('team', { ...add, slug: 'winnipeg' }, 409);
  await assert.rejects(register('quebec'), { status: 409, message: limitMessage });
  assert.equal((await store.get('CITIES', 'regina')).status, 'pending');
  assert.equal(await store.get('CITIES', 'london'), null);
  assert.equal(await store.get('CITIES', 'quebec'), null);
  assert.equal(await store.get('CITY#regina', 'PUBLIC_EVENT'), null);
  assert.equal(await store.get('CITY#winnipeg', 'TEAM#' + hash(organizer)), null);

  // At capacity, retries and permission changes don't consume an extra slot.
  await master('approve-city', { slug: 'ottawa' });
  await register('halifax');
  await master('team', add);
  await master('team', { ...add, action: 'permissions', permissions: ['website'] });
  await master('decline-city', { slug: 'kelowna' });
  assert.equal(mail.length, sent);
  await master('team', { ...add, action: 'remove' });
  assert.equal((await owner('me')).workspaceCount, 2);
  await master('approve-city', { slug: 'regina' });
  assert.equal((await owner('me')).workspaceCount, 3);
  await master('team', add, 409);
});

test('ownership transfer reuses both team assignments, removal frees one, participation never takes a slot', async () => {
  const { signIn, register, store } = fixture();
  const master = await signIn(admin);
  const owner = await signIn(organizer);
  const email = 'successor@example.com';
  const successor = await signIn(email);
  const slug = 'montreal';
  await owner('city-request', request(slug));
  await master('approve-city', { slug });
  await register('halifax');
  await register('ottawa');
  await register('regina', email);
  await register('london', email);
  await store.write({ pk: 'USER#' + hash(email), sk: 'CITY#ottawa', item: { slug: 'ottawa', name: 'Ottawa' } });
  await owner('team', { slug, action: 'add', email });
  const { ownershipVersion } = await owner('workspace?slug=' + slug);
  await owner('team', { slug, action: 'transfer', email, ownershipVersion });
  assert.equal((await successor('me')).workspaceCount, 3);
  assert.equal((await owner('me')).workspaceCount, 3);
  await successor('team', { slug, action: 'remove', email: organizer });
  assert.equal((await owner('me')).workspaceCount, 2);
  await successor('team', { slug, action: 'add', email: organizer });
  assert.equal((await owner('me')).workspaceCount, 3);
});

test('concurrent approval and team add cannot both take the last slot, including pre-limit accounts', async () => {
  const { signIn, register, store } = fixture();
  const master = await signIn(admin);
  const owner = await signIn(organizer);
  const pk = 'USER#' + hash(organizer);
  await store.write(
    { pk, sk: 'REQUEST#ottawa', item: { slug: 'ottawa', status: 'approved' } },
    { pk, sk: 'TEAM#halifax', item: { slug: 'halifax' } },
  );
  await owner('city-request', request('winnipeg'));
  await register('edmonton', 'lead@example.com');
  const write = store.write;
  store.write = async (...writes) => {
    if (writes.some(row => row.pk === 'CITIES' && row.sk === 'winnipeg')) {
      store.write = write;
      await master('team', { action: 'add', slug: 'edmonton', email: organizer });
    }
    await write(...writes);
  };
  await master('approve-city', { slug: 'winnipeg' }, 409);
  assert.equal((await store.get('CITIES', 'winnipeg')).status, 'pending');
  assert.equal((await owner('me')).workspaceCount, 3);
});

test('existing assignments above the limit remain accessible but cannot grow', async () => {
  const { signIn, store, register } = fixture();
  const owner = await signIn(organizer);
  for (const slug of ['regina', 'ottawa', 'halifax', 'london']) {
    const city = { slug, name: slug, status: 'approved', email: organizer, version: 'legacy' };
    await store.write(
      { pk: 'CITIES', sk: slug, item: city },
      { pk: 'USER#' + hash(organizer), sk: 'REQUEST#' + slug, item: city },
    );
  }
  assert.equal((await owner('me')).workspaceCount, 4);
  assert.equal((await owner('workspace?slug=london')).owner, true);
  await assert.rejects(register('calgary'), { status: 409, message: limitMessage });
});
