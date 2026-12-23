import { providerFor } from './event-links.mjs';

export const roles = ['volunteer', 'sponsor', 'speaker'];
const sectionNames = ['summary', 'dates', 'rsvp', 'venue', 'schedule', 'speakers', 'sponsors', 'photos', ...roles];

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function text(value, label, limit, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new Problem(400, `Enter a valid ${label}.`);
  const result = value.trim();
  if (required && !result) throw new Problem(400, `Enter a ${label}.`);
  if (result.length > limit) throw new Problem(400, `${label} must be ${limit} characters or fewer.`);
  return result;
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Problem(400, `Enter valid ${label}.`);
  }
  return value;
}

function list(value, label, limit, map) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) {
    throw new Problem(400, `${label} must be a list of up to ${limit} items.`);
  }
  return value.map((item) => map(object(item, `${label} entries`)));
}

export function citySlug(value) {
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) {
    throw new Problem(400, 'Use a city address with lowercase letters, numbers and hyphens.');
  }
  const reserved = ['www', 'api', 'admin', 'mail', 'smtp', 'portal', 'app', 'autodiscover', 'autoconfig', 'static', 'assets', 'cdn', 'status', 'account'];
  if (reserved.includes(value)) throw new Problem(400, 'Choose a different city address.');
  return value;
}

// Match the app's infrastructure reservations without locking existing city
// teams out of workspaces created before these names were protected.
export function newCitySlug(value) {
  const slug = citySlug(value);
  const reserved = ['auth', 'dev', 'dns', 'ftp', 'help', 'ns1', 'ns2', 'sso', 'support', 'test',
    'events', 'postmaster', 'abuse', 'security', 'info', 'privacy', 'no-reply', 'noreply', 'mailer-daemon',
    'webmaster', 'hostmaster', 'billing', 'notifications', 'bounces', 'dmarc', 'root'];
  if (reserved.includes(slug) || slug.startsWith('xn--')) throw new Problem(400, 'Choose a different city address.');
  return slug;
}

export function emailAddress(value) {
  const email = text(value, 'email address', 254, true).toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email)) {
    throw new Problem(400, 'Enter a valid email address.');
  }
  return email;
}

export function applicationRole(value) {
  if (!roles.includes(value)) throw new Problem(400, 'Choose volunteer, sponsor or speaker.');
  return value;
}

function link(value, label, registration = false) {
  const raw = text(value, label, 700);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const isAllowedHost = !registration || providerFor(url.href);
    if (url.protocol === 'https:' && !url.username && !url.password && isAllowedHost) return url.href;
  } catch {
    // The shared validation message applies to both malformed and disallowed links.
  }
  if (registration) throw new Problem(400, 'Use an HTTPS link from a supported registration site such as Luma, Meetup, Eventbrite or Humanitix.');
  throw new Problem(400, `${label} must be a valid HTTPS link.`);
}

function date(value, label) {
  const raw = text(value, label, 10);
  if (!raw) return '';
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== raw) {
    throw new Problem(400, `Use a valid date for ${label}.`);
  }
  return raw;
}

function time(value, label, required) {
  const raw = text(value, label, 5, required);
  if (raw && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) {
    throw new Problem(400, `Use a valid time for ${label}.`);
  }
  return raw;
}

function timezone(value) {
  const raw = text(value, 'timezone', 80);
  if (!raw) return '';
  try {
    new Intl.DateTimeFormat('en', { timeZone: raw });
  } catch {
    throw new Problem(400, 'Enter an IANA timezone such as America/Vancouver.');
  }
  if (raw.startsWith('+') || raw.startsWith('-')) throw new Problem(400, 'Enter an IANA timezone such as America/Vancouver.');
  return raw;
}

// Translate minute-precision local editor values into instants. Sampling both
// sides of a possible clock change lets us reject gaps and choose the first
// occurrence of a repeated minute, so a deadline cannot reopen in the fall.
export function localClock(zone) {
  let formatter;
  function wallTime(instant) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  }
  return (value, label) => {
    if (!zone) throw new Problem(400, 'Set an event time zone before scheduling a section.');
    if (!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
      throw new Problem(400, 'Use a valid local date and time for ' + label + '.');
    }
    const target = Date.parse(value + ':00Z');
    if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 16) !== value) {
      throw new Problem(400, 'Use a valid local date and time for ' + label + '.');
    }
    formatter ??= new Intl.DateTimeFormat('en', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    const day = 86_400_000;
    for (const sample of [target - day, target + day]) {
      const instant = target - (wallTime(sample) - sample);
      if (wallTime(instant) === target) return instant;
    }
    throw new Problem(400, 'Choose an existing local time for ' + label + ' in ' + zone + '.');
  };
}

function sectionSettings(value = {}, zone) {
  const sections = object(value, 'section settings');
  const instant = localClock(zone);
  return Object.fromEntries(sectionNames.map(name => {
    const setting = sections[name] === undefined ? {} : object(sections[name], name + ' settings');
    const { enabled = true } = setting;
    if (typeof enabled !== 'boolean') throw new Problem(400, 'Choose whether to show ' + name + '.');
    const from = text(setting.from, name + ' start', 16);
    const until = text(setting.until, name + ' end', 16);
    const start = from ? instant(from, name + ' start') : -Infinity;
    const end = until ? instant(until, name + ' end') : Infinity;
    if (end <= start) throw new Problem(400, 'The end of ' + name + ' must be after its start.');
    return [name, { enabled, from, until }];
  }));
}

export function validateEvent(input) {
  const event = object(input, 'event details');
  const startDate = date(event.startDate, 'event start');
  const endDate = date(event.endDate, 'event end');
  const zone = timezone(event.timezone);
  if (startDate && endDate && endDate < startDate) throw new Problem(400, 'The event end must be on or after the start date.');
  return {
    published: event.published === true,
    title: text(event.title, 'event title', 120, true),
    summary: text(event.summary, 'event description', 2500),
    startDate,
    endDate,
    timezone: zone,
    sections: sectionSettings(event.sections, zone),
    venue: text(event.venue, 'venue name', 160),
    address: text(event.address, 'venue address', 250),
    mapUrl: link(event.mapUrl, 'Map link'),
    rsvpUrl: link(event.rsvpUrl, 'RSVP link', true),
    rooms: list(event.rooms, 'Rooms', 60, room => ({
      name: text(room.name, 'room name', 80, true),
      streamUrl: link(room.streamUrl, 'Room live stream'),
      recordingUrl: link(room.recordingUrl, 'Room recording'),
    })),
    schedule: list(event.schedule, 'Schedule', 1000, (session) => {
      const start = time(session.start, 'session start', true);
      const end = time(session.end, 'session end');
      const sessionDate = date(session.date, 'session date');
      if (end && start >= end) throw new Problem(400, 'The session end must be after its start time.');
      if (sessionDate && ((startDate && sessionDate < startDate) || (endDate && sessionDate > endDate))) {
        throw new Problem(400, 'Choose a session date within the event dates.');
      }
      return {
        date: sessionDate,
        start,
        end,
        title: text(session.title, 'session title', 180, true),
        track: text(session.track, 'session track', 80),
        speaker: text(session.speaker, 'speaker names', 4000),
        ...(typeof session.id === 'string' && /^[a-z0-9_-]{1,95}$/i.test(session.id) ? { id: session.id } : {}),
        ...(session.room ? { room: text(session.room, 'room', 80) } : {}),
        ...(session.streamUrl ? { streamUrl: link(session.streamUrl, 'Live stream') } : {}),
        ...(session.recordingUrl ? { recordingUrl: link(session.recordingUrl, 'Recording') } : {}),
        ...(typeof session.color === 'string' && /^#[a-f0-9]{6}$/i.test(session.color) ? { color: session.color } : {}),
        ...(session.fields?.length ? { fields: list(session.fields, 'Public questions', 10, answer => ({
          label: text(answer.label, 'label', 100, true), value: text(answer.value, 'answer', 500, true),
        })) } : {}),
      };
    }),
    speakers: list(event.speakers, 'Speakers', 1000, (speaker) => ({
      name: text(speaker.name, 'speaker name', 160, true),
      title: text(speaker.title, 'speaker title', 180),
      bio: text(speaker.bio, 'speaker bio', 1000),
      photoUrl: link(speaker.photoUrl, 'Speaker photo'),
    })),
    sponsors: list(event.sponsors, 'Sponsors', 80, (sponsor) => ({
      name: text(sponsor.name, 'sponsor name', 160, true),
      tier: text(sponsor.tier, 'sponsorship tier', 80),
      url: link(sponsor.url, 'Sponsor website'),
      logoUrl: link(sponsor.logoUrl, 'Sponsor logo'),
    })),
    photos: list(event.photos, 'Photos', 40, (photo) => ({
      url: link(text(photo.url, 'photo URL', 700, true), 'Photo URL'),
      alt: text(photo.alt, 'photo description', 180, true),
      caption: text(photo.caption, 'photo caption', 280),
    })),
    applicationOpen: Object.fromEntries(roles.map((role) => [role, event.applicationOpen?.[role] === true])),
    roleInfo: Object.fromEntries(roles.map((role) => [role, {
      instructions: text(event.roleInfo?.[role]?.instructions, `${role} instructions`, 4000),
      chatUrl: link(event.roleInfo?.[role]?.chatUrl, `${role} chat link`),
    }])),
  };
}

// Re-evaluate every public read and every submission against the same window.
// Unscheduled events from earlier releases keep their existing visibility.
export function publicEvent(event, now = new Date()) {
  const instant = localClock(event.timezone);
  function shown(name) {
    const rule = event.sections?.[name];
    return rule?.enabled !== false &&
      (!rule?.from || now >= instant(rule.from, name)) &&
      (!rule?.until || now < instant(rule.until, name));
  }
  const dates = shown('dates');
  const venue = shown('venue');
  return {
    published: event.published,
    title: event.title,
    ...(event.comingSoon ? { comingSoon: true } : {}),
    summary: shown('summary') ? event.summary : '',
    startDate: dates ? event.startDate : '',
    endDate: dates ? event.endDate : '',
    timezone: event.timezone,
    venue: venue ? event.venue : '',
    address: venue ? event.address : '',
    mapUrl: venue ? event.mapUrl : '',
    rsvpUrl: shown('rsvp') ? event.rsvpUrl : '',
    schedule: shown('schedule') ? event.schedule ?? [] : [],
    speakers: shown('speakers') ? event.speakers ?? [] : [],
    sponsors: shown('sponsors') ? event.sponsors ?? [] : [],
    photos: shown('photos') ? event.photos ?? [] : [],
    applicationOpen: Object.fromEntries(roles.map(role =>
      [role, event.applicationOpen?.[role] === true && shown(role)])),
  };
}
