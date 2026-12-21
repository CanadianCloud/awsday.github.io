import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { eventKey, must } from './editions.mjs';
import { localClock, text } from './event.mjs';

const libraryKey = email => 'LIBRARY#' + hash(email);
const directoryKey = 'SPEAKER_DIRECTORY';
const feedKey = 'SPEAKER_FEED';
const validId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const publicProfile = ({ id, name, photoUrl, url, translations }) => ({ id, name, photoUrl, url, translations });

function https(value, label) {
  const raw = text(value, label, 700);
  if (!raw) return '';
  const src = URL.parse(raw);
  must(src && src.protocol === 'https:' && !src.username && !src.password && src.href.length <= 700, 400, 'Use an HTTPS link for ' + label + '.');
  return src.href;
}

function profile(body, current) {
  const name = text(body.name, 'public name', 160, true);
  const photoUrl = https(body.photoUrl, 'profile photo');
  const url = https(body.url, 'website');
  const seen = new Set();
  must(Array.isArray(body.translations) && body.translations.length, 400, 'Add a biography in at least one language.');
  const translations = body.translations.map(t => {
    const language = text(t?.language, 'language', 60, true);
    must(!seen.has(language.toLowerCase()), 400, 'Use a different language for each biography.');
    seen.add(language.toLowerCase());
    return { language, title: text(t.title, 'tagline', 180), bio: text(t.bio, 'biography', 1500, true) };
  });
  const published = body.published === true;
  must(!published || body.consent === true, 400, 'Agree to share this profile in the public directory.');
  return { id: current?.id || randomUUID(), name, photoUrl, url, translations, published, version: randomUUID() };
}

const dateStamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const escapeText = value => String(value).replace(/\\/g, '\\\\').replace(/[;,]/g, v => '\\' + v)
  .replace(/\r\n?|\n/g, '\\n').replace(/[\x00-\x1f\x7f]/g, ' ');

// RFC 5545 limits content lines to 75 octets. Keep UTF-8 characters intact.
function fold(line) {
  let result = '';
  let length = 0;
  for (const c of line) {
    const bytes = Buffer.byteLength(c);
    if (length + bytes > 75) { result += '\r\n '; length = 1; }
    length += bytes;
    result += c;
  }
  return result;
}

async function collect(values, fn) {
  const result = [];
  for (let i = 0; i < values.length; i += 10) {
    result.push(...await Promise.all(values.slice(i, i + 10).map(fn)));
  }
  return result;
}

export function createLibrary({ store, getPublicEvent, now = () => new Date(), auth, publicDomain }) {
  async function directory(id) {
    if (id != null) {
      const row = validId(id) && await store.get(directoryKey, id);
      return publicProfile(must(row, 404, 'This speaker profile is unavailable.'));
    }
    return (await store.list(directoryKey)).map(publicProfile).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function talks(user) {
    return (await store.list(libraryKey(user.email), 'TALK#'))
      .map(({ id, title, track, details, version }) => ({ id, title, track, details, version }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async function sessions(email) {
    const identity = hash(email);
    const cities = await store.list('USER#' + identity, 'CITY#');
    return (await collect(cities, async ({ slug }) => {
      const city = await store.get('CITIES', slug);
      if (city?.status !== 'approved') return [];
      const pk = eventKey(city);
      const [saved, submitted, invitations] = await Promise.all([
        store.get(pk, 'EVENT'), store.list(pk, 'APPLICATION#' + identity + '#'), store.list(pk, 'CFP_CO#' + identity + '#'),
      ]);
      if (!saved) return [];
      const coTalks = await collect(invitations, ({ id }) => store.get(pk, 'APPLICATION#' + id));
      return [...submitted, ...coTalks].flatMap(row => {
        if (row?.role !== 'speaker') return [];
        const co = row.email !== email;
        if (co && !row.coSpeakers?.some(person => person.email === email && person.acceptedAt && !person.declinedAt)) return [];
        const approved = row.status === 'approved' && !row.withdrawnAt;
        const confirmed = approved && !!row.confirmedAt;
        const session = {
          id: hash(pk + '#' + row.id), slug, city: city.name, event: saved.event.title, co,
          title: row.title, track: row.track, details: row.details, status: row.withdrawnAt ? 'withdrawn' : row.status, confirmed,
        };
        if (approved && row.slot) {
          const { date, start, end, room } = row.slot;
          session.slot = { date, start, end, room, timezone: saved.event.timezone };
        }
        return [session];
      });
    })).flat().sort((a, b) => (a.slot?.date || '9999').localeCompare(b.slot?.date || '9999') || a.title.localeCompare(b.title));
  }

  async function discovery() {
    const cities = await store.list('PUBLISHED');
    const entries = await collect(cities, async ({ slug, name, country }) => {
      const page = await getPublicEvent(slug);
      if (!page?.event.published || !page.event.applicationOpen?.speaker) return null;
      const { title, startDate, timezone } = page.event;
      return { slug, name, country, title, startDate, timezone };
    });
    return entries.filter(Boolean).sort((a, b) => (a.startDate || '9999').localeCompare(b.startDate || '9999'));
  }

  async function view(user) {
    const pk = libraryKey(user.email);
    const [member, subscription, saved, current, open] = await Promise.all([
      store.get(pk, 'PROFILE'), store.get(pk, 'FEED'), talks(user), sessions(user.email), discovery(),
    ]);
    return {
      profile: member ? { ...publicProfile(member), published: member.published, version: member.version } : null,
      subscription: subscription ? { key: subscription.key, version: subscription.version } : null,
      talks: saved, sessions: current, open,
    };
  }

  async function update(user, body) {
    const pk = libraryKey(user.email);
    const { action } = body;
    if (action === 'talk' || action === 'deleteTalk') {
      const newTalk = !body.id && action === 'talk';
      const id = newTalk ? randomUUID() : body.id;
      must(validId(id), 400, 'Choose a talk from your library.');
      const sk = 'TALK#' + id;
      const current = newTalk ? null : await store.get(pk, sk);
      must(newTalk || (current && current.version === body.version), 409, 'Refresh your library before changing this talk.');
      const write = { pk, sk, version: current?.version ?? null };
      if (action === 'talk') {
        write.item = { id, version: randomUUID(), title: text(body.title, 'talk title', 180, true),
          track: text(body.track, 'track', 80), details: text(body.details, 'abstract', 3500, true) };
        if (newTalk) await auth.takeLimit('library-talks', user.email, 100);
      }
      await store.write(write);
      return { id };
    }
    if (action === 'profile' || action === 'unpublish') {
      const current = await store.get(pk, 'PROFILE');
      must((body.version ?? null) === (current?.version ?? null), 409, 'Your profile changed. Refresh and try again.');
      const hide = action === 'unpublish';
      if (hide) must(current?.published, 409, 'Your profile is already private.');
      const item = hide ? { ...current, published: false, version: randomUUID() } : profile(body, current);
      const writes = [{ pk, sk: 'PROFILE', version: current?.version ?? null, item }];
      if (item.published) {
        writes.push({ pk: directoryKey, sk: item.id, version: current?.published ? current.version : null,
          item: { ...publicProfile(item), version: item.version } });
      } else if (current?.published) {
        writes.push({ pk: directoryKey, sk: current.id, version: current.version });
        item.id = randomUUID();
      }
      await store.write(...writes);
      return { published: item.published };
    }
    must(action === 'subscribe' || action === 'revoke', 400, 'Choose a library action.');
    const current = await store.get(pk, 'FEED');
    must((body.version ?? null) === (current?.version ?? null), 409, 'Refresh your calendar subscription first.');
    const write = { pk, sk: 'FEED', version: current?.version ?? null };
    const writes = [write];
    if (current) writes.push({ pk: feedKey, sk: hash(current.key), version: current.version });
    if (action === 'subscribe') {
      const key = randomBytes(32).toString('hex');
      const version = randomUUID();
      write.item = { key, version };
      writes.push({ pk: feedKey, sk: hash(key), version: null, item: { email: user.email, version } });
    }
    await store.write(...writes);
    return { subscribed: !!write.item };
  }

  async function calendar(key) {
    const subscription = typeof key === 'string' && /^[0-9a-f]{64}$/.test(key) && await store.get(feedKey, hash(key));
    must(subscription, 404, 'This calendar subscription is unavailable.');
    const talks = await sessions(subscription.email);
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AWS Day//Speaker calendar//EN', 'CALSCALE:GREGORIAN'];
    const stamp = dateStamp(now());
    for (const session of talks) {
      if (!session.confirmed || !session.slot) continue;
      const { date, start, end, timezone, room } = session.slot;
      const local = localClock(timezone);
      const toUtc = time => dateStamp(new Date(local(date + 'T' + time, 'session')));
      lines.push('BEGIN:VEVENT', 'UID:' + session.id + '@' + publicDomain, 'DTSTAMP:' + stamp,
        'DTSTART:' + toUtc(start), 'DTEND:' + toUtc(end), 'SUMMARY:' + escapeText(session.title),
        'LOCATION:' + escapeText([session.event, room].filter(Boolean).join(' · ')),
        'URL:https://' + session.slug + '.' + publicDomain + '/', 'CLASS:PRIVATE', 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return new Response(lines.map(fold).join('\r\n') + '\r\n', { headers: {
      'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, no-store',
      'content-disposition': 'inline; filename="aws-day.ics"', 'x-content-type-options': 'nosniff',
    } });
  }

  return { directory, view, update, talks, calendar };
}
