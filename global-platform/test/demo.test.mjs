import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemo } from '../platform/demo.mjs';
import { createMemoryStore, WriteConflict } from '../platform/storage.mjs';
import { checkVersion, eventKey } from '../platform/editions.mjs';
import { validateEvent } from '../platform/event.mjs';

const user = { email: 'owner@example.org' };
const status = n => error => error.status === n;
const source = { pk: 'CITIES', sk: 'london', slug: 'london', name: 'London',
  email: user.email, status: 'approved', version: 'one', edition: '2027' };
const target = { ...source, sk: 'ottawa', slug: 'ottawa', name: 'Ottawa', edition: '2028' };
const pk = eventKey(target);
const sourcePk = eventKey(source);
const copy = { slug: 'ottawa', edition: '2028', action: 'copy', source: 'london' };

async function setup() {
  const store = createMemoryStore();
  const getCity = slug => store.get('CITIES', slug);
  const getOrganizer = async slug => {
    const city = await getCity(slug);
    return { city, guards: [checkVersion(city)] };
  };
  const { update } = createDemo({ store, getCity, getOrganizer });
  await store.write(
    { pk: 'CITIES', sk: 'london', item: source },
    { pk: 'CITIES', sk: 'ottawa', item: target },
    { pk: 'CITY#ottawa', sk: 'PUBLIC_EVENT', item: { version: 'unchanged', event: { comingSoon: true } } },
    { pk: sourcePk, sk: 'EVENT', item: { version: 'old-event', event: validateEvent({
      title: 'Source city event', published: true, timezone: 'Europe/London', startDate: '2027-08-02',
      summary: 'Private sponsor address', applicationOpen: { speaker: true },
      sections: { schedule: { enabled: false, until: '2027-08-02T09:00' } },
      roleInfo: { speaker: { chatUrl: 'https://example.org/invite', instructions: 'Private logistics' } },
      rooms: [{ name: 'Main hall', streamUrl: 'https://example.org/private' }, { name: 'secret@example.org' }],
      schedule: [{ title: 'Private original', start: '10:00', speaker: 'Personal name', room: 'Main hall',
        streamUrl: 'https://example.org/stream', date: '2027-08-02', id: 'original' }],
      speakers: [{ name: 'Personal name' }], sponsors: [{ name: 'Personal company' }],
    }) } },
    { pk: sourcePk, sk: 'CFP_SETTINGS', item: { version: 'old-form', lateHash: 'invitation', notify: true,
      share: true, receipt: true, color: '#128312', maxSubmissions: 3, instructions: 'Private logistics',
      fields: [{ id: 'topic', label: 'Topic', scope: 'session', type: 'text', public: true, review: true },
        { id: 'private', label: 'Write to secret@example.org', scope: 'session', type: 'text' }] } },
    { pk: sourcePk, sk: 'APPLICATION#1', item: { email: 'personal@example.org' } },
  );
  return { store, update };
}

test('copying a setup creates a closed private template and excludes people, secrets and scheduled dates', async () => {
  const { store, update } = await setup();
  await update(user, copy);
  const { event } = await store.get(pk, 'EVENT');
  assert.equal(event.title, 'AWS Community Day Ottawa');
  assert.equal(event.published, false);
  assert.equal(event.timezone, 'Europe/London');
  assert.equal(event.schedule[0].start, '10:00');
  assert.equal(event.schedule[0].title, 'Session 1');
  assert.equal(event.schedule[0].room, 'Main hall');
  assert.deepEqual(event.sections.schedule, { enabled: false, from: '', until: '' });
  assert.equal(event.applicationOpen.speaker, false);
  const settings = await store.get(pk, 'CFP_SETTINGS');
  assert.equal(settings.maxSubmissions, 3);
  assert.equal(settings.color, '#128312');
  assert.equal(settings.fields.length, 1);
  assert.ok(!settings.notify && !settings.receipt && !settings.share && !settings.fields[0].public && !settings.fields[0].review);
  assert.doesNotMatch(JSON.stringify(await store.list(pk)), /personal|private|example.org|invitation|2027|original/i);
  assert.equal((await store.get('CITY#ottawa', 'PUBLIC_EVENT')).version, 'unchanged');
  assert.equal(await store.get('PUBLISHED', 'ottawa'), null);
  await assert.rejects(update(user, copy), status(409));
});

test('the actual owner must own both sites throughout a copy, with an unchanged current edition', async () => {
  const { store, update } = await setup();
  await assert.rejects(update({ email: 'other@example.org', masterAdmin: true }, copy), status(403));
  await assert.rejects(update(user, { ...copy, edition: '2027' }), status(409));
  await assert.rejects(update(user, { ...copy, source: 'ottawa' }), status(400));
  const write = store.write;
  store.write = async (...writes) => {
    store.write = write;
    await write({ pk: 'CITIES', sk: source.slug, item: { ...source, version: 'changed', ownerEmail: 'new@example.org' } });
    return write(...writes);
  };
  await assert.rejects(update(user, copy), WriteConflict);
  await assert.rejects(update(user, copy), status(403));
  assert.deepEqual(await store.list(pk), []);
});

test('example creation is explicit, never replaces an existing form or draft, and uses the correct year', async () => {
  const { store, update } = await setup();
  await assert.rejects(update(user, { slug: target.slug, edition: target.edition }), status(400));
  await store.write({ pk, sk: 'CFP_SETTINGS', item: { version: 'original', maxSubmissions: 2 } });
  const result = await update(user, { ...copy, action: 'sample' });
  assert.equal(result.keptForm, true);
  assert.equal((await store.get(pk, 'CFP_SETTINGS')).maxSubmissions, 2);
  const { event } = await store.get(pk, 'EVENT');
  assert.ok(event.startDate.startsWith('2028-'));
  assert.equal(event.published, false);
  assert.equal(event.schedule.length, 5);
  assert.equal(event.speakers.length, 0);
  assert.ok(Object.values(event.applicationOpen).every(value => !value));
  await assert.rejects(update(user, { ...copy, action: 'sample' }), status(409));
});
