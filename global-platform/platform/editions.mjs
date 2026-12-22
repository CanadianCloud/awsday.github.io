import { randomUUID } from 'node:crypto';
import { Problem, applicationRole, citySlug, publicEvent, roles, validateEvent } from './event.mjs';
import { prepareProgram } from './program.mjs';
import { templateEvent, templateForm } from './demo.mjs';

export const permissions = ['website', ...roles, 'communications', 'operations'];
export const restrictedRoles = ['evaluator', 'reader', 'developer'];
export const cityKey = slug => `CITY#${slug}`;
export const editionOf = city => city.edition ?? 'initial';
// Keep all pre-release records in place. An edition never reuses an earlier partition.
export function eventKey(city, edition = editionOf(city)) {
  const root = cityKey(city.slug);
  return edition === 'initial' ? root : `${root}#EDITION#${edition}`;
}
export const yearOf = (city, event) => city.edition ?? event?.startDate?.slice(0, 4) ?? '';
export const checkVersion = ({ pk, sk, version }) => ({ pk, sk, version, check: true });
export const directoryEntry = ({ slug, name, country }) => ({ slug, name, country });
export const ownerOf = city => city.ownerEmail ?? city.email;
export const permissionsOf = member => !member ? [] :
  member.role === 'organizer' && Array.isArray(member.permissions) ? member.permissions : permissions;

export function must(value, status, message) {
  if (!value) throw new Problem(status, message);
  return value;
}

export function validatePermissions(values) {
  if (Array.isArray(values) && values.some(item => restrictedRoles.includes(item))) {
    must(values.length === 1, 400, 'Assign a restricted role on its own.');
    return values;
  }
  must(Array.isArray(values) && values.length && values.every(item => permissions.includes(item)),
    400, 'Choose at least one committee responsibility.');
  return [...new Set(values)];
}

export function checkEdition(city, body) {
  must((body.edition ?? 'initial') === editionOf(city), 409, 'The event year changed. Refresh before continuing.');
}

function yearLabel(value) {
  must(typeof value === 'string' && /^20\d{2}$/.test(value), 400, 'Use a four-digit event year.');
  return value;
}

export function createEditions({ store, getOrganizer, now, legacyCities, digest }) {
  const archiveList = async slug => (await store.list(cityKey(slug), 'ARCHIVE#'))
    .map(({ year, title, published }) => ({ year, title, published }))
    .sort((a, b) => b.year.localeCompare(a.year));

  async function getPublicEvent(slug, year) {
    if (typeof slug !== 'string') return null;
    const root = cityKey(slug);
    const past = year != null;
    if (past && !/^20\d{2}$/.test(year)) return null;
    const entry = await store.get(root, past ? 'PUBLIC_ARCHIVE#' + year : 'PUBLIC_EVENT');
    if (!entry) return null;
    const archives = (await archiveList(slug)).filter(item => item.published);
    const event = past || entry.event.comingSoon ? entry.event : publicEvent(entry.event, now());
    return { city: directoryEntry(entry), event, archives };
  }

  function placeholder(city) {
    return {
      ...directoryEntry(city), version: randomUUID(),
      event: { comingSoon: true, title: 'AWS Community Day ' + city.name, published: false },
    };
  }

  function welcomeWrites(city) {
    // Keep the established Canadian sites and their archives reachable during migration.
    if (legacyCities.has(city.slug)) return [];
    return [{ pk: cityKey(city.slug), sk: 'PUBLIC_EVENT', item: placeholder(city), version: null }];
  }

  async function rollover(user, body) {
    const slug = citySlug(body.slug);
    const { city, member } = await getOrganizer(slug, user);
    must(member.role === 'owner' || user.masterAdmin, 403, 'Only the owner can start a new event year.');
    checkEdition(city, body);
    const year = yearLabel(body.year);
    const nextYear = yearLabel(body.nextYear);
    const pk = cityKey(slug);
    const saved = await store.get(eventKey(city), 'EVENT');
    must(saved && saved.version === body.revision, 409, 'Save the current event, then refresh before starting a new year.');
    const assigned = saved.year || yearOf(city, saved.event);
    must(!assigned || year === assigned, 400, 'The archive year must match the current event.');
    must(nextYear > year, 400, 'Choose a later year for the next event.');
    const active = { ...city, version: randomUUID(), edition: nextYear };
    const { snapshot, guard } = await prepareProgram(store, eventKey(city), saved.event);
    const frozen = publicEvent(snapshot, now());
    frozen.rsvpUrl = '';
    frozen.applicationOpen = Object.fromEntries(roles.map(role => [role, false]));
    const { title, published } = saved.event;
    const setup = [];
    if (body.copySetup === true) {
      const previous = await store.get(eventKey(city), 'CFP_SETTINGS');
      const event = templateEvent(active, saved.event);
      Object.assign(event, { title: title.replaceAll(year, nextYear), summary: saved.event.summary,
        venue: saved.event.venue, address: saved.event.address, mapUrl: saved.event.mapUrl });
      must(Buffer.byteLength(JSON.stringify(event)) < 115_000, 413, 'Reduce the program size before copying this event.');
      setup.push(
        { pk: eventKey(city), sk: 'CFP_SETTINGS', version: previous?.version ?? null, check: true },
        { pk: eventKey(active), sk: 'EVENT', version: null, item: { version: randomUUID(), year: nextYear, event } },
        { pk: eventKey(active), sk: 'CFP_SETTINGS', version: null, item: { ...templateForm(previous), version: randomUUID() } });
    }
    await store.write(
      { pk: 'CITIES', sk: slug, version: city.version, item: active },
      checkVersion(saved), guard, ...setup,
      { pk, sk: 'ARCHIVE#' + year, version: null, item: { year, title, published, edition: editionOf(city) } },
      ...(published ? [{ pk, sk: 'PUBLIC_ARCHIVE#' + year, version: null, item: { ...directoryEntry(city), event: frozen } }] : []),
      { pk, sk: 'GITHUB' },
      { pk, sk: 'PUBLIC_EVENT', item: placeholder(active) },
      { pk: 'PUBLISHED', sk: slug, ...(published ? { item: directoryEntry(city) } : {}) },
    );
    return { year, nextYear, published };
  }

  async function readEdition(city, year, canManageTeam) {
    if (year == null) return editionOf(city);
    must(canManageTeam, 403, 'Only the owner can inspect private records for past events.');
    const entry = await store.get(cityKey(city.slug), 'ARCHIVE#' + yearLabel(year));
    return must(entry, 404, 'This past event is unavailable.').edition;
  }

  // Saving a role never replaces other roles, web content, or the publication flag.
  async function saveEvent(user, body, extraWrites = [], roleOnly = false) {
    const slug = citySlug(body.slug);
    const { city, guards, member } = await getOrganizer(slug, user);
    checkEdition(city, body);
    const allowed = permissionsOf(member);
    const scope = roleOnly ? applicationRole(body.role) : 'website';
    must(allowed.includes(scope), 403, 'Ask the City Owner for this responsibility.');
    const pk = eventKey(city);
    const existing = await store.get(pk, 'EVENT');
    const previous = existing?.event;
    if (Object.hasOwn(body, 'revision') || editionOf(city) !== 'initial') {
      must(body.revision === (existing?.version ?? null), 409, 'Another organizer saved changes. Refresh to see the latest event.');
    }
    if (roleOnly) must(previous, 409, 'Save the event details before opening applications.');
    const input = roleOnly ? structuredClone(previous) : body.event;
    must(input && typeof input === 'object' && !Array.isArray(input), 400, 'Enter event details.');
    const draft = { ...input, sections: { ...input.sections }, applicationOpen: { ...input.applicationOpen }, roleInfo: { ...input.roleInfo } };
    if (input.rooms === undefined) draft.rooms = previous?.rooms;
    for (const role of roles) {
      if (roleOnly && role === scope) {
        draft.applicationOpen[role] = body.open === true;
        draft.roleInfo[role] = body.roleInfo;
        draft.sections[role] = body.section;
      } else if (!allowed.includes(role)) {
        draft.applicationOpen[role] = previous?.applicationOpen?.[role] === true;
        draft.roleInfo[role] = previous?.roleInfo?.[role];
        draft.sections[role] = previous?.sections?.[role];
      }
    }
    const event = validateEvent(draft);
    const ids = new Set();
    for (const session of event.schedule) {
      if (!session.id?.startsWith('item-') || ids.has(session.id)) session.id = 'item-' + randomUUID();
      ids.add(session.id);
    }
    if (city.edition && event.startDate) {
      must(event.startDate.startsWith(city.edition + '-'), 400, 'The start date must match this event year.');
    }
    // Keep a published year's submissions together even if someone clears its date.
    const lockedYear = existing?.year || (previous?.published && previous.startDate?.slice(0, 4)) || '';
    if (lockedYear && event.startDate) {
      must(event.startDate.startsWith(lockedYear + '-'), 409, 'Use Event years to move a published event to a new year.');
    }
    const year = lockedYear || (event.published && event.startDate.slice(0, 4)) || '';
    const version = randomUUID();
    const listing = { pk: 'PUBLISHED', sk: slug };
    const publish = { pk: cityKey(slug), sk: 'PUBLIC_EVENT' };
    const { snapshot, guard } = await prepareProgram(store, pk, event);
    if (event.published) {
      listing.item = directoryEntry(city);
      // Retain time windows server-side. Public responses are filtered on every read.
      publish.item = { ...directoryEntry(city), event: snapshot, version };
    } else if (!legacyCities.has(slug) || city.edition) {
      publish.item = placeholder(city);
    }
    await store.write(
      { pk, sk: 'EVENT', version: existing?.version ?? null, item: { event, version, year } },
      listing, publish, guard, ...guards, ...extraWrites,
      ...digest.settings(city, previous, event),
    );
    if (roleOnly) return { saved: true };
    return { ...event, roleInfo: Object.fromEntries(roles.filter(r => allowed.includes(r)).map(r => [r, event.roleInfo[r]])) };
  }

  return { getPublicEvent, welcomeWrites, rollover, archiveList, readEdition, saveEvent };
}
