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
const expiry = at => Math.floor(at / 1000) + 7 * 86400;
const remove = ({ pk, sk, version }) => ({ pk, sk, version });
const testDomain = /(?:@|\.)(?:example\.(?:org|com|net)|example|invalid|test|localhost|simulator\.amazonses\.com)$/i;

function address(value) {
  try {
    const email = emailAddress(value);
    return testDomain.test(email) ? null : email;
  } catch { return null; }
}

// A chat belongs to the applicant. Neither committee contacts nor co-speakers
// inherit permission to receive that applicant's summary.
function applicant(row, task) {
  if (!row || row.spam || row.demo || row.synthetic || row.sample || row.withdrawnAt ||
      !roles.includes(row.role) || row.role !== task.role) return;
  const to = address(row.email);
  if (to && hash(to) === task.target) return to;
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

  // Commit each marker with the underlying change. In particular the marker
  // and its reply must agree on the timestamp even at local midnight.
  function chat(city, row, at) {
    return marker(PENDING, city, row.role, 'chat',
      { id: row.id, target: hash(row.email.toLowerCase()) }, Date.parse(at));
  }

  function schedule(city, row) {
    return marker(PENDING, city, row.role, 'schedule', { id: row.id, target: hash(row.email.toLowerCase()) });
  }

  function inbox(city) {
    return marker(GROUPS, city, 'mailbox', 'inbox', {});
  }

  function chatSummary(city, chats, timeZone) {
    const clock = new Intl.DateTimeFormat('en', {
      timeZone: timeZone || 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    const links = ['New messages from the organizing committee. Sign in to read and reply privately.'];
    for (const role of roles) {
      const messages = chats.filter(item => item.role === role);
      if (!messages.length) continue;
      const count = messages.length;
      const threads = new Set(messages.map(item => item.id)).size;
      const label = role[0].toUpperCase() + role.slice(1);
      links.push(label + ' · ' + count + ' new message' + (count === 1 ? '' : 's') +
        (threads > 1 ? ' in ' + threads + ' chats' : '') + '\nLatest on ' + clock.format(messages.at(-1).at) +
        '\n' + portalUrl(city.slug, role) + '#chat');
    }
    return links;
  }

  async function discard(items) {
    for (let i = 0; i < items.length; i += 90) {
      await store.write(...items.slice(i, i + 90).map(remove));
    }
  }

  // The sent reservation and the first batch of deletes commit together.
  // If cleanup of a longer conversation is interrupted, the receipt keeps
  // the remaining immutable keys out of all subsequent daily summaries.
  async function finishCleanup(receipt) {
    for (let i = 0; i < receipt.keys.length; i += 90) {
      await store.write(...receipt.keys.slice(i, i + 90).map(sk => ({ pk: PENDING, sk })));
    }
    await store.write(remove(receipt));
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
        const receipts = markers.filter(t => t.kind === 'cleanup');
        const delivered = new Set(receipts.flatMap(t => t.keys));
        for (const receipt of receipts) await finishCleanup(receipt);
        const saved = await store.get(pk, 'EVENT');
        const dateAt = localDate(saved?.event.timezone);
        const day = dateAt(start);
        // An inbox alert can still run on the first tick. Only summarize a
        // completed local day, including on short or long daylight-saving days.
        // Legacy generic markers cannot reliably distinguish chat from edits.
        const tasks = [];
        const stale = [];
        for (const task of markers) {
          if (task.kind === 'cleanup' || delivered.has(task.sk)) continue;
          if (task.expiresAt <= start / 1000) stale.push(task);
          else if (task.role === 'mailbox' && task.kind === 'inbox') tasks.push(task);
          else if (task.pk !== PENDING || !['chat', 'schedule'].includes(task.kind)) stale.push(task);
          else if (saved && dateAt(task.at) < day) tasks.push(task);
        }
        if (stale.length) await discard(stale);
        const activeChats = new Set(tasks.filter(t => t.kind === 'chat').map(t => t.id));
        // A time change alone never sends a message. Only attach calendars
        // to a summary with new replies, never to an unrelated inbox alert.
        const ready = tasks.filter(t => t.kind !== 'schedule' || activeChats.has(t.id));
        if (!ready.length) continue;
        const prefix = 'DIGEST#' + day + '#';
        const claimed = new Set((await store.list(pk, prefix)).map(item => item.sk));
        // Don't reload an entire city's applications every five minutes just
        // to wait for tomorrow. Read individual records for small queues.
        const pending = ready.filter(t => t.pk === GROUPS || !claimed.has(prefix + t.target));
        if (!pending.length) {
          stats.deferred += new Set(ready.map(t => t.target)).size;
          continue;
        }
        const team = pending.some(t => t.role === 'mailbox') ? await mailboxRecipients(city) : new Map();
        const participants = pending.filter(t => t.role !== 'mailbox');
        const ids = new Set(participants.filter(t => t.id).map(t => t.id));
        const [prefs, program] = pending.some(t => t.kind === 'schedule')
          ? await Promise.all([store.get(pk, 'DESK'), store.get(pk, 'PROGRAM')]) : [];
        const records = ids.size > 15
          ? await store.list(pk, 'APPLICATION#')
          : (await Promise.all([...ids].map(id => store.get(pk, 'APPLICATION#' + id)))).filter(Boolean);
        const apps = new Map(records.map(row => [row.id, row]));
        const recipientsByHash = new Map();
        const deferred = new Set();
        const revoked = [];
        function collect(task) {
          if (claimed.has(prefix + task.target)) { deferred.add(task.target); return; }
          const row = apps.get(task.id);
          const to = task.role === 'mailbox' ? team.get(task.target)?.to : applicant(row, task);
          if (!to) { revoked.push(task); return; }
          if (!recipientsByHash.has(task.target)) recipientsByHash.set(task.target, { to, items: [] });
          recipientsByHash.get(task.target).items.push(task);
        }
        for (const task of ready) {
          if (task.pk === PENDING) { collect(task); continue; }
          // Only incoming committee mail needs a group fan-out. Save the cursor
          // atomically with each page so a timeout can resume safely.
          const targets = [...team.keys()].filter(target => !task.cursor || target > task.cursor).sort();
          let source = task;
          for (let i = 0; i < Math.max(1, targets.length) && timeLeft(); i += 90) {
            const page = targets.slice(i, i + 90);
            const writes = page.map(target => marker(PENDING, city, task.role, task.kind,
              { target }, task.at));
            const next = i + page.length < targets.length
              ? { ...source, cursor: page.at(-1), version: randomUUID() } : undefined;
            await store.write(checkVersion(city), ...writes, { ...remove(source), item: next });
            for (const w of writes) collect({ ...w.item, pk: w.pk, sk: w.sk });
            source = next;
          }
        }
        if (revoked.length) await discard(revoked);
        stats.deferred += deferred.size;
        for (const [target, { to, items }] of recipientsByHash) {
          if (!timeLeft() || stats.sent + stats.failed >= limit || dateAt(now()) !== day) break;
          const sk = prefix + target;
          const inbox = items.some(task => task.role === 'mailbox');
          const chats = items.filter(t => t.kind === 'chat');
          if (!inbox && !chats.length) continue;
          const sessions = chats.length && prefs?.calendar ? [...new Set(items.filter(t => t.kind === 'schedule')
            .map(t => apps.get(t.id)).filter(row => row.role === 'speaker' && row.slot && row.status === 'approved'))] : [];
          const links = chats.length ? chatSummary(city, chats, saved.event.timezone) : [];
          if (inbox) {
            const url = new URL(portalUrl(city.slug));
            url.searchParams.set('tab', 'mailbox');
            links.unshift('New email in your shared committee inbox. Sign in to read it.\n' + url.href);
          }
          const subject = !inbox ? 'Daily chat summary' : chats.length ? 'Committee mail and daily chat summary' : 'New committee mail';
          const message = {
            from: cityMailAddress(city.slug) || undefined, to,
            subject: 'AWS Day ' + city.name.replace(/[\r\n]/g, ' ') + ' • ' + subject,
            body: links.join('\n\n'),
            calendar: calendar(sessions, saved?.event, pk, now()),
          };
          const version = randomUUID();
          const reservation = { version, expiresAt: expiry(start), status: 'sending' };
          // Reserve before contacting SES. Simultaneous workers and ambiguous
          // timeouts cannot re-send today. Failed attempts remain queued.
          const applications = new Set(chats.map(task => apps.get(task.id)));
          const appGuards = [...applications].map(checkVersion);
          const guards = [];
          if (inbox && team.get(target).member.role === 'organizer') guards.push(checkVersion(team.get(target).member));
          // PROGRAM changes with every managed slot or approved co-speaker
          // change. Guarding it keeps multi-session calendars in one snapshot.
          if (sessions.length) guards.push(checkVersion(prefs),
            { pk, sk: 'PROGRAM', version: program?.version ?? null, check: true });
          try {
            const eventGuard = saved ? checkVersion(saved) : { pk, sk: 'EVENT', version: null, check: true };
            // Very large calls can allow 100+ proposals per person. Validate
            // overflow in bounded batches before the final reservation. The
            // immutable application IDs already bind every chat to this email.
            while (appGuards.length > 90) await store.write(...appGuards.splice(0, 90));
            await store.write(checkVersion(city), eventGuard, checkVersion(items[0]), ...appGuards, ...guards,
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
          const cleanup = done.length > 90 ? marker(PENDING, city, 'system', 'cleanup',
            { keys: done.slice(90).map(t => t.sk) }, start) : null;
          await store.write({ pk, sk, version, item: reservation }, ...done.slice(0, 90).map(remove),
            ...(cleanup ? [cleanup] : []));
          if (cleanup) await finishCleanup({ pk: PENDING, sk: cleanup.sk, ...cleanup.item });
        }
      } catch (error) {
        // A concurrent edit or rollover must not block delivery to other cities.
        if (!(error instanceof WriteConflict)) console.error('Portal digest processing failed', error?.name);
      }
    }
    return stats;
  }
  return { inbox, chat, schedule, flush };
}
