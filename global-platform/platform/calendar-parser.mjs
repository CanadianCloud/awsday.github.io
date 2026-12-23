import { localClock } from './event.mjs';

const invalid = () => { throw new Error('Invalid or incomplete public calendar.'); };
const decode = value => value.replace(/\\([nN,;\\])/g, (_, c) => /[nN]/.test(c) ? ' ' : c);

// Calendar publishers provide individual occurrences. Ignore alarms, attendees,
// organizer addresses and meeting locations. Read descriptions only to find links.
function readEvents(ics) {
  const lines = ics.trim().replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  if (lines.shift()?.toUpperCase() !== 'BEGIN:VCALENDAR' || lines.pop()?.toUpperCase() !== 'END:VCALENDAR') invalid();
  const stack = [];
  const events = new Map();
  let item, zone, cancelled = false;
  for (const line of lines) {
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) invalid();
    const [name, ...params] = line.slice(0, colon).split(';');
    const key = name.toUpperCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'BEGIN') {
      const kind = value.toUpperCase();
      if (kind === 'VCALENDAR' || (kind === 'VEVENT' && stack.length)) invalid();
      if (kind === 'VEVENT') item = {};
      stack.push(kind);
    } else if (key === 'END') {
      const kind = value.toUpperCase();
      if (stack.pop() !== kind) invalid();
      if (kind === 'VEVENT') {
        // A cancellation can be a later revision without dates or a link.
        const id = item.UID ? item.UID + '/' + (item['RECURRENCE-ID'] || '') : Symbol();
        const prior = events.get(id);
        if (!prior || (+item.SEQUENCE || 0) >= (+prior.SEQUENCE || 0)) events.set(id, item);
        item = undefined;
      }
    } else if (!stack.length) {
      if (key === 'METHOD' && value.toUpperCase() === 'CANCEL') cancelled = true;
      if (key === 'X-WR-TIMEZONE') zone = value;
    } else if (item && stack.length === 1) {
      if (key === 'DTSTART' || key === 'DTEND') {
        const tz = params.find(p => /^TZID=/i.test(p))?.slice(5).replace(/^"|"$/g, '');
        item[key] = { value, tz };
      } else if (/^(UID|SEQUENCE|RECURRENCE-ID|CLASS|STATUS|SUMMARY|URL|DESCRIPTION|DURATION)$/.test(key)) {
        item[key] = value;
      }
    }
  }
  if (stack.length) invalid();
  return { zone, events: cancelled ? [] : events.values() };
}

function eventURL(item, provider, groupSlug) {
  const id = /^event_(\d{1,30}|[a-z0-9]{10,40})@meetup\.com$/i.exec(item.UID)?.[1];
  const candidates = [item.URL, ...(decode(item.DESCRIPTION || '').match(/https:\/\/[^\s<>"']+/gi) || [])
    .filter(m => m.length <= 2048).map(m => m.replace(/[.,;)\]]+$/, ''))];
  for (const raw of candidates) {
    if (!raw || raw.length > 2048) continue;
    const url = URL.parse(raw);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) continue;
    if (provider === 'luma' && /^(?:www\.)?(?:luma\.com|lu\.ma)$/.test(url.hostname)) {
      const slug = /^\/(event\/evt-[a-z0-9_-]{1,100}|[a-z0-9_-]{1,200})\/?$/i.exec(url.pathname)?.[1];
      if (slug) return 'https://luma.com/' + slug;
    }
    if (provider === 'meetup' && /^(?:www\.)?meetup\.com$/.test(url.hostname)) {
      const path = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?([a-z0-9_-]{1,160})\/events\/(\d{1,30}|[a-z0-9]{10,40})\/?$/i.exec(url.pathname);
      if (path && (raw === item.URL || !id || id === path[2])) return 'https://www.meetup.com/' + path[1] + '/events/' + path[2] + '/';
    }
  }
  if (provider === 'meetup' && id && groupSlug && /^[a-z0-9_-]{1,160}$/i.test(groupSlug)) {
    return 'https://www.meetup.com/' + groupSlug + '/events/' + id + '/';
  }
}

function instant({ value, tz }, fallback, clocks) {
  const date = /^([1-9]\d{3})(\d{2})(\d{2})(?:T(\d{2})(\d{2})([0-5]\d)?(Z)?)?$/.exec(value);
  if (!date) invalid();
  const [, y, m, d, hh = '00', mm = '00', ss = '00', utc] = date;
  const zone = utc ? 'UTC' : tz || fallback;
  if (!clocks.has(zone)) clocks.set(zone, localClock(zone));
  return clocks.get(zone)(y + '-' + m + '-' + d + 'T' + hh + ':' + mm, 'calendar event') + Number(ss) * 1000;
}

function endTime(item, startAt, zone, clocks) {
  if (item.DTEND) return instant(item.DTEND, zone, clocks);
  if (item.DURATION) {
    const duration = /^P(?:(\d{1,3})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,3})M)?(?:(\d{1,3})S)?)?$/.exec(item.DURATION);
    if (!duration) invalid();
    const [, d = 0, h = 0, m = 0, s = 0] = duration;
    return startAt + (86400 * d + 3600 * h + 60 * m + Number(s)) * 1000;
  }
  if (item.DTSTART.value.length === 8) {
    const value = item.DTSTART.value;
    const next = new Date(Date.UTC(+value.slice(0, 4), +value.slice(4, 6) - 1, +value.slice(6) + 1));
    return instant({ value: next.toISOString().slice(0, 10).replaceAll('-', '') }, zone, clocks);
  }
  return startAt;
}

export function parseCalendar(ics, { provider, groupSlug, timezone, now = Date.now() }) {
  if (!['luma', 'meetup'].includes(provider) || typeof ics !== 'string') invalid();
  const { zone, events } = readEvents(ics);
  const clocks = new Map();
  const upcoming = new Map();
  for (const item of events) {
    if (/^CANCELL?ED$/i.test(item.STATUS) ||
        (item.CLASS && item.CLASS.toUpperCase() !== 'PUBLIC')) continue;
    const title = decode(item.SUMMARY || '').replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 240);
    const url = eventURL(item, provider, groupSlug);
    if (!title || !url || !item.DTSTART) continue;
    try {
      const fallback = zone || timezone || 'UTC';
      const startAt = instant(item.DTSTART, fallback, clocks);
      const startZone = item.DTSTART.value.endsWith('Z') ? 'UTC' : item.DTSTART.tz || fallback;
      const endAt = endTime(item, startAt, startZone, clocks);
      if (endAt <= now || endAt < startAt) continue;
      const day = item.DTSTART.value;
      const allDay = day.length === 8 ? day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6) : '';
      upcoming.set(url + '/' + startAt, { title, url, startAt, endAt, ...(allDay && { allDay }) });
    } catch {
      // A malformed date or unknown TZID should not discard the other listings.
    }
  }
  return [...upcoming.values()].sort((a, b) => a.startAt - b.startAt);
}
