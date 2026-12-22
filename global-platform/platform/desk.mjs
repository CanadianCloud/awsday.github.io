import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, text, localClock } from './event.mjs';
import { checkEdition, eventKey, must, permissionsOf } from './editions.mjs';
import { cityMailAddress } from './mail-address.mjs';

export const conflicted = (row, email) => row.role === 'speaker' &&
  (row.agentEmail === email || !!row.coSpeakers?.some(co => co.email === email && co.acceptedAt));

export function isSuspect(row) {
  const content = [row.title, row.details].join(' ');
  return (content.match(/https?:\/\//ig) || []).length >= 8 ||
    /(?:buy (?:followers|backlinks)|guaranteed crypto returns|online casino bonus|payday loan now)/i.test(content);
}

const reviewed = ['status', 'name', 'title', 'details', 'track', 'profile', 'answers', 'coSpeakers', 'slot', 'materials',
  'confirmedAt', 'withdrawnAt', 'tags', 'flag', 'spam', 'feedback', 'notes', 'score', 'ratings', 'comments'];
export function historyWrite(pk, previous, row, user, at) {
  const fields = reviewed.filter(key => JSON.stringify(previous?.[key]) !== JSON.stringify(row[key]));
  const changes = Object.fromEntries(fields.map(key => {
    // Keep a readable audit trail without duplicating private documents or reviewers' personal notes.
    const raw = row[key];
    const value = typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean'
      ? String(raw).slice(0, 400) : key === 'slot' && raw ? [raw.date, raw.start, raw.end, raw.room].join(' ') :
        key === 'tags' ? raw?.join(', ') : raw ? 'Updated' : 'Removed';
    return [key, value || 'Cleared'];
  }));
  return { pk, sk: 'HISTORY#' + row.id + '#' + at + '#' + randomUUID(), version: null,
    item: { by: user.email, at, changes } };
}

const defaults = {
  approved: 'We would love you to present {title} at {event}. Please confirm your participation and complete your speaker profile.',
  declined: 'Thank you for proposing {title}. We could not include this session in the program for {event}.',
  waitlisted: 'We have added {title} to the waitlist for {event}. We will let you know if a slot becomes available.',
  shortlisted: 'Your session {title} has been shortlisted for {event}.',
  submitted: 'Your proposal for {event} is in review.',
};

export function createDesk({ store, getOrganizer, readEdition, now, mailer, portalUrl, review, auth, digest }) {
  async function sendMail(message, { city, role, kind }) {
    const pk = eventKey(city);
    const at = now().toISOString();
    const sk = 'MAIL#' + role + '#' + at + '#' + randomUUID();
    const item = { at, to: message.to, subject: message.subject, kind, status: 'pending', version: randomUUID() };
    await store.write({ pk, sk, version: null, item });
    try {
      await mailer.send({ ...message, from: cityMailAddress(city.slug) || undefined });
      item.status = 'sent';
    } catch (error) {
      item.status = 'failed';
      throw error;
    } finally {
      try { await store.write({ pk, sk, version: item.version, item: { ...item, version: randomUUID() } }); }
      catch { console.error('Mail delivery log could not be finalized'); }
    }
  }

  async function decisionMail(city, row) {
    const pk = eventKey(city);
    const [prefs, saved] = await Promise.all([store.get(pk, 'DESK'), store.get(pk, 'EVENT')]);
    const variables = { name: row.name, title: row.title, event: saved?.event.title || city.name };
    const content = (prefs?.templates?.[row.status] || defaults[row.status]).replace(/\{(name|title|event)\}/g, (_, key) => variables[key]);
    try {
      await sendMail({
        to: row.email, subject: 'AWS Day ' + city.name + ' • ' + row.status,
        body: [content, row.feedback, 'Open your proposal and respond here', portalUrl(city.slug, 'speaker')].filter(Boolean).join('\n\n'),
      }, { city, role: 'speaker', kind: 'Decision' });
      return true;
    } catch { return false; }
  }

  async function deskView({ pk }) {
    const prefs = await store.get(pk, 'DESK');
    return { templates: { ...defaults, ...prefs?.templates }, alert: prefs?.alert || '',
      calendar: !!prefs?.calendar, version: prefs?.version || null };
  }

  async function desk(user, body, participants) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    must(permissionsOf(member).includes('speaker'), 403, 'Speaker management access is required.');
    const year = body.year ?? null;
    const edition = await readEdition(city, year, member.role === 'owner' || user.masterAdmin);
    const pk = eventKey(city, edition);
    if (!year) checkEdition(city, body);
    if (body.action === 'mailLog') {
      return (await store.list(pk, 'MAIL#speaker#')).reverse().map(({ at, to, subject, kind, status }) => ({ at, to, subject, kind, status }));
    }
    if (body.action === 'history') {
      const ctx = await participants.access(user, body, year);
      must(ctx.manager && ctx.row.role === 'speaker', 403, 'Choose a speaker you manage.');
      return (await store.list(pk, 'HISTORY#' + ctx.row.id + '#')).reverse().map(({ at, by, changes }) => ({ at, by, changes }));
    }
    must(year == null, 409, 'Archived records are read only.');
    if (body.action === 'preferences') {
      const templates = Object.fromEntries(Object.keys(defaults).map(key =>
        [key, text(body.templates?.[key], key + ' message', 3000) || defaults[key]]));
      const item = { templates, alert: text(body.alert, 'alert', 1000), calendar: body.calendar === true, version: randomUUID() };
      must(body.version === null || typeof body.version === 'string', 400, 'Refresh speaker settings.');
      const previous = await store.get(pk, 'DESK');
      const notify = item.alert && item.alert !== previous?.alert;
      await store.write(...guards, { pk, sk: 'DESK', version: body.version, item },
        ...(notify ? [digest.group(city, 'speaker', 'alert')] : []));
      return { saved: true };
    }
    if (body.action === 'bulk') {
      must(Array.isArray(body.items) && body.items.length && body.items.length <= 10 &&
        ['approved', 'waitlisted', 'declined', 'submitted', 'shortlisted'].includes(body.status), 400, 'Choose a decision and up to ten proposals per batch.');
      const results = [];
      // A failure for one proposal must not overwrite other committee decisions.
      for (const item of body.items) {
        try {
          must(typeof item?.version === 'string', 400, 'Choose a current proposal.');
          const row = await review(user, { id: item.id, version: item.version, slug: city.slug, edition, speakerOnly: true,
            status: body.status, email: body.email === true, feedback: body.feedback });
          results.push({ id: item.id, status: row.status, emailed: row.emailSent });
        } catch (error) {
          results.push({ id: item?.id, error: error.status ? error.message : 'Refresh and check the latest decision.' });
        }
      }
      return results;
    }
    const ctx = await participants.access(user, body);
    const { row } = ctx;
    must(ctx.manager && row.role === 'speaker', 403, 'Choose a speaker you manage.');
    must(body.version === row.version, 409, 'Refresh this proposal before making changes.');
    if (body.action === 'resend') {
      await auth.takeLimit('decision-reminder', city.slug + '/' + user.email, 40);
      return { emailSent: await decisionMail(city, row) };
    }
    const changes = { ...row };
    let publish = false;
    if (body.action === 'content') {
      changes.title = text(body.title, 'session title', 180, true);
      changes.track = text(body.track, 'track', 80);
      changes.details = text(body.details, 'abstract', 3500, true);
      if (row.profile) {
        changes.profile = { ...row.profile, name: text(body.name, 'speaker name', 160, true),
          title: text(body.tagline, 'speaker headline', 180), bio: text(body.bio, 'speaker biography', 1000, true) };
      }
      publish = !!row.confirmedAt;
    } else if (body.action === 'classify') {
      changes.tags = [...new Set(text(body.tags, 'tags', 500).split(',').map(s => s.trim()).filter(Boolean))];
      changes.flag = text(body.flag, 'flag', 60);
      must(['', 'No-show', 'Late cancellation', 'Conduct concern'].includes(changes.flag), 400, 'Choose an available flag.');
      if (body.comment) {
        const comment = text(body.comment, 'committee comment', 1200, true);
        changes.comments = [...(row.comments ?? []), { by: user.email, at: now().toISOString(), comment }];
      }
      must(!body.spam || row.status !== 'approved', 409, 'Reverse approval before marking spam.');
      changes.spam = body.spam === true;
    } else {
      must(false, 400, 'Unknown proposal action.');
    }
    const saved = publish && await store.get(pk, 'EVENT');
    await participants.commit({ ...ctx, publish, saved }, changes);
    return { saved: true };
  }
  return { sendMail, decisionMail, desk, deskView };
}

const icsText = value => String(value).replace(/\\/g, '\\\\').replace(/[\r\n]+/g, '\\n').replace(/[,;]/g, c => '\\' + c);
const icsTime = instant => new Date(instant).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';

export function speakerCalendar(row, event, pk, stamp) {
  const instant = localClock(event.timezone);
  const { date, start, end, room } = row.slot;
  const at = time => icsTime(instant(date + 'T' + time, 'speaker time'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AWS Day//Speaker times//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    'UID:' + hash(pk + row.id) + '@awsday.org', 'DTSTAMP:' + icsTime(stamp), 'DTSTART:' + at(start), 'DTEND:' + at(end),
    'SUMMARY:' + icsText(row.title), 'LOCATION:' + icsText(room), 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
