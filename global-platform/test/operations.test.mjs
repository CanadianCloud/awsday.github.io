import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'halifax';
const workspace = 'workspace?slug=' + slug;
const assignee = 'editor@example.com';
const managerEmail = 'ops@example.com';
const ownerEmail = 'owner@example.com';
const event = { title: 'AWS Community Day', timezone: 'America/Halifax', startDate: '2027-06-13', published: true };
const task = { slug, action: 'create', kind: 'task', title: 'Print badges', assignee, due: '2027-06-12T09:00', notes: 'Private note' };
const meeting = {
  slug, action: 'create', kind: 'meeting', title: 'Final check', assignee,
  start: '2027-06-11T18:00', end: '2027-06-11T19:30', link: 'https://example.org/meet',
  location: 'Room 2', agenda: 'Run through the staffing plan',
};
const shift = {
  slug, action: 'create', kind: 'run', title: 'Registration', assignee: ownerEmail,
  start: '2027-06-13T07:00', end: '2027-06-13T09:30', location: 'Main hall',
};

async function setup() {
  const store = createMemoryStore();
  const mailbox = [];
  const service = createService({
    store, mailer: { async send(item) { mailbox.push(item); } },
    loginSecret: 'committee-test-secret-at-least-thirty-two-characters',
    masterAdminEmail: 'master@example.com', now: () => new Date('2027-06-01T12:00Z'),
  });
  async function signIn(email) {
    let cookie;
    async function api(path, body, status = 200) {
      const request = new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      });
      const response = await service.handle(request, { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, status, path + ' ' + (error || 'succeeded'));
      return data;
    }
    await api('login', { email });
    const code = mailbox.findLast(item => item.to === email).body.match(/\b\d{8}\b/)[0];
    await api('verify', { email, code });
    return api;
  }
  const master = await signIn('master@example.com');
  const owner = await signIn(ownerEmail);
  const manager = await signIn(managerEmail);
  const editor = await signIn(assignee);
  const visitor = await signIn('other@example.com');
  await owner('city-request', {
    slug, name: 'Halifax', country: 'Canada', groupUrl: 'https://example.org/community', leadershipNotes: 'Group leader',
  });
  await master('approve-city', { slug });
  await owner('team', { slug, action: 'add', email: assignee, permissions: ['website'] });
  await owner('team', { slug, action: 'add', email: managerEmail, permissions: ['operations'] });
  await owner('event', { slug, event });
  return { master, owner, manager, editor, visitor, store };
}

test('operations managers delegate tasks and assignees can change only their own progress', async () => {
  const { owner, manager, editor, visitor } = await setup();
  const created = await manager('operations', task);
  assert.equal(created.dueAt, '2027-06-12T12:00:00.000Z');
  assert.equal(created.status, 'open');
  assert.deepEqual((await editor(workspace)).operations, [created]);
  assert.equal((await visitor(workspace)).operations, undefined);
  assert.doesNotMatch(JSON.stringify(await visitor('city?slug=' + slug)), /Print badges|Private note|editor@example/);
  await visitor('operations', task, 403);
  await editor('operations', task, 403);
  await manager('event', { slug, event }, 403);

  const update = { slug, id: created.id, version: created.version, status: 'done' };
  await editor('operations', { ...update, action: 'delete' }, 403);
  await editor('operations', { ...update, action: 'update', assignee, title: 'New task' }, 403);
  const progress = { ...update, action: 'status', title: 'Spoofed', assignee: managerEmail, notes: 'Spoofed' };
  const done = await editor('operations', progress);
  assert.equal(done.status, 'done');
  assert.equal(done.title, task.title);
  assert.equal(done.notes, task.notes);
  assert.equal(done.assignee, assignee);
  assert.equal(done.updatedBy, assignee);
  await manager('operations', progress, 409);
  const moved = await owner('operations', { ...done, slug, action: 'update', status: 'blocked', assignee: ownerEmail });
  await editor('operations', { ...progress, version: moved.version }, 403);
  await manager('operations', { ...moved, slug, action: 'delete' });
  assert.deepEqual((await owner(workspace)).operations, []);
  await manager('operations', { ...moved, slug, action: 'delete' }, 404);
});

test('meeting notes and event-day duties stay separate from the public agenda', async () => {
  const { manager, editor, owner, visitor } = await setup();
  const initial = await manager('operations', meeting);
  const edited = await manager('operations', { ...initial, slug, action: 'update', notes: 'Reserve parking', status: 'done' });
  assert.equal(edited.agenda, meeting.agenda);
  assert.equal(edited.notes, 'Reserve parking');
  await editor('operations', { ...edited, slug, action: 'status', status: 'cancelled' }, 403);
  const duty = await owner('operations', shift);
  assert.equal(duty.location, 'Main hall');
  assert.equal(duty.startAt, '2027-06-13T10:00:00.000Z');
  assert.equal(duty.endAt, '2027-06-13T12:30:00.000Z');
  const committee = await editor(workspace);
  assert.equal(committee.operations.length, 2);
  assert.equal(committee.operations.find(record => record.kind === 'meeting').link, meeting.link);
  assert.doesNotMatch(JSON.stringify(committee.operations), /"pk"|"sk"/);
  assert.doesNotMatch(JSON.stringify(await visitor(workspace)), /Reserve parking|example.org\/meet|Main hall/);
  assert.deepEqual((await visitor('city?slug=' + slug)).event.schedule, []);
});

test('operations reject incorrect local times, unsafe links, missing assignees and invalid states', async () => {
  const { manager, owner } = await setup();
  for (const bad of [
    { start: '2027-03-14T02:30' }, { end: meeting.start }, { start: '2027-02-29T07:00' },
    { start: '' }, { status: 'blocked' }, { kind: '__proto__' }, { title: ' ' },
    { assignee: 'other@example.com' }, { link: 'javascript:bad' }, { link: 'https://u:p@example.org/' },
  ]) await manager('operations', { ...meeting, ...bad }, 400);
  await manager('operations', { ...meeting, timezone: 'Asia/Tokyo' }, 409);
  assert.deepEqual((await owner(workspace)).operations, []);
  const fallback = await manager('operations', { ...task, due: '2027-11-07T01:30' });
  assert.equal(fallback.dueAt, '2027-11-07T04:30:00.000Z');
  await owner('event', { slug, event: { ...event, timezone: '' } });
  await manager('operations', meeting, 409);
  const untimed = await manager('operations', { ...task, due: '' });
  assert.equal(untimed.due, undefined);
  const updated = await manager('operations', { ...fallback, slug, action: 'update', notes: 'Keep the original time' });
  assert.equal(updated.timezone, event.timezone);
  assert.equal(updated.dueAt, fallback.dueAt);
  await owner('event', { slug, event: { ...event, timezone: 'Europe/Paris' } });
  const rescheduled = await manager('operations', { ...updated, slug, action: 'update', timezone: 'Europe/Paris' });
  assert.equal(rescheduled.due, fallback.due);
  assert.equal(rescheduled.dueAt, '2027-11-07T00:30:00.000Z');
});

test('removing a lead while delegating a duty cancels the write', async () => {
  const { owner, store, manager } = await setup();
  const write = store.write;
  store.write = async (...writes) => {
    if (writes.some(op => op.sk.startsWith('OPERATION#'))) {
      store.write = write;
      await owner('team', { slug, action: 'remove', email: assignee });
    }
    return write(...writes);
  };
  await manager('operations', task, 409);
  assert.deepEqual((await owner(workspace)).operations, []);
  await manager('operations', task, 400);
});

test('archiving resets the plan, keeps a private snapshot and rejects stale committee changes', async () => {
  const { master, owner, manager, editor } = await setup();
  const item = await manager('operations', task);
  const { revision, edition } = await owner(workspace);
  await owner('edition', { slug, revision, edition, year: '2027', nextYear: '2028' });
  const archive = workspace + '&year=2027';
  assert.deepEqual((await manager(workspace)).operations, []);
  await manager('operations', { ...task, edition }, 409);
  await owner('operations', { ...item, slug, edition: '2028', action: 'delete' }, 404);
  await editor(archive, undefined, 403);
  await manager(archive, undefined, 403);
  assert.deepEqual((await owner(archive)).operations, [item]);
  assert.deepEqual((await master(archive)).operations, [item]);
  const fresh = await manager('operations', { ...task, edition: '2028', due: '' });
  assert.deepEqual((await owner(workspace)).operations, [fresh]);
  assert.doesNotMatch(JSON.stringify(await owner('city?slug=' + slug + '&year=2027')), /Print badges/);
});
