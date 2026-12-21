import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, text } from './event.mjs';
import { checkEdition, checkVersion, cityKey, directoryEntry, editionOf, eventKey, must, ownerOf, permissionsOf } from './editions.mjs';
import { speakerUpdate, speakerView, speakerDecision } from './speakers.mjs';
import { agreementUpdate, agreementView } from './agreements.mjs';
import { prepareProgram } from './program.mjs';
import { conflicted, historyWrite, speakerCalendar } from './desk.mjs';

export function showApplication({ pk, sk, notes, score, ...record }, manager, user) {
  const visible = manager && record.email !== user?.email;
  const application = visible ? { ...record, notes, score } : record;
  return record.role === 'speaker' ? speakerView(application, visible, user) : agreementView(application, visible, user);
}

function applicationId(id) {
  must(typeof id === 'string' && /^[a-f0-9]{64}#[a-f0-9]{64}$/.test(id), 400, 'Choose an application.');
  return id;
}

export function createParticipants({ store, getCity, teamMember, getTeam, readEdition, auth, now, portalUrl, sendMail, publicDomain, exports }) {
  async function access(user, body, year = null, imageEdition) {
    const city = await getCity(citySlug(body.slug));
    if (year == null) checkEdition(city, body);
    const id = applicationId(body.id);
    const member = await teamMember(city, user);
    const edition = await readEdition(city, year, member?.role === 'owner' || user.masterAdmin);
    if (imageEdition) must(edition === imageEdition, 404, 'Photo not found.');
    const pk = eventKey(city, edition);
    const row = await store.get(pk, 'APPLICATION#' + id);
    const mine = row?.email === user.email;
    const manager = row && !mine && !conflicted(row, user.email) && permissionsOf(member).includes(row.role);
    must(mine || manager, 403, 'Only the applicant and the assigned committee can access this application.');
    const guards = [checkVersion(city)];
    if (member?.role === 'organizer' && !mine) guards.push(checkVersion(member));
    return { pk, city, user, body, manager, row, guards };
  }

  async function uploadedBy(user, body) {
    const { city, row, guards } = await access(user, body);
    must(row.email === user.email && row.status === 'approved' && ['speaker', 'sponsor'].includes(row.role),
      403, 'Only approved speakers and sponsors can upload profile images.');
    return { city, guards: [...guards, checkVersion(row)], member: user, applicationId: row.id };
  }

  async function commit({ city, user, row: current, guards, saved, publish }, changes) {
    const pk = eventKey(city);
    const row = { ...speakerDecision(changes), version: randomUUID(), updatedAt: now().toISOString() };
    must(Buffer.byteLength(JSON.stringify(row)) < 345_000, 413, 'This application is too large. Reduce the amount of text.');
    const writes = [{ pk, sk: current.sk, version: current.version, item: row }, ...guards];
    if (row.role === 'speaker') writes.push(historyWrite(pk, current, row, user, row.updatedAt));
    if (saved) writes.push(checkVersion(saved));
    if (publish) {
      const { snapshot, guard } = await prepareProgram(store, pk, saved.event, row);
      writes.push(guard);
      if (snapshot.published) {
        writes.push({ pk: cityKey(city.slug), sk: 'PUBLIC_EVENT',
          item: { ...directoryEntry(city), event: snapshot, version: randomUUID() } });
      }
    }
    await store.write(...writes);
    if (row.role === 'speaker') await exports.changed({ city, row, previous: current });
    return row;
  }

  async function notify({ city, row }, reason) {
    try {
      await sendMail({
        to: row.email, subject: 'AWS Day ' + city.name.replace(/[\r\n]/g, ' ') + ' • ' + reason,
        body: 'There is an update in your ' + row.role + ' portal. Sign in to review it privately.\n\n' + portalUrl(city.slug, row.role),
      }, { city, role: row.role, kind: reason });
      return true;
    } catch {
      return false;
    }
  }

  async function update(user, body) {
    const ctx = await access(user, body);
    const { pk, city, row, manager, guards } = ctx;
    must(body.version === row.version, 409, 'The application changed. Refresh and review the latest details.');
    const saved = must(await store.get(pk, 'EVENT'), 409, 'Save event details first.');
    const team = body.action === 'assignment' && manager ? await getTeam(city) : [];
    const handler = row.role === 'speaker' ? speakerUpdate : agreementUpdate;
    const changed = await handler({ ...ctx, store, team, event: saved.event, now: now() });
    if (body.action === 'confirmSpeaker' || body.action === 'sponsorProfile') {
      const url = changed.profile.photoUrl || changed.profile.logoUrl;
      const src = url && new URL(url);
      if (src && src.hostname === city.slug + '.' + publicDomain && src.pathname.startsWith('/photos/')) {
        const id = /^\/photos\/([a-f0-9-]+)\.jpg$/.exec(src.pathname)?.[1];
        const photo = id && await store.get(cityKey(city.slug), 'PHOTO#' + id);
        must(photo && photo.applicationId === row.id && photo.edition === editionOf(city) &&
          src.href === 'https://' + src.hostname + src.pathname, 400, 'Upload this image directly to this application.');
      }
    }
    if (body.action === 'assignment' && manager && changed.assignment?.lead) {
      const lead = changed.assignment.lead;
      if (lead !== ownerOf(city) && lead !== user.email) {
        const assigned = await store.get(cityKey(city.slug), 'TEAM#' + hash(lead));
        must(assigned?.role === 'organizer', 409, 'Choose a current committee lead.');
        guards.push(checkVersion(assigned));
      }
    }
    const publish = (row.role === 'speaker' && body.action !== 'rateSpeaker') ||
      (row.role === 'sponsor' && ['sponsorship', 'sponsorProfile'].includes(body.action));
    const updated = await commit({ ...ctx, saved, publish }, changed);
    const result = showApplication(updated, manager, user);
    if (manager && body.action === 'scheduleSpeaker' && (await store.get(pk, 'DESK'))?.calendar) {
      try {
        await sendMail({
          to: row.email, subject: 'AWS Day ' + city.name + ' • Your time slot',
          body: 'Your scheduled session time is in the attached calendar file. Check your portal for changes.\n\n' + portalUrl(city.slug, 'speaker'),
          calendar: speakerCalendar(updated, saved.event, pk, now()),
        }, { city, role: 'speaker', kind: 'Calendar' });
        result.emailSent = true;
      } catch { result.emailSent = false; }
    }
    if (body.notify === true && manager && body.action === 'issueAgreement') {
      result.emailSent = await notify(ctx, 'Agreement ready for review');
    }
    return result;
  }

  // Fetch conversations only when opened. Avoid returning all private messages
  // with every dashboard refresh, especially on the committee's review screens.
  async function thread(user, body, year) {
    const { pk, row, manager } = await access(user, body, year);
    const rows = await store.list(pk + '#THREAD#' + row.id);
    const offset = body.before ? rows.findIndex(message => message.sk === body.before) : rows.length;
    must(offset >= 0, 400, 'Refresh this conversation.');
    const page = rows.slice(Math.max(0, offset - 40), offset);
    return {
      messages: page.map(({ at, from, message, email }) => ({ at, from, message, ...(manager ? { email } : {}) })),
      before: offset > 40 ? page[0].sk : null,
    };
  }

  async function message(user, body) {
    const ctx = await access(user, body);
    const { pk, row, guards, manager } = ctx;
    const message = text(body.message, 'message', 3500, true);
    await auth.takeLimit('private-message', user.email, 80);
    const at = now().toISOString();
    const from = manager ? 'committee' : 'applicant';
    const key = { pk, sk: 'THREAD#' + row.id };
    const previous = await store.get(pk, key.sk);
    const count = (previous?.count || 0) + 1;
    await store.write(
      ...guards, checkVersion(row),
      { ...key, version: previous?.version ?? null, item: { version: randomUUID(), count, from, at } },
      { pk: pk + '#THREAD#' + row.id, sk: String(count).padStart(12, '0'), version: null, item: { message, from, email: user.email, at } },
    );
    const emailSent = manager && body.notify === true ? await notify(ctx, 'Private message') : undefined;
    return { count, emailSent };
  }

  return { access, update, commit, uploadedBy, thread, message };
}
