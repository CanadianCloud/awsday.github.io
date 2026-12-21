import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug } from './event.mjs';
import { checkEdition, checkVersion, eventKey, must, ownerOf } from './editions.mjs';
import { WriteConflict } from './storage.mjs';
import { csv } from '../public/organize/downloads.js';

const settingsKey = 'SPEAKER_EXPORT';
const optedIn = (settings, city) => settings?.enabled === true &&
  settings.owner === ownerOf(city) && settings.ownershipVersion === city.version;

// The automatic attachment contains one changed session. Never spread private
// application objects into exports, even when the receiver is the city owner.
export function programColumns(row) {
  return [
    row.title, row.track || '', row.profile?.name || row.name,
    (row.coSpeakers || []).filter(person => person.acceptedAt && !person.declinedAt).map(person => person.name).join(', '),
    row.status, row.withdrawnAt ? 'Withdrawn' : row.confirmedAt ? 'Confirmed' : '',
    row.slot?.date || '', row.slot?.start || '', row.slot?.end || '', row.slot?.room || '',
  ];
}

export function createExports({ store, getOrganizer, now, sendMail }) {
  async function workspace({ pk, member, city, user, archived }) {
    if (archived || member?.role !== 'owner' || user.email !== ownerOf(city)) return undefined;
    const settings = await store.get(pk, settingsKey);
    return { enabled: optedIn(settings, city), version: settings?.version ?? null, recipient: user.email };
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    must(member.role === 'owner' && ownerOf(city) === user.email, 403, 'Only the city owner can configure emailed exports.');
    must(body.year == null, 409, 'Past editions are read only.');
    checkEdition(city, body);
    must(body.action === 'configure' && typeof body.enabled === 'boolean', 400, 'Choose whether to email program updates.');
    must(body.version === null || typeof body.version === 'string', 409, 'Refresh before changing the export settings.');
    must(!body.enabled || body.consent === true, 400, 'Confirm that the verified owner inbox is appropriate for private exports.');
    const item = {
      enabled: body.enabled, owner: user.email, ownershipVersion: city.version,
      updatedAt: now().toISOString(), version: randomUUID(),
    };
    await store.write(...guards, { pk: eventKey(city), sk: settingsKey, item, version: body.version });
    return { enabled: item.enabled };
  }

  async function changed({ city, row, previous }) {
    if (row.role !== 'speaker' || row.spam) return;
    if (previous && !previous.spam && previous.details === row.details &&
      JSON.stringify(programColumns(previous)) === JSON.stringify(programColumns(row))) return;
    const pk = eventKey(city);
    try {
      const settings = await store.get(pk, settingsKey);
      if (!optedIn(settings, city)) return;
      const reference = hash(pk + '#' + row.id).slice(0, 24);
      const stamp = row.updatedAt || row.createdAt;
      const data = csv([
        ['Reference', 'Updated UTC', 'Session', 'Track', 'Speaker', 'Co-speakers', 'Status', 'Response', 'Date', 'Start', 'End', 'Room'],
        [reference, stamp, ...programColumns(row)],
      ]);
      // Guard against ownership changes, rollover, newly flagged spam, stale
      // notifications, opt-out and duplicate dispatch for the same revision.
      const sk = 'EXPORTED#' + reference;
      const last = await store.get(pk, sk);
      if (last?.rowVersion === row.version) return;
      await store.write(
        checkVersion(city), checkVersion(settings),
        { pk, sk: 'APPLICATION#' + row.id, version: row.version, check: true },
        { pk, sk, version: last?.version ?? null, item: { version: randomUUID(), rowVersion: row.version } },
      );
      const active = await store.get('CITIES', city.slug);
      if (active?.status !== 'approved' || !optedIn(settings, active)) return;
      await sendMail({
        to: ownerOf(active), subject: 'AWS Day ' + city.slug + ' · Speaker program update',
        body: 'The attached CSV contains one updated proposal for ' + city.slug + '.awsday.org. Use the reference column to match subsequent changes.\n\nTo stop these emails, open Speaker tools in your organizer portal and turn off automatic exports.',
        csv: { name: city.slug + '-session-' + reference + '.csv', data },
      }, { city: active, role: 'speaker', kind: 'Export' });
    } catch (error) {
      // This runs after the participant's write. Never turn a delivery failure
      // into a false submission failure. The event mail log records SES errors.
      if (!(error instanceof WriteConflict)) console.error('Program export delivery failed', error?.name);
    }
  }
  return { workspace, update, changed };
}
