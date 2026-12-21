import { randomUUID } from 'node:crypto';
import { Problem, validateEvent } from './event.mjs';
import { speakerPublic, validateSpeakerSlots } from './speakers.mjs';
import { sponsorPublic } from './agreements.mjs';
import { publicAnswers } from './cfp-fields.mjs';

// The editable event only contains manual entries. Regenerate the combined
// public snapshot on both publishing paths, without copying a submission,
// a review, a contract or a contact address into the public record.
export function buildProgram(event, rows) {
  const speakers = new Map();
  const sponsors = [];
  const schedule = [];
  validateSpeakerSlots(rows, event);
  for (const row of rows) {
    if (row.status !== 'approved') continue;
    if (row.role === 'speaker') {
      const { speaker, session } = speakerPublic(row);
      // One speaker may have more than one accepted talk.
      if (speaker && (!speakers.has(row.email) || row.confirmedAt > speakers.get(row.email).confirmedAt)) {
        speakers.set(row.email, { speaker, confirmedAt: row.confirmedAt });
      }
      if (speaker) {
        const coSpeakers = (row.coSpeakers || []).filter(person => person.acceptedAt);
        for (const { email, name, title, bio, acceptedAt } of coSpeakers) {
          if (!speakers.has(email)) speakers.set(email, { speaker: { name, title, bio }, confirmedAt: acceptedAt });
        }
        if (session) {
          session.speaker = [speaker.name, ...coSpeakers.map(person => person.name)].join(', ');
          session.fields = publicAnswers(row);
          schedule.push(session);
        }
      }
    }
    if (row.role === 'sponsor') {
      const sponsor = sponsorPublic(row);
      if (sponsor) sponsors.push(sponsor);
    }
  }
  const auto = { speakers: [...speakers.values()].map(entry => entry.speaker), sponsors, schedule };
  const merged = { ...event };
  for (const key of ['speakers', 'sponsors', 'schedule']) merged[key] = [...(event[key] || []), ...auto[key]];
  merged.schedule = merged.schedule.map(slot => {
    const room = event.rooms?.find(item => item.name === (slot.room || slot.track));
    return room ? { ...slot, room: room.name, streamUrl: slot.streamUrl || room.streamUrl, recordingUrl: slot.recordingUrl || room.recordingUrl } : slot;
  });
  if (schedule.length) {
    const time = slot => (slot.date || event.startDate || '') + 'T' + slot.start;
    merged.schedule.sort((a, b) => time(a).localeCompare(time(b)));
  }
  // Reuse the event schema as a strict allow-list, including URLs and limits.
  const { roleInfo, rooms, ...safe } = validateEvent(merged);
  if (Buffer.byteLength(JSON.stringify(safe)) > 340_000) {
    throw new Problem(413, 'Reduce the size of the published program before adding more listings.');
  }
  return safe;
}

// DynamoDB range reads are not transactional. Read this edition's revision
// BEFORE reading the applications and guard it through the final transaction.
// This also prevents two parallel slot bookings from both passing validation.
export async function prepareProgram(store, pk, event, replacement) {
  const key = { pk, sk: 'PROGRAM' };
  const previous = await store.get(pk, key.sk);
  const rows = await store.list(pk, 'APPLICATION#');
  const snapshot = buildProgram(event, replacement
    ? rows.map(row => row.id === replacement.id ? replacement : row) : rows);
  const guard = { ...key, version: previous?.version ?? null };
  if (replacement) guard.item = { version: randomUUID() };
  else guard.check = true;
  return { snapshot, guard };
}
