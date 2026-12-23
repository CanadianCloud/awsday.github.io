import { Problem, text } from './event.mjs';
import { providerFor } from './event-links.mjs';
import { parseCalendar } from './calendar-parser.mjs';
import { eventbriteEvents } from './eventbrite.mjs';

const calendarId = /^cal-[A-Za-z0-9_-]{5,80}$/;
const lumaPage = /^(?:www\.)?(?:luma\.com|lu\.ma)$/;
const lumaApi = /^api\.(?:luma\.com|lu\.ma)$/;
const meetup = /^(?:www\.)?meetup\.com$/;
const badSource = message => { throw new Problem(400, message); };

export function sourceFor(value) {
  const raw = text(value, 'calendar URL', 700, true);
  const url = URL.parse(raw.replace(/^webcal:\/\//i, 'https://'));
  const provider = url && providerFor(url.href);
  if (!provider) badSource('Use a public HTTPS calendar or group link from a supported event site.');
  const path = url.pathname.replace(/\/+$/, '');
  if (provider === 'Meetup') {
    const slug = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?([a-z0-9_-]{1,160})(?:\/events(?:\/(?:ical|calendar|upcoming))?)?$/i.exec(path)?.[1];
    if (!meetup.test(url.hostname) || !slug || /^(?:find|events|members|account|login|register|topics)$/i.test(slug)) {
      badSource('Paste the Meetup group page, not a single event or RSVP feed.');
    }
    return { provider, groupSlug: slug, url: 'https://www.meetup.com/' + slug + '/' };
  }
  if (provider === 'Luma') {
    const feed = lumaApi.test(url.hostname) && path === '/ics/get' && url.searchParams.get('entity') === 'calendar';
    const id = feed ? url.searchParams.get('id') : lumaPage.test(url.hostname) && path.match(/^\/calendar\/([^/]+)$/)?.[1];
    if (calendarId.test(id)) return { provider, calendarId: id, url: 'https://luma.com/calendar/' + id };
    if (!lumaPage.test(url.hostname) || !/^\/[a-z0-9_-]{1,160}$/i.test(path)) {
      badSource('Paste a public Luma calendar page or its calendar subscription link. Personal feeds are private.');
    }
    return { provider, url: 'https://luma.com' + path };
  }
  if (provider === 'Eventbrite') {
    const organizerId = /^\/o\/(?:[^/]+-)?(\d{1,30})$/.exec(path)?.[1];
    if (!organizerId) badSource('Use the Eventbrite organizer profile with /o/ in the address.');
    return { provider, organizerId, url: url.origin + path };
  }
  if (!path && url.hostname.replace(/^www\./, '').split('.').length < 3) badSource('Enter your organizer page, not the provider home page.');
  return { provider, linkOnly: true, url: url.origin + path };
}

// Build each request from a fixed host and validated identifier. A redirect may
// switch between a provider's canonical hosts, never to another site or path.
async function download(address, hosts, fetcher, signal) {
  let url = new URL(address);
  const limit = 2_000_000;
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await fetcher(url.href, { signal, redirect: 'manual', headers: { 'User-Agent': 'AWSDay-Calendar/1.0 (+https://awsday.org/)' } });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const target = new URL(response.headers.get('location') || '', url);
      if (target.protocol !== 'https:' || target.username || target.password || target.port || !hosts.test(target.hostname) ||
          target.pathname.replace(/\/$/, '') !== url.pathname.replace(/\/$/, '') || target.search !== url.search) break;
      url = target;
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      break;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > limit) throw new Error('Calendar too large.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Calendar unavailable.');
}

async function resolveLuma(url, fetcher, signal) {
  const html = await download(url, lumaPage, fetcher, signal);
  const data = html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
  if (!data) throw new Error('Calendar metadata unavailable.');
  const page = JSON.parse(data)?.props?.pageProps?.initialData?.data;
  if (page?.event || !calendarId.test(page?.calendar?.api_id)) {
    badSource('Use the Luma calendar page or its Add iCal Subscription link, not an individual event.');
  }
  return page.calendar.api_id;
}

// Credentials are provisioned outside the site, scoped to both the city and
// organizer. No browser, workspace row or error message receives the token.
export function eventbriteCredentials(raw) {
  return async (slug, id) => {
    if (!raw) return null;
    const key = slug + '/' + id;
    const connections = JSON.parse(raw);
    if (!Object.hasOwn(connections, key)) return null;
    const { token, organizationId } = connections[key];
    if (!token || !organizationId) throw new Error('Incomplete Eventbrite connection.');
    return { token, organizationId };
  };
}

export async function pullSource(source, { slug, timezone, now, fetcher, credentials, signal }) {
  const options = { timezone, now };
  if (source.provider === 'Luma') {
    const id = source.calendarId || await resolveLuma(source.url, fetcher, signal);
    const data = await download('https://api.lu.ma/ics/get?entity=calendar&id=' + id, lumaApi, fetcher, signal);
    return { calendarId: id, items: parseCalendar(data, { ...options, provider: 'luma' }) };
  }
  if (source.provider === 'Meetup') {
    const data = await download('https://www.meetup.com/' + source.groupSlug + '/events/ical/', meetup, fetcher, signal);
    return { items: parseCalendar(data, { ...options, groupSlug: source.groupSlug, provider: 'meetup' }) };
  }
  if (source.provider === 'Eventbrite') {
    const items = await eventbriteEvents({ slug, organizerId: source.organizerId, now, signal, fetcher, credentials });
    if (items) return { items };
  }
  return { linkOnly: true, items: [] };
}
