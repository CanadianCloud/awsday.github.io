import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { checkVersion, cityKey, editionOf, eventKey, ownerOf, permissionsOf } from './editions.mjs';
import { emailAddress, roles } from './event.mjs';
import { speakerCalendar } from './desk.mjs';
import { cityMailAddress, mailCity } from './mail-address.mjs';
import { WriteConflict } from './storage.mjs';

// These two partitions contain short-lived change markers only. No message text,
// answers, contract contents or plaintext email addresses go into the queue.
const GROUPS = 'PORTAL_DIGEST_GROUPS';
const PENDING = 'PORTAL_DIGEST_PENDING';
const settle = 10 * 60_000;
const expiry = at => Math.floor(at / 1000) + 7 * 86400;
const remove = ({ pk, sk, version }) => ({ pk, sk, version });
const changed = (a, b, keys) => keys.some(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
const coSpeakers = row => (row.coSpeakers ?? []).filter(co => co.acceptedAt && !co.declinedAt);
const shared = ['status', 'title', 'name', 'details', 'track', 'slot', 'withdrawnAt'];
const personal = [...shared, 'feedback', 'assignment', 'sponsorship', 'agreements', 'profile', 'coSpeakers'];
const testDomain = /(?:@|\.)(?:example\.(?:org|com|net)|example|invalid|test|localhost|simulator\.amazonses\.com)$/i;

function address(value) {
  try {
    const email = emailAddress(value);
    return testDomain.test(email) ? null : email;
  } catch { return null; }
}

// Resolve against the *current* application and accepted co-speakers. A private
// conversation belongs only to the applicant, never their co-speakers.
function recipients(row, kind) {
  if (!row || row.spam || row.demo || row.synthetic || row.sample || !roles.includes(row.role)) return [];
  const group = ['announcement', 'instructions', 'followup'].includes(kind);
  if (group && (row.status !== 'approved' || row.withdrawnAt)) return [];
  if (kind === 'alert' && row.withdrawnAt) return [];
  const emails = [row.email];
  if (row.role === 'speaker' && ['announcement', 'instructions', 'session', 'schedule'].includes(kind)) {
    emails.push(...coSpeakers(row).map(co => co.email));
  }
  return emails.map(address).filter(Boolean);
}

function localDate(timeZone) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return instant => {
    const parts = formatter.formatToParts(instant);
    return ['year', 'month', 'day'].map(name => parts.find(p => p.type === name).value).join('-');
  };
}

function calendar(rows, event, pk, now) {
  if (!rows.length) return;
  const entries = rows.map(row => speakerCalendar(row, event, pk, now));
  // Multiple proposals can belong to the same speaker. Send one calendar.
  return entries[0].slice(0, entries[0].indexOf('BEGIN:VEVENT')) +
    entries.map(ics => ics.slice(ics.indexOf('BEGIN:VEVENT'), ics.indexOf('END:VCALENDAR'))).join('') +
    'END:VCALENDAR\r\n';
}

export function createDigests({ store, mailer, now = () => new Date(), portalUrl }) {
  function marker(pk, city, role, kind, extra, at = now().getTime()) {
    const id = randomUUID();
    return { pk, sk: id, version: null, item: {
      slug: city.slug, edition: editionOf(city), role, kind, at, version: id, expiresAt: expiry(at), ...extra,
    } };
  }

  // Include the returned write in the same transaction as the portal change.
  // Large role announcements only add one write, even for thousands of people.
  function group(city, role, kind, only) {
    return marker(GROUPS, city, role, kind, only ? { only: only.map(email => hash(email.toLowerCase())) } : {});
  }

  function application(city, row, kind = 'application', to = row.email) {
    return marker(PENDING, city, row.role, kind, { id: row.id, target: hash(to.toLowerCase()) });
  }

  function updates(city, before, after, actor, explicitDecision = false) {
    const writes = [];
    if (after.spam) return writes;
    const schedule = changed(before, after, ['slot']) && after.slot && after.status === 'approved';
    if (after.email !== actor && !(explicitDecision && before.status !== after.status) && changed(before, after, personal)) {
      writes.push(application(city, after, schedule ? 'schedule' : 'application'));
    }
    if (after.role === 'speaker' && changed(before, after, shared)) {
      for (const co of coSpeakers(after)) {
        if (co.email !== actor) writes.push(application(city, after, schedule ? 'schedule' : 'session', co.email));
      }
    }
    return writes;
  }

  function settings(city, before, after) {
    if (!before) return [];
    const logistics = after.published && changed(before, after, ['startDate', 'endDate', 'timezone', 'venue', 'address', 'mapUrl']);
    return roles.filter(role => logistics || changed(before.roleInfo ?? {}, after.roleInfo ?? {}, [role]))
      .map(role => group(city, role, 'instructions'));
  }

  async function discard(items) {
    for (let i = 0; i < items.length; i += 90) {
      await store.write(...items.slice(i, i + 90).map(remove));
    }
  }

  // Look up the current team again on every attempt, including next-day
  // deliveries. Keep the raw membership version for the send reservation.
  async function mailboxRecipients(city) {
    const audience = new Map();
    const members = await store.list(cityKey(city.slug), 'TEAM#');
    for (const member of [...members, { role: 'owner', email: ownerOf(city) }]) {
      if (member.role !== 'owner' && (member.role !== 'organizer' || !permissionsOf(member).includes('communications'))) continue;
      const to = address(member.email);
      if (!to) continue;
      // Never trigger another city's inbox notification from this one.
      const slug = mailCity(to);
      if (slug && (slug === city.slug || (await store.get('CITIES', slug))?.status === 'approved')) continue;
      audience.set(hash(to), { to, member });
    }
    return audience;
  }

  async function flush({ limit = 50, deadline = Infinity } = {}) {
    const stats = { sent: 0, failed: 0, deferred: 0 };
    const start = now().getTime();
    const timeLeft = () => Date.now() + 7000 < deadline;
    const events = new Map();
    const [groups, queue] = await Promise.all([store.list(GROUPS), store.list(PENDING)]);
    for (const task of [...groups, ...queue].sort((a, b) => a.at - b.at)) {
      const key = eventKey(task);
      if (!events.has(key)) events.set(key, []);
      events.get(key).push(task);
    }
    for (const [pk, markers] of events) {
      if (!timeLeft() || stats.sent + stats.failed >= limit) break;
      try {
        const city = await store.get('CITIES', markers[0].slug);
        if (city?.status !== 'approved' || eventKey(city) !== pk) {
          await discard(markers);
          continue;
        }
        const saved = await store.get(pk, 'EVENT');
        // A city can receive mail before the owner creates the first event.
        const tasks = saved ? markers : markers.filter(t => t.role === 'mailbox');
        if (!tasks.length) continue;
        const dateAt = localDate(saved?.event.timezone);
        const day = dateAt(now());
        const prefix = 'DIGEST#' + day + '#';
        const claimed = new Set((await store.list(pk, prefix)).map(item => item.sk));
        // Don't reload an entire city's applications every five minutes just
        // to wait for tomorrow. Read individual records for small queues.
        const pending = tasks.filter(t => t.pk === GROUPS || !claimed.has(prefix + t.target));
        if (!pending.length) {
          stats.deferred += new Set(tasks.map(t => t.target)).size;
          continue;
        }
        const team = pending.some(t => t.role === 'mailbox') ? await mailboxRecipients(city) : new Map();
        const participants = pending.filter(t => t.role !== 'mailbox');
        const ids = new Set(participants.filter(t => t.id).map(t => t.id));
        const fanout = participants.some(t => t.pk === GROUPS);
        const [prefs, program] = pending.some(t => t.kind === 'schedule')
          ? await Promise.all([store.get(pk, 'DESK'), store.get(pk, 'PROGRAM')]) : [];
        const records = fanout || ids.size > 15
          ? await store.list(pk, 'APPLICATION#')
          : (await Promise.all([...ids].map(id => store.get(pk, 'APPLICATION#' + id)))).filter(Boolean);
        const apps = new Map(records.map(row => [row.id, row]));
        const recipientsByHash = new Map();
        const deferred = new Set();
        const stale = [];
        function collect(task) {
          if (claimed.has(prefix + task.target)) { deferred.add(task.target); return; }
          const row = apps.get(task.id);
          const to = task.role === 'mailbox' ? team.get(task.target)?.to :
            row?.role === task.role && recipients(row, task.kind).find(email => hash(email) === task.target);
          if (!to) { stale.push(task); return; }
          if (!recipientsByHash.has(task.target)) recipientsByHash.set(task.target, { to, items: [] });
          recipientsByHash.get(task.target).items.push(task);
        }
        for (const task of tasks) {
          if (task.expiresAt <= start / 1000) { stale.push(task); continue; }
          if (task.pk === PENDING) { collect(task); continue; }
          // A cursor and the newly queued recipients commit together. A worker
          // timeout never leaves part of a large group silently unqueued.
          const audience = new Map();
          if (task.role === 'mailbox') {
            for (const target of team.keys()) {
              if (!task.cursor || target > task.cursor) audience.set(target, null);
            }
          } else {
            for (const row of records) {
              if (row.role !== task.role) continue;
              for (const email of recipients(row, task.kind)) {
                const target = hash(email);
                if ((!task.only || task.only.includes(target)) && (!task.cursor || target > task.cursor)) {
                  audience.set(target, row.id);
                }
              }
            }
          }
          const targets = [...audience.keys()].sort();
          let source = task;
          for (let i = 0; i < Math.max(1, targets.length) && timeLeft(); i += 90) {
            const page = targets.slice(i, i + 90);
            const writes = page.map(target => marker(PENDING, city, task.role, task.kind,
              { id: audience.get(target), target }, task.at));
            const next = i + page.length < targets.length
              ? { ...source, cursor: page.at(-1), version: randomUUID() } : undefined;
            await store.write(checkVersion(city), ...writes, { ...remove(source), item: next });
            for (const w of writes) collect({ ...w.item, pk: w.pk, sk: w.sk });
            source = next;
          }
        }
        if (stale.length) await discard(stale);
        stats.deferred += deferred.size;
        for (const [target, { to, items }] of recipientsByHash) {
          if (!timeLeft() || stats.sent + stats.failed >= limit || dateAt(now()) !== day) break;
          const sk = prefix + target;
          const inbox = items.some(task => task.role === 'mailbox');
          if (!inbox && !items.some(task => task.at + settle <= start)) { stats.deferred++; continue; }
          const byRole = new Map(items.filter(task => task.role !== 'mailbox').map(task => [task.role, apps.get(task.id)]));
          const sessions = saved && prefs?.calendar ? [...new Set(items.filter(t => t.kind === 'schedule')
            .map(t => apps.get(t.id)).filter(row => row.slot && !row.withdrawnAt && row.status === 'approved'))] : [];
          const links = [...byRole.keys()].map(role => role[0].toUpperCase() + role.slice(1) + ' portal\n' + portalUrl(city.slug, role));
          if (inbox) {
            const url = new URL(portalUrl(city.slug));
            url.searchParams.set('tab', 'mailbox');
            links.unshift('New email in your shared committee inbox. Sign in to read it.\n' + url.href);
          }
          const subject = !inbox ? 'Portal updates' : byRole.size ? 'New mail and portal updates' : 'New committee mail';
          const message = {
            from: cityMailAddress(city.slug) || undefined, to,
            subject: 'AWS Day ' + city.name.replace(/[\r\n]/g, ' ') + ' • ' + subject,
            body: [...(byRole.size ? ['Your event portal has updates. Sign in to read them privately.'] : []), ...links,
              'We combine updates for this event into one notification per day.'].join('\n\n'),
            calendar: calendar(sessions, saved?.event, pk, now()),
          };
          const version = randomUUID();
          const reservation = { version, expiresAt: expiry(start), status: 'sending' };
          // Reserve before contacting SES. Simultaneous workers and ambiguous
          // timeouts cannot re-send today. Failed attempts remain queued.
          const guards = [...byRole.values()].map(checkVersion);
          if (inbox && team.get(target).member.role === 'organizer') guards.push(checkVersion(team.get(target).member));
          // PROGRAM changes with every managed slot or approved co-speaker
          // change. Guarding it keeps multi-session calendars in one snapshot.
          if (sessions.length) guards.push(checkVersion(prefs),
            { pk, sk: 'PROGRAM', version: program?.version ?? null, check: true });
          try {
            const eventGuard = saved ? checkVersion(saved) : { pk, sk: 'EVENT', version: null, check: true };
            await store.write(checkVersion(city), eventGuard, checkVersion(items[0]), ...guards,
              { pk, sk, version: null, item: reservation });
          } catch (error) {
            if (!(error instanceof WriteConflict)) throw error;
            stats.deferred++;
            continue;
          }
          try {
            await mailer.send(message);
            stats.sent++;
            reservation.status = 'sent';
          } catch {
            stats.failed++;
            reservation.status = 'failed';
          }
          const done = reservation.status === 'sent' ? items : [];
          await store.write({ pk, sk, version, item: reservation }, ...done.slice(0, 90).map(remove));
          if (done.length > 90) await discard(done.slice(90));
        }
      } catch (error) {
        // A concurrent edit or rollover must not block delivery to other cities.
        if (!(error instanceof WriteConflict)) console.error('Portal digest processing failed', error?.name);
      }
    }
    return stats;
  }
  return { group, application, updates, settings, flush };
}
