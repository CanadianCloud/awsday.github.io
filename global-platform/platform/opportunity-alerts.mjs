import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { matchesLocation } from './alert-places.mjs';
import { checkVersion, cityKey, editionOf } from './editions.mjs';
import { publicEvent } from './event.mjs';
import { WriteConflict } from './storage.mjs';

const labels = { sponsor: 'Sponsor this event', speaker: 'Submit a talk', volunteer: 'Apply to volunteer' };
const roles = Object.keys(labels);
const progress = { pk: 'ALERT_WORKER', sk: 'cursor' };
const hour = 3600_000;
const dateLabel = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'long' });
const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

// Calendar arithmetic on the published local date. May 31 maps to February
// 28 (or 29), even across daylight saving transitions.
export function reminderDate(start) {
  const d = new Date(start + 'T00:00Z');
  const month = d.getUTCMonth() - 3;
  const last = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate();
  d.setUTCMonth(month, Math.min(d.getUTCDate(), last));
  return d.toISOString().slice(0, 10);
}

function localDay(now, timeZone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timeZone || 'UTC' }).format(now);
}

// Use only public city pages, including the approved coming-soon page.
// Remember the start of each observed opening, so a corrected title or an
// unrelated program change never sends the same opportunity a second time.
async function snapshot(store, city, previous, now) {
  const page = await store.get(cityKey(city.slug), 'PUBLIC_EVENT');
  if (!page?.event || (!page.event.published && !page.event.comingSoon)) return;
  const event = page.event.published ? publicEvent(page.event, now) : {};
  const today = localDay(now, event.timezone);
  const end = page.event.endDate || page.event.startDate;
  if (end && end < today) return;
  const edition = editionOf(city);
  const sameEdition = previous?.edition === edition;
  const open = {};
  for (const role of roles) {
    if (event.applicationOpen?.[role]) open[role] = (sameEdition && previous.open[role]) || randomUUID();
  }
  const start = event.startDate;
  const reminder = start && today >= reminderDate(start) && today < start ? start : '';
  const guards = [checkVersion(city), checkVersion(page)];
  if (!sameEdition || JSON.stringify(previous.open) !== JSON.stringify(open)) {
    const item = { version: randomUUID(), edition, open };
    await store.write(...guards, { pk: 'ALERT_WINDOWS', sk: city.slug, version: previous?.version ?? null, item });
  }
  return { city, guards, edition, start, open, reminder, today };
}

function match(event, subscriber, before, at) {
  const { city, open, reminder, edition } = event;
  const { roles: selected, triggers } = subscriber.preferences;
  const interested = roles.filter(role => selected[role] && matchesLocation(selected[role], city));
  if (!interested.length) return;
  // Backfill currently open calls, but never describe a pre-existing city as new.
  const approvedAt = Date.parse(city.decidedAt);
  const newCity = triggers.includes('city') && !before?.announced && approvedAt <= at &&
    approvedAt >= Math.max(Date.parse(subscriber.createdAt), at - 7 * 24 * hour);
  const current = before?.edition === edition ? before : null;
  const dateSet = triggers.includes('date') && event.start && event.start !== current?.date;
  const due = triggers.includes('reminder') && reminder && reminder !== current?.reminder;
  const available = interested.filter(role => open[role]);
  const newlyOpen = triggers.includes('open') && available.some(role => current?.open?.[role] !== open[role]);
  if (!newCity && !dateSet && !due && !newlyOpen) return;
  const record = {
    version: randomUUID(), edition, announced: !!(newCity || before?.announced),
    date: dateSet ? event.start : current?.date || '',
    reminder: due ? reminder : current?.reminder || '',
    open: { ...current?.open }, expiresAt: Math.floor(at / 1000) + 400 * 86400,
  };
  if (newlyOpen) for (const role of available) record.open[role] = open[role];
  const place = [clean(city.name), clean(city.country)].filter(Boolean).join(', ');
  return { event, place, available, newCity, due, dateSet, before, record };
}

export function createOpportunityAlerts({ store, mailer, portalUrl, publicDomain, now }) {
  function format({ event, place, available, newCity, due, dateSet, before }) {
    const { city, start, today } = event;
    const notices = [];
    if (newCity) notices.push('New AWS Day city');
    if (dateSet) notices.push(before?.edition === event.edition && before.date ? 'Event date changed' : 'Event date announced');
    if (due) notices.push(today === reminderDate(start) ? 'Three months to go' : 'Coming up');
    if (available.length) notices.push('Applications open');
    const date = start ? ' · ' + dateLabel.format(new Date(start + 'T00:00Z')) : '';
    return [place + date, notices.join(' · '), 'https://' + city.slug + '.' + publicDomain + '/',
      ...available.map(role => labels[role] + '\n' + portalUrl(city.slug, role))].join('\n');
  }

  async function deliver(subscriber, events, stats) {
    const at = now().getTime();
    const pk = 'ALERT_LOG#' + hash(subscriber.unsubscribeKey);
    const history = new Map((await store.list(pk)).map(row => [row.sk, row]));
    // Three operations per city plus a final check of consent in a DynamoDB
    // transaction. Overflow is still eligible on the next pass.
    const matches = events.map(event => match(event, subscriber, history.get(event.city.slug), at))
      .filter(Boolean).slice(0, 30);
    if (!matches.length) return;
    const rows = matches.map(({ event, before, record }) => ({
      pk, sk: event.city.slug, version: before?.version ?? null, item: record,
    }));
    const subject = matches.length === 1 ? 'AWS Day · ' + matches[0].place : 'AWS Day opportunities in ' + matches.length + ' cities';
    const base = 'https://' + publicDomain + '/#alerts/';
    const body = [...matches.map(format), 'You chose these opportunity alerts on AWS Day. Each event accepts applications separately.',
      'Manage your applications and alerts\nhttps://' + publicDomain + '/organize/?profile=1', 'Unsubscribe from all opportunity alerts\n' + base + 'unsubscribe/' + subscriber.unsubscribeKey,
    ].join('\n\n');
    await store.write(checkVersion(subscriber), ...matches.flatMap(item => item.event.guards), ...rows);
    try {
      await mailer.send({ to: subscriber.email, subject, body, opportunityAlert: true });
      stats.sent++;
    } catch (error) {
      stats.failed++;
      // Only a definite rejection can be retried. SES has no idempotency
      // token and may have accepted a delivery whose response timed out.
      if (error?.$metadata?.httpStatusCode === 429 || error?.$metadata?.httpStatusCode >= 500) {
        await store.write(...rows.map(({ pk, sk, item }, i) => ({
          pk, sk, version: item.version, item: matches[i].before,
        })));
      }
    }
  }

  async function flush({ deadline = Infinity, limit = 500 } = {}) {
    const stats = { checked: 0, sent: 0, failed: 0 };
    const timeLeft = () => Date.now() + 11000 < deadline;
    const checkpoint = await store.get(progress.pk, progress.sk);
    const clock = now();
    if (!timeLeft() || checkpoint?.nextAt > clock.getTime()) return stats;
    const batch = await store.page('ALERT_SUBSCRIBERS', checkpoint?.after, limit);
    const events = [];
    if (batch.items.length) {
      const cities = (await store.list('CITIES')).filter(city => city.status === 'approved');
      const windows = new Map((await store.list('ALERT_WINDOWS')).map(row => [row.sk, row]));
      for (let i = 0; i < cities.length; i += 8) {
        if (!timeLeft()) return stats;
        const pages = await Promise.all(cities.slice(i, i + 8).map(async city => {
          try { return await snapshot(store, city, windows.get(city.slug), clock); }
          catch (error) {
            if (!(error instanceof WriteConflict)) console.error('AWS Day alert calendar failed', error?.name);
          }
        }));
        events.push(...pages.filter(Boolean));
      }
    }
    let after = checkpoint?.after;
    for (const subscriber of batch.items) {
      if (!timeLeft()) break;
      try {
        if (events.length) await deliver(subscriber, events, stats);
      } catch (error) {
        if (!(error instanceof WriteConflict)) {
          stats.failed++;
          console.error('AWS Day opportunity alert failed', error?.name);
        }
      }
      after = subscriber.sk;
      stats.checked++;
    }
    const more = batch.more || stats.checked < batch.items.length;
    try {
      await store.write({ ...progress, version: checkpoint?.version ?? null, item: {
        version: randomUUID(), after: more ? after : null, nextAt: more ? 0 : clock.getTime() + 4 * 60000,
      } });
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
    return stats;
  }
  return { flush };
}
