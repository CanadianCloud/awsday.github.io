import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubPublishing } from '../platform/github.mjs';
import { createService } from '../platform/service.mjs';
import { handleInvocation } from '../platform/lambda.mjs';
import { createMemoryStore } from '../platform/storage.mjs';
import { validateEvent } from '../platform/event.mjs';
import { workflow } from '../public/organize/github.js';

const owner = { email: 'owner@example.org' };
const other = { email: 'other@example.org' };
const city = { slug: 'ottawa', version: 'city-1', email: owner.email };
const setup = { slug: city.slug, edition: 'initial', repository: 'Example/Events', branch: 'release/2027' };
const actor = {
  repository: 'example/events', branch: setup.branch, sha: 'a'.repeat(40), repositoryId: '123',
  ownerId: '456', runNumber: '7', runAttempt: '1', runId: '700',
};

async function fixture() {
  const store = createMemoryStore();
  const pk = 'CITY#' + city.slug;
  await store.write(
    { pk: 'CITIES', sk: city.slug, item: city },
    { pk, sk: 'EVENT', item: {
      version: '0',
      event: validateEvent({
        title: 'Ottawa', published: true, roleInfo: { speaker: { instructions: 'Private' } },
        sections: { schedule: { enabled: false } },
      }),
    } });
  const getCity = async slug => store.get('CITIES', slug);
  async function getWorkspace(slug, user) {
    const current = await getCity(slug);
    const { event, version } = await store.get(pk, 'EVENT');
    return { event, revision: version, edition: current.edition || 'initial', owner: current.email === user.email };
  }
  const context = {
    store,
    beforeWrite: () => {},
    workspace: () => getWorkspace(city.slug, owner),
    async changeEvent(changes) {
      const { event, version } = await store.get(pk, 'EVENT');
      await store.write({ pk, sk: 'EVENT', item: { event: { ...event, ...changes }, version: String(Number(version) + 1) } });
    },
  };
  const github = createGitHubPublishing({
    store, getCity, getWorkspace,
    async saveEvent(user, body, writes) {
      assert.equal(user.email, owner.email);
      await context.beforeWrite();
      const event = validateEvent(body.event);
      await store.write({ pk, sk: 'EVENT', version: body.revision, item: {
        event, version: String(Number(body.revision) + 1),
      } }, ...writes);
    },
  });
  return Object.assign(context, github);
}

function patch(grant, fields = { title: 'Updated event' }, claims = {}) {
  return {
    slug: city.slug, actor: { ...actor, ...claims },
    manifest: { format: 'web-v1', connectionId: grant.connectionId, fields },
  };
}

test('GitHub is opt-in per current published edition and limited to the owner or Master Admin', async () => {
  const api = await fixture();
  assert.equal(await api.settings(city, 'initial'), null);
  await assert.rejects(api.configure(other, setup), { status: 403 });
  await assert.rejects(api.configure(owner, { ...setup, branch: '../main' }), { status: 400 });
  await assert.rejects(api.configure(owner, { ...setup, repository: 'invalid' }), { status: 400 });
  await assert.rejects(api.configure(owner, { ...setup, edition: 'old' }), { status: 409 });
  await api.changeEvent({ published: false });
  await assert.rejects(api.configure(owner, setup), { status: 409 });
  await api.changeEvent({ published: true });
  const grant = await api.configure({ ...other, masterAdmin: true }, setup);
  assert.deepEqual(await api.settings(city, 'initial'), grant);
  assert.equal(await api.settings(city, 'past'), null);
  await assert.rejects(api.configure(owner, setup), { status: 409 });
  const yml = workflow(city.slug, grant);
  assert.ok(yml.includes(grant.connectionId));
  assert.match(yml, /branches: \["release\/2027"\]/);
  assert.match(yml, /id-token: write/);
  assert.doesNotMatch(yml, /owner@example.org|Private/);
});

test('repository pins, run order and public fields protect web edits and private data', async () => {
  const api = await fixture();
  const grant = await api.configure(owner, setup);
  for (const bad of [{ branch: 'fork' }, { repository: 'other/events' }, { ownerId: 'NaN' }, { repositoryId: null }]) {
    await assert.rejects(api.publish(patch(grant, undefined, bad)), { status: 403 });
  }
  for (const fields of [{}, { roleInfo: {} }, { applicationOpen: {} }, { published: false },
    { sections: {} }, { rsvpUrl: 'https://example.org' }, { schedule: [{ title: 'No time' }] }]) {
    await assert.rejects(api.publish(patch(grant, fields)), { status: 400 });
  }
  const speakers = Array.from({ length: 80 }, () => ({ name: 'Speaker', bio: 'é'.repeat(750) }));
  await assert.rejects(api.publish(patch(grant, { speakers })), { status: 413 });
  assert.equal((await api.settings(city, 'initial')).bound, false);
  const result = await api.publish(patch(grant));
  assert.equal(result.sha, actor.sha);
  assert.equal((await api.settings(city, 'initial')).bound, true);
  const { event } = await api.workspace();
  assert.equal(event.title, 'Updated event');
  assert.equal(event.roleInfo.speaker.instructions, 'Private');
  assert.equal(event.sections.schedule.enabled, false);
  await api.changeEvent({ title: 'Newer web edit' });
  assert.deepEqual(await api.publish(patch(grant, undefined, { runAttempt: '2' })), result);
  assert.equal((await api.workspace()).event.title, 'Newer web edit');
  for (const changed of [{ ownerId: '555' }, { repositoryId: '999' }]) {
    await assert.rejects(api.publish(patch(grant, undefined, changed)), { status: 403 });
  }
  await assert.rejects(api.publish(patch(grant, { title: 'Conflict' })), { status: 409 });
  await assert.rejects(api.publish(patch(grant, undefined, { runNumber: '6' })), { status: 409 });
  await api.changeEvent({ published: false });
  await assert.rejects(api.publish(patch(grant, undefined, { runNumber: '8', runId: '800' })), { status: 409 });
});

test('disconnect and concurrent web edits block stale runs without partial writes', async () => {
  const api = await fixture();
  const first = await api.configure(owner, setup);
  api.beforeWrite = async () => api.changeEvent({ title: 'Meanwhile' });
  await assert.rejects(api.publish(patch(first)), { status: 409 });
  assert.equal((await api.workspace()).event.title, 'Meanwhile');
  assert.equal((await api.settings(city, 'initial')).bound, false);
  api.beforeWrite = async () => api.configure(owner, { ...setup, version: first.version, disconnect: true });
  await assert.rejects(api.publish(patch(first)), { status: 409 });
  assert.equal(await api.settings(city, 'initial'), null);
  const second = await api.configure(owner, setup);
  assert.notEqual(first.connectionId, second.connectionId);
  await assert.rejects(api.publish(patch(first)), { status: 403 });
  for (const change of [{ ownerEmail: other.email }, { edition: 'next' }, { version: 'city-2' }]) {
    await api.store.write({ pk: 'CITIES', sk: city.slug, item: { ...city, ...change } });
    await assert.rejects(api.publish(patch(second)), { status: 403 });
  }
});

async function session(service, mail, email) {
  const origin = 'http://localhost:8080';
  let cookie;
  async function api(path, data, expected = 200) {
    const response = await service.handle(new Request(origin + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    }));
    const payload = await response.json();
    assert.equal(response.status, expected, path + ': ' + JSON.stringify(payload.error));
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return payload.data;
  }
  await api('login', { email });
  const code = mail.findLast(entry => entry.to === email).body.match(/\b\d{8}\b/)[0];
  await api('verify', { email, code });
  return api;
}

test('a verified workflow updates the same event as the web editor and loses access on rollover and transfer', async () => {
  const mail = [];
  const service = createService({
    store: createMemoryStore(), mailer: { async send(message) { mail.push(message); } },
    loginSecret: 'a-local-secret-for-integration-testing', secureCookies: false,
  });
  const slug = city.slug;
  await service.registerApprovedCity({
    citySlug: slug, cityName: 'Ottawa', email: owner.email,
    id: 'test-ottawa', createdAt: '2026-12-01T00:00:00.000Z',
  });
  const api = await session(service, mail, owner.email);
  const colleague = await session(service, mail, other.email);
  await api('team', { slug, action: 'add', email: other.email });
  const workspacePath = 'workspace?slug=' + slug;
  const workspace = () => api(workspacePath);
  const publishOnWeb = async year => {
    const { edition, revision } = await workspace();
    await api('event', { slug, edition, revision, event: {
      published: true, title: 'Ottawa ' + year, startDate: year + '-05-01',
      roleInfo: { speaker: { instructions: 'Only for speakers' } },
    } });
    return api('github', { ...setup, edition });
  };
  const grant = await publishOnWeb('2027');
  assert.equal((await workspace()).github.connectionId, grant.connectionId);
  assert.ok(!(await colleague(workspacePath)).github);
  await colleague('github', { ...setup, disconnect: true, version: grant.version }, 403);
  await api('publishGitHub', patch(grant), 404);
  const invoke = (current, more = {}) => handleInvocation({
    operation: 'publishGitHub', params: patch(current), ...more,
  }, async () => service);
  const mixed = await invoke(grant, { rawPath: '/api/github' });
  assert.equal(mixed.error.status, 400);
  const saved = await invoke(grant);
  assert.equal(saved.data?.sha, actor.sha, JSON.stringify(saved.error));
  const after = await workspace();
  assert.equal(after.github.bound, true);
  assert.equal(after.event.roleInfo.speaker.instructions, 'Only for speakers');
  const page = await service.getPublicEvent(slug);
  assert.equal(page.event.title, 'Updated event');
  assert.doesNotMatch(JSON.stringify(page), /Only for speakers|connectionId/);
  await api('edition', {
    slug, edition: after.edition, revision: after.revision, year: '2027', nextYear: '2028',
  });
  assert.ok(!(await workspace()).github);
  assert.equal((await invoke(grant)).error.status, 403);
  const next = await publishOnWeb('2028');
  assert.equal((await invoke(grant)).error.status, 403);
  assert.equal((await invoke(next)).data.sha, actor.sha);
  await api('team', { slug, action: 'transfer', email: other.email, ownershipVersion: (await workspace()).ownershipVersion });
  assert.ok(!(await colleague(workspacePath)).github);
  assert.equal((await invoke(next)).error.status, 403);
});
