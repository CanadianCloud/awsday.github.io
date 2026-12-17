export const roles = ['volunteer', 'sponsor', 'speaker'];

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
  const reserved = ['auth', 'dev', 'dns', 'ftp', 'help', 'ns1', 'ns2', 'sso', 'support', 'test'];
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

function link(value, label, hosts) {
  const raw = text(value, label, 700);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const isAllowedHost = !hosts || hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
    if (url.protocol === 'https:' && !url.username && !url.password && isAllowedHost) return url.href;
  } catch {
    // The shared validation message applies to both malformed and disallowed links.
  }
  if (hosts) throw new Problem(400, 'Use an HTTPS RSVP link from Luma or Meetup.');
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

export function validateEvent(input) {
  const event = object(input, 'event details');
  const startDate = date(event.startDate, 'event start');
  const endDate = date(event.endDate, 'event end');
  if (startDate && endDate && endDate < startDate) throw new Problem(400, 'The event end must be on or after the start date.');
  return {
    published: event.published === true,
    title: text(event.title, 'event title', 120, true),
    summary: text(event.summary, 'event description', 2500),
    startDate,
    endDate,
    timezone: timezone(event.timezone),
    venue: text(event.venue, 'venue name', 160),
    address: text(event.address, 'venue address', 250),
    mapUrl: link(event.mapUrl, 'Map link'),
    rsvpUrl: link(event.rsvpUrl, 'RSVP link', ['lu.ma', 'luma.com', 'meetup.com']),
    schedule: list(event.schedule, 'Schedule', 100, (session) => {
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
        speaker: text(session.speaker, 'speaker name', 160),
      };
    }),
    speakers: list(event.speakers, 'Speakers', 100, (speaker) => ({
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
    applicationOpen: Object.fromEntries(roles.map((role) => [role, event.applicationOpen?.[role] === true])),
    roleInfo: Object.fromEntries(roles.map((role) => [role, {
      instructions: text(event.roleInfo?.[role]?.instructions, `${role} instructions`, 4000),
      chatUrl: link(event.roleInfo?.[role]?.chatUrl, `${role} chat link`),
    }])),
  };
}

export function publicEvent(event) {
  const { roleInfo, ...visible } = event;
  return visible;
}
