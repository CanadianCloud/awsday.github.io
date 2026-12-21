import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, localClock, publicEvent, text } from './event.mjs';
import { checkEdition, checkVersion, eventKey, must, permissionsOf } from './editions.mjs';
import { speakerPublic } from './speakers.mjs';

const key = 'MEETUPS';
const pageLimit = 120;

function talk(row) {
  if (row.spam || row.role !== 'speaker') return null;
  const { speaker } = speakerPublic(row);
  if (!speaker) return null;
  const co = (row.coSpeakers || []).filter(person => person.acceptedAt).map(person => person.name);
  return { id: hash('meetup-' + row.id), title: row.title, speaker: [speaker.name, ...co].join(', ') };
}

// The calendar advances in wall time. A weekly meetup remains at 18:00
// when the event's time zone switches between standard and daylight time.
function shift(value, repeat, index) {
  if (!index) return value;
  const stamp = new Date(value + ':00Z');
  if (repeat === 'monthly') {
    const day = stamp.getUTCDate();
    stamp.setUTCDate(1);
    stamp.setUTCMonth(stamp.getUTCMonth() + index);
    const last = new Date(Date.UTC(stamp.getUTCFullYear(), stamp.getUTCMonth() + 1, 0)).getUTCDate();
    stamp.setUTCDate(Math.min(last, day));
  } else {
    stamp.setUTCDate(stamp.getUTCDate() + index * (repeat === 'weekly' ? 7 : 14));
  }
  return stamp.toISOString().slice(0, 16);
}

function when(start, end, timezone) {
  const instant = localClock(timezone);
  const startAt = instant(start, 'meetup start');
  const endAt = instant(end, 'meetup end');
  must(endAt > startAt && endAt - startAt <= 24 * 3600000, 400,
    'Choose an end time after the start, within 24 hours.');
  return { start, end, timezone, startAt, endAt };
}

function details(body, talks) {
  const url = text(body.url, 'meetup link', 700);
  if (url) {
    const parsed = URL.parse(url);
    must(parsed?.protocol === 'https:' && !parsed.username && !parsed.password, 400, 'Use a public HTTPS meetup link.');
  }
  const selected = body.talks ?? [];
  must(Array.isArray(selected) && selected.length <= 12 && selected.every(id => talks.some(item => item.id === id)),
    400, 'Choose up to 12 confirmed talks.');
  return {
    title: text(body.title, 'meetup title', 140, true), venue: text(body.venue, 'venue', 180),
    notes: text(body.notes, 'public notes', 1000), url, visible: body.visible === true, talks: [...new Set(selected)],
  };
}

function sorted(items, now) {
  return items.map(item => ({ ...item, past: item.endAt <= +now }))
    .sort((a, b) => Number(a.past) - Number(b.past) || (a.past ? b.startAt - a.startAt : a.startAt - b.startAt));
}

function order(items) {
  const byTime = [...items].sort((a, b) => a.startAt - b.startAt);
  for (let i = 1; i < byTime.length; i++) {
    must(byTime[i - 1].endAt <= byTime[i].startAt, 409, 'A meetup is already planned for that time.');
  }
  return byTime;
}

export function createMeetups({ store, getCity, getOrganizer, now }) {
  const talksFor = async pk => (await store.list(pk, 'APPLICATION#')).map(talk).filter(Boolean);

  async function workspace({ pk, member, event, applicationRows }) {
    if (!permissionsOf(member).includes('website')) return;
    const plan = await store.get(pk, key);
    const talks = applicationRows ? applicationRows.map(talk).filter(Boolean) : await talksFor(pk);
    return {
      enabled: !!plan?.enabled, version: plan?.version ?? null,
      items: sorted(plan?.items ?? [], now()), talks, timezone: event?.timezone,
    };
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    must(permissionsOf(member).includes('website'), 403, 'Website editor access is required for meetups.');
    checkEdition(city, body);
    const pk = eventKey(city);
    const [current, saved] = await Promise.all([store.get(pk, key), store.get(pk, 'EVENT')]);
    must(body.version === (current?.version ?? null), 409, 'Your meetup plan changed. Refresh to continue.');
    must(saved?.event, 409, 'Save your event before planning a meetup.');
    let enabled = current?.enabled ?? false;
    const items = [...(current?.items ?? [])];
    const index = items.findIndex(item => item.id === body.id);
    const existing = items[index];
    if (body.action === 'mode') {
      must(typeof body.enabled === 'boolean', 400, 'Choose whether to show meetups.');
      enabled = body.enabled;
    } else if (body.action === 'delete') {
      must(existing, 404, 'Meetup not found.');
      items.splice(index, 1);
    } else {
      must(body.action === 'save', 400, 'Choose a meetup action.');
      if (body.id != null) must(existing, 404, 'Meetup not found.');
      const zone = existing?.timezone ?? saved.event.timezone;
      must(zone && (!body.timezone || body.timezone === zone), 409, 'Set or refresh the event time zone first.');
      const repeat = body.repeat || 'once';
      const count = repeat === 'once' ? 1 : body.count;
      must(['once', 'weekly', 'fortnightly', 'monthly'].includes(repeat) && Number.isInteger(count) &&
        count >= 1 && count <= 24 && (!existing || count === 1), 400, 'Choose up to 24 occurrences when adding a meetup.');
      must(items.length + count - Number(!!existing) <= pageLimit, 400, 'Use up to 120 meetups per edition.');
      const detail = details(body, await talksFor(pk));
      const first = when(text(body.start, 'start time', 16, true), text(body.end, 'end time', 16, true), zone);
      if (existing) items.splice(index, 1);
      for (let i = 0; i < count; i++) {
        const start = shift(first.start, repeat, i);
        const end = shift(first.end, repeat, i);
        items.push({ id: existing?.id || randomUUID(), ...detail, ...when(start, end, zone) });
      }
    }
    const item = { enabled, items: order(items), version: randomUUID() };
    must(Buffer.byteLength(JSON.stringify(item)) < 330_000, 413, 'Shorten the meetup plan before saving.');
    await store.write(...guards, checkVersion(saved), { pk, sk: key, version: body.version, item });
    return { enabled, version: item.version };
  }

  async function publicList(slug) {
    const city = await getCity(citySlug(slug));
    const pk = eventKey(city);
    const plan = await store.get(pk, key);
    if (!plan?.enabled) return [];
    const event = (await store.get(pk, 'EVENT'))?.event;
    if (!event?.published) return [];
    // Use the same server clock and windows as the main schedule. Never
    // materialize a speaker's name in the meetup plan or reveal its row ID.
    const at = now();
    const probe = publicEvent({ ...event, schedule: [{}], speakers: [{}] }, at);
    const featured = plan.items.some(item => item.visible && item.talks.length);
    const talks = featured && probe.schedule.length && probe.speakers.length ? await talksFor(pk) : [];
    const index = new Map(talks.map(item => [item.id, item]));
    return sorted(plan.items.filter(item => item.visible), at).map(({ id, title, venue, url, notes, start, end, timezone, past, talks }) => ({
      id, title, venue, url, notes, start, end, timezone, past,
      sessions: talks.map(id => index.get(id)).filter(Boolean).map(({ speaker, title }) => ({ speaker, title })),
    }));
  }

  return { workspace, update, publicList };
}
