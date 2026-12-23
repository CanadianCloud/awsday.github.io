import { providerFor } from './event-links.mjs';

const pageSize = 50;
const maxPages = 10;
const maxBytes = 2 * 1024 * 1024;
const numericId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value);
const fail = () => { throw new Error('Could not refresh Eventbrite listings.'); };

async function readPage(response) {
  if (response.status !== 200 || response.redirected || !response.body ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')) ||
      Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    fail();
  }
  // Bound the decoded response even when Content-Length is absent or compressed.
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) fail();
    chunks.push(chunk);
  }
  const { events, pagination } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(events) || events.length > pageSize ||
      typeof pagination?.has_more_items !== 'boolean') fail();
  return { events, pagination };
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  // Date.parse may roll a nonexistent day into the following month.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN;
}

function listing(event, organizerId, organizationId, now) {
  // Organization credentials can also see private events and other organizers.
  if (!event || typeof event !== 'object' || Array.isArray(event)) fail();
  if (event.organizer_id !== organizerId ||
      (event.organization_id != null && event.organization_id !== organizationId) ||
      event.status !== 'live' || event.listed !== true || event.invite_only ||
      event.password || event.is_private || event.is_series_parent) return;
  const startAt = timestamp(event.start?.utc);
  const endAt = timestamp(event.end?.utc);
  if (!(startAt < endAt && endAt > now)) return;
  if (typeof event.name?.text !== 'string' || typeof event.url !== 'string' || event.url.length > 2048) return;
  const title = event.name.text.replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 240);
  const url = URL.parse(event.url);
  if (!title || !url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^\/e\/[^/]+\/?$/.test(url.pathname) || providerFor(url.href) !== 'Eventbrite') return;
  return { title, url: url.origin + url.pathname, startAt, endAt };
}

export async function eventbriteEvents({
  slug, organizerId, now = Date.now(), signal = AbortSignal.timeout(8000), fetcher = fetch, credentials,
}) {
  try {
    if (!numericId(organizerId) || !Number.isFinite(now)) fail();
    signal.throwIfAborted();
    const account = await credentials(slug, organizerId, signal);
    if (account === null) return null;
    const { organizationId, token } = account;
    if (!numericId(organizationId) || typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token)) fail();

    const url = new URL('https://www.eventbriteapi.com/v3/organizations/' + organizationId + '/events/');
    url.search = new URLSearchParams({
      organizer_filter: organizerId, status: 'live', time_filter: 'current_future', page_size: String(pageSize),
    });
    const results = new Map();
    const cursors = new Set();
    for (let page = 1; page <= maxPages; page++) {
      signal.throwIfAborted();
      const { events, pagination } = await readPage(await fetcher(url.href, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
        redirect: 'error', signal,
      }));
      for (const event of events) {
        const item = listing(event, organizerId, organizationId, now);
        if (item) results.set(item.url + '/' + item.startAt, item);
      }
      if (!pagination.has_more_items) return [...results.values()].sort((a, b) => a.startAt - b.startAt);
      const cursor = pagination.continuation;
      if (!events.length || typeof cursor !== 'string' || !cursor || cursor.length > 4096 || cursors.has(cursor)) fail();
      cursors.add(cursor);
      url.searchParams.set('continuation', cursor);
    }
    // A truncated snapshot must not replace the last complete calendar.
    fail();
  } catch {
    // Never expose credential lookup errors, provider responses or request headers.
    fail();
  }
}
