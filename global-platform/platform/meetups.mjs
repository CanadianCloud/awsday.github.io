import { randomUUID } from 'node:crypto';
import { Problem, citySlug, text } from './event.mjs';
import { checkEdition, checkVersion, cityKey, eventKey, must, permissionsOf } from './editions.mjs';
import { hash } from './auth.mjs';
import { eventKeyFor } from './event-links.mjs';
import { pullSource, sourceFor } from './calendar-sources.mjs';

// The calendar belongs to the city. The old edition-specific MEETUPS records
// remain intact and read-only. They must never become inputs to a fetch.
const key = 'COMMUNITY_CALENDARS';
const index = 'COMMUNITY_CALENDAR_DUE';
const hour = 3_600_000;
const retry = 15 * 60_000;
const canSync = source => !source.linkOnly || source.provider === 'Eventbrite';

function identity(source) {
  if (source.calendarId) return 'luma:' + source.calendarId;
  if (source.organizerId) return 'eventbrite:' + source.organizerId;
  return source.url.toLowerCase();
}

function listings(plan, event, now) {
  const reserved = eventKeyFor(event?.rsvpUrl);
  const seen = new Set();
  const hidden = new Set(plan.hidden);
  const result = [];
  for (const source of plan.sources) {
    if (!source.successAt || source.successAt < now - 24 * hour) continue;
    for (const entry of source.items) {
      const key = eventKeyFor(entry.url);
      if (entry.endAt <= now || key === reserved) continue;
      const id = hash(key + '@' + entry.startAt);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push({ ...entry, id, provider: source.provider, hidden: hidden.has(id) });
    }
  }
  return result.sort((a, b) => a.startAt - b.startAt || a.title.localeCompare(b.title));
}

function publicLinks(plan, event) {
  const reserved = eventKeyFor(event?.rsvpUrl);
  return plan.sources.filter(source => eventKeyFor(source.url) !== reserved)
    .map(({ provider, url, label }) => ({ provider, url, label }));
}

export function createMeetups({ store, getCity, getOrganizer, auth, now, fetcher = fetch, credentials = async () => null }) {
  async function workspace({ pk, city, member, archived, event }) {
    if (!permissionsOf(member).includes('website')) return;
    const [plan, old] = await Promise.all([
      archived ? null : store.get(cityKey(city.slug), key), store.get(pk, 'MEETUPS'),
    ]);
    const legacy = (old?.items ?? []).map(({ title, start, url }) => ({ title, start, url }));
    if (archived) return { legacy };
    const items = plan ? listings(plan, event, +now()) : [];
    return {
      version: plan?.version ?? null, enabled: !!plan?.enabled, legacy, items,
      timezone: event?.timezone || plan?.timezone || 'UTC',
      suggestedUrl: plan?.sources.length ? '' : city.groupUrl || '',
      sources: (plan?.sources ?? []).map(({ items, calendarId, groupSlug, organizerId, ...info }) => info),
    };
  }

  async function refresh(source, slug, timezone, at, adding = false) {
    try {
      const pulled = await pullSource(source, {
        slug, timezone, now: at, fetcher, credentials, signal: AbortSignal.timeout(6_000),
      });
      const { items, ...metadata } = pulled;
      const filter = source.filter.toLowerCase();
      const matches = items.filter(row => row.title.toLowerCase().includes(filter));
      // Bound by bytes as well as count, including long multi-byte titles.
      const kept = [];
      let bytes = 0;
      for (const row of matches) {
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (kept.length >= 150 || bytes > 47_000) break;
        kept.push(row);
      }
      return { ...source, ...metadata, items: kept, truncated: kept.length < matches.length,
        checkedAt: at, successAt: pulled.linkOnly ? null : at, failed: false, linkOnly: !!pulled.linkOnly };
    } catch (error) {
      if (adding && error instanceof Problem) throw error;
      // Keep only the last successful snapshot. Never expose HTTP error bodies,
      // partial results, private URL parameters or server credentials.
      return { ...source, checkedAt: at, failed: true, linkOnly: false };
    }
  }

  async function write(city, plan, guards) {
    const slug = city.slug;
    const version = randomUUID();
    const item = { ...plan, version };
    const due = item.sources.filter(canSync).map(s => s.checkedAt + (s.failed ? retry : hour));
    const queue = { pk: index, sk: slug };
    if (plan.enabled && due.length) queue.item = { due: Math.min(...due) };
    must(Buffer.byteLength(JSON.stringify(item)) < 340_000, 413, 'Narrow a calendar using a title filter.');
    await store.write(...guards, { pk: cityKey(slug), sk: key, version: plan.version, item }, queue);
    return { version, enabled: item.enabled };
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    must(permissionsOf(member).includes('website'), 403, 'Website editor access is required for community events.');
    checkEdition(city, body);
    const [current, saved] = await Promise.all([store.get(cityKey(city.slug), key), store.get(eventKey(city), 'EVENT')]);
    const plan = current || { enabled: false, sources: [], hidden: [], version: null };
    must(body.version === plan.version, 409, 'The calendars changed. Refresh before continuing.');
    const at = +now();
    plan.timezone = saved?.event?.timezone || plan.timezone || 'UTC';
    const sources = plan.sources;
    const pos = sources.findIndex(s => s.id === body.id);
    if (body.action === 'mode') {
      must(typeof body.enabled === 'boolean' && sources.length, 400, 'Connect a calendar first.');
      plan.enabled = body.enabled;
    } else if (body.action === 'remove') {
      must(pos >= 0, 404, 'Calendar not found.');
      sources.splice(pos, 1);
      if (!sources.length) plan.enabled = false;
    } else if (body.action === 'visibility') {
      const entry = listings(plan, saved?.event, at).find(item => item.id === body.id);
      must(entry && typeof body.hidden === 'boolean', 400, 'Choose a current event.');
      plan.hidden = plan.hidden.filter(id => id !== entry.id);
      if (body.hidden) plan.hidden.push(entry.id);
    } else if (body.action === 'connect' || body.action === 'refresh') {
      const adding = body.action === 'connect';
      if (adding) must(sources.length < 6, 400, 'Use up to six community calendars per city.');
      else must(pos >= 0 && canSync(sources[pos]), 400, 'Choose a connected calendar.');
      const source = adding ? {
        ...sourceFor(body.url), id: randomUUID(), label: text(body.label, 'link label', 80),
        filter: text(body.filter, 'title filter', 80), items: [],
      } : sources[pos];
      if (adding) must(!sources.some(s => identity(s) === identity(source) || s.url === source.url),
        409, 'This calendar is already connected.');
      await auth.takeLimit('calendar', city.slug, 30);
      const fresh = await refresh(source, city.slug, plan.timezone, at, adding);
      if (adding) {
        if (fresh.calendarId) must(!sources.some(s => s.calendarId === fresh.calendarId), 409, 'This calendar is already connected.');
        sources.push(fresh);
      } else sources[pos] = fresh;
    } else throw new Problem(400, 'Choose a calendar action.');
    // Retain hidden choices across temporary outages, including after the
    // stale-display deadline. A successful removal drops obsolete choices.
    prune(plan, at);
    return write(city, plan, guards);
  }

  function prune(plan, at) {
    const active = new Set(plan.sources.flatMap(s => s.items.filter(e => e.endAt > at)
      .map(e => hash(eventKeyFor(e.url) + '@' + e.startAt))));
    plan.hidden = plan.hidden.filter(id => active.has(id));
  }

  async function publicList(slug) {
    const pk = cityKey(citySlug(slug));
    const plan = await store.get(pk, key);
    if (!plan?.enabled) return null;
    const city = await getCity(slug);
    const event = (await store.get(eventKey(city), 'EVENT'))?.event;
    // Match against the unfiltered RSVP URL, even when its button is hidden.
    const items = listings(plan, event, +now()).filter(row => !row.hidden)
      .map(({ title, url, startAt, provider, allDay }) => ({ title, url, startAt, provider, allDay }));
    return { items, links: publicLinks(plan, event), timezone: event?.timezone || plan.timezone };
  }

  // The scheduler reads a compact due-time index. No public request triggers a
  // third-party fetch. Version guards discard stale work after edits or rollover.
  async function syncDue() {
    const at = +now();
    const due = (await store.list(index)).filter(row => row.due <= at).sort((a, b) => a.due - b.due).slice(0, 8);
    const results = await Promise.allSettled(due.map(async ({ sk: slug }) => {
      const [city, plan] = await Promise.all([getCity(slug), store.get(cityKey(slug), key)]);
      if (!plan?.enabled) return;
      const saved = await store.get(eventKey(city), 'EVENT');
      plan.timezone = saved?.event?.timezone || plan.timezone;
      plan.sources = await Promise.all(plan.sources.map(source =>
        canSync(source) && source.checkedAt + (source.failed ? retry : hour) <= at
          ? refresh(source, slug, plan.timezone, at) : source));
      prune(plan, at);
      await write(city, plan, [checkVersion(city)]);
    }));
    return { checked: due.length, conflictsOrErrors: results.filter(r => r.status === 'rejected').length };
  }

  return { workspace, update, publicList, syncDue };
}
