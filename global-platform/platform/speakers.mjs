import { Problem, localClock, text, validateEvent } from './event.mjs';
import { must } from './editions.mjs';
import { hash } from './auth.mjs';

// Retain private materials for the applicant, but never reuse an earlier public
// confirmation or time reservation when the committee reverses a decision.
export function speakerDecision(row) {
  if (row.role !== 'speaker' || row.status === 'approved') return row;
  const { slot, confirmedAt, ...rest } = row;
  return rest;
}

export function speakerView(row, manager, user) {
  const { ratings = [], tags, flag, spam, comments, ...visible } = row;
  if (user?.email === row.email) return visible;
  if (!manager) {
    const { profile, materials, confirmedAt, slot, withdrawnAt, ...basic } = visible;
    return basic;
  }
  // Ratings are attributed privately so each reviewer has one editable vote.
  // The committee sees the average, but no one else's individual vote or notes.
  const mine = ratings.find(rating => rating.email === user?.email);
  const total = ratings.reduce((sum, item) => sum + item.rating, 0);
  return {
    ...visible, tags, flag, spam, comments, ratingCount: ratings.length,
    averageRating: ratings.length ? total / ratings.length : null,
    ...(mine ? { myRating: { rating: mine.rating, comment: mine.comment } } : {}),
  };
}

const normalized = value => (value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

function singleLine(value, label, limit, required = true) {
  const result = text(value, label, limit, required);
  must(!/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/u.test(result), 400, 'Use a single line for ' + label + '.');
  return result;
}

function publicTrack(track, room) {
  track = track?.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/gu, ' ').trim();
  if (!track || normalized(room) === normalized(track)) return room;
  const combined = track + ' · ' + room;
  // The existing public field is limited to 80 characters. Always preserve
  // the full room label so visitors can find the session.
  return combined.length <= 80 ? combined : room;
}

export function speakerPublic(row) {
  if (row.role !== 'speaker' || row.status !== 'approved' || !row.confirmedAt || !row.profile || row.withdrawnAt) return {};
  const { name, title, bio, photoUrl } = row.profile;
  const result = { speaker: { name, title, bio, photoUrl } };
  if (row.slot) {
    const { date, start, end, room } = row.slot;
    const { streamUrl, recordingUrl, color } = row.slot;
    result.session = { date, start, end, title: row.title, speaker: name, track: publicTrack(row.track, room),
      room, streamUrl, recordingUrl, color, id: 'talk-' + hash(row.id).slice(0, 24) };
  }
  return result;
}

function materialLink(value, label) {
  const raw = text(value, label, 700);
  if (!raw) return '';
  const url = URL.parse(raw);
  must(url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 700,
    400, 'Enter a valid HTTPS link for ' + label + '.');
  return url.href;
}

function confirm(row, body, now) {
  must(body.consent === true, 400, 'Confirm your attendance and agree to publish your speaker information.');
  const [profile] = validateEvent({
    title: 'Speaker profile',
    speakers: [{
      name: singleLine(body.name, 'speaker name', 160), title: singleLine(body.title, 'role and organization', 180, false),
      photoUrl: body.photoUrl,
      bio: text(body.bio, 'short biography', 1000, true),
    }],
  }).speakers;
  must(profile.photoUrl.length <= 700, 400, 'Use a shorter photo link.');
  const materials = {
    slidesUrl: materialLink(body.slidesUrl, 'slides'),
    demoUrl: materialLink(body.demoUrl, 'demo'),
    needs: text(body.needs, 'presentation requirements', 1600),
  };
  const { withdrawnAt, ...active } = row;
  return { ...active, profile, materials, confirmedAt: now.toISOString() };
}

function rate(row, user, body, now) {
  const { rating } = body;
  must(Number.isInteger(rating) && rating >= 0 && rating <= 5, 400, 'Choose a whole number from 0 to 5.');
  const comment = text(body.comment, 'personal notes', 800);
  const others = (row.ratings ?? []).filter(vote => vote.email !== user.email);
  must(others.length < 50, 409, 'This proposal already has 50 independent reviews.');
  return { ...row, ratings: [...others, { email: user.email, rating, comment, at: now.toISOString() }] };
}

function overlapping(a, b) {
  // A manually entered item can omit its end. Its start must still be clear.
  return a.date === b.date && a.start < b.end && (a.end ? a.end > b.start : a.start >= b.start);
}

// Check unconfirmed invitations as well as live sessions. Run against the
// edition's manual agenda when a time slot OR the event itself changes.
export function validateSpeakerSlots(rows, event) {
  const assigned = rows.filter(row => row.role === 'speaker' && row.status === 'approved' && row.slot && !row.withdrawnAt);
  if (!assigned.length) return;
  must(event?.startDate && event.timezone, 409, 'Set the event date and time zone before scheduling speakers.');
  const instant = localClock(event.timezone);
  const agenda = (event.schedule ?? []).map(session => ({
    ...session, date: session.date || event.startDate,
    room: normalized(session.room || session.track), speaker: normalized(session.speaker),
  }));
  for (const row of assigned) {
    const { date, start, end } = row.slot;
    must(date >= event.startDate && date <= (event.endDate || event.startDate), 409,
      'A speaker time slot falls outside the event dates. Change or clear the slot first.');
    must(start < end && instant(date + 'T' + start, 'session start') < instant(date + 'T' + end, 'session end'),
      400, 'The session must end after it starts.');
    const room = normalized(row.slot.room);
    const others = (row.coSpeakers || []).filter(member => member.acceptedAt);
    const names = [normalized(row.name), normalized(row.profile?.name), ...others.map(co => normalized(co.name))].filter(Boolean);
    const emails = [row.email, ...others.map(co => co.email)];
    for (const other of agenda) {
      if (!overlapping(other, row.slot)) continue;
      // Managed talks use verified identity. A manual entry only has a name.
      const sameSpeaker = other.emails ? other.emails.some(address => emails.includes(address)) : names.includes(other.speaker);
      must(!sameSpeaker, 409, 'This speaker already has a session at that time.');
      must(other.room !== room, 409, 'This room is already booked at that time.');
    }
    agenda.push({ date, start, end, room, emails });
  }
}

export async function speakerUpdate({ user, row, body, manager, event, now }) {
  must(row.role === 'speaker', 400, 'Choose a speaker proposal.');
  const mine = user.email === row.email;
  const committee = manager && !mine;
  if (body.action === 'rateSpeaker') {
    must(committee, 403, 'Only other speaker reviewers can rate a proposal.');
    return rate(row, user, body, now);
  }
  must(row.status === 'approved', 409, 'Only approved proposals can be confirmed or scheduled.');
  switch (body.action) {
    case 'confirmSpeaker':
      must(mine, 403, 'Only the invited speaker can confirm attendance.');
      return confirm(row, body, now);
    case 'withdrawSpeaker': {
      must(mine, 403, 'Only the invited speaker can withdraw.');
      must(body.confirm === true, 400, 'Confirm that you are withdrawing from this session.');
      const { confirmedAt, slot, ...remaining } = row;
      return { ...remaining, withdrawnAt: now.toISOString() };
    }
    case 'clearSpeakerSlot': {
      must(committee, 403, 'Only other speaker organizers can change a time slot.');
      const { slot, ...remaining } = row;
      return remaining;
    }
    case 'scheduleSpeaker': {
      must(committee, 403, 'Only other speaker organizers can change a time slot.');
      must(!row.withdrawnAt, 409, 'This speaker withdrew. Wait for them to confirm again.');
      const slot = {
        streamUrl: materialLink(body.streamUrl ?? row.slot?.streamUrl, 'live stream'),
        recordingUrl: materialLink(body.recordingUrl ?? row.slot?.recordingUrl, 'recording'),
        color: text(body.color ?? row.slot?.color, 'color', 7),
        room: singleLine(body.room, 'room', 80),
        date: text(body.date, 'session date', 10, true),
        start: text(body.start, 'start time', 5, true),
        end: text(body.end, 'end time', 5, true),
      };
      must(!slot.color || /^#[0-9a-f]{6}$/i.test(slot.color), 400, 'Choose a session color.');
      const next = { ...row, slot };
      // prepareProgram checks the complete edition under its revision guard.
      validateSpeakerSlots([next], event);
      return next;
    }
    default: throw new Problem(400, 'Choose a valid speaker action.');
  }
}
