import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hash } from './auth.mjs';
import { Problem, citySlug, localClock, publicEvent, text } from './event.mjs';
import { checkEdition, checkVersion, cityKey, editionOf, eventKey, must, permissionsOf } from './editions.mjs';
import { buildProgram } from './program.mjs';
import { WriteConflict } from './storage.mjs';
import { agendaCalendar } from '../public/organize/attendee-calendar.js';
import { appIcon, checkedIcon } from './attendee-icon.mjs';

const SETTINGS = 'ATTENDEE';
const defaults = { title: '', color: '#104633', feedback: false, version: null };
const reactions = new Set(['useful', 'inspired', 'curious', '']);
const assets = new Map([
  ['', ['attendee/index.html', 'text/html']],
  ['embed', ['attendee/embed.html', 'text/html']],
  ['app.js', ['attendee/app.js', 'text/javascript']],
  ['attendee-view.js', ['organize/attendee-view.js', 'text/javascript']],
  ['attendee-calendar.js', ['organize/attendee-calendar.js', 'text/javascript']],
  ['attendee.css', ['organize/attendee.css', 'text/css']],
  ['sw.js', ['attendee/sw.js', 'text/javascript']],
]);

const digest = parts => hash(JSON.stringify(parts)).slice(0, 24);
const webLink = value => {
  if (!value) return '';
  const url = URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password ? url.href : '';
};
const colorPattern = /^#[a-f\d]{6}$/i;
const idPattern = /^[a-z0-9_-]{1,95}$/i;

function agendaFor(event, city, edition, settings, date, domain) {
  const key = digest([city.slug, edition]);
  const clock = localClock(event.timezone);
  function instant(day, time) {
    if (!day || !time || !event.timezone) return '';
    try { return new Date(clock(day + 'T' + time, 'agenda')).toISOString(); }
    catch { return ''; } // A legacy, invalid spring-forward minute has no calendar entry.
  }
  const ids = new Set();
  const sessions = event.schedule.map((item, index) => {
    const { title, speaker, start, end, track, streamUrl, recordingUrl } = item;
    const day = item.date || event.startDate || '';
    const room = item.room || item.track || '';
    let id = typeof item.id === 'string' && idPattern.test(item.id) ? item.id : digest([key, title, speaker]);
    if (ids.has(id)) id = digest([id, index]);
    ids.add(id);
    return {
      id, title, speaker, track, room, roomId: room ? digest([key, room]) : '', start, end, date: day,
      startAt: instant(day, start), endAt: instant(day, end),
      streamUrl: webLink(streamUrl), recordingUrl: webLink(recordingUrl),
      fields: (item.fields || []).map(({ label, value }) => ({ label, value: String(value) })),
      color: colorPattern.test(item.color) ? item.color : '',
    };
  });
  sessions.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  return {
    key, title: settings.title || event.title, venue: event.venue, timezone: event.timezone,
    url: 'https://' + city.slug + '.' + domain + '/attend/', color: settings.color,
    feedback: settings.feedback, generatedAt: date.toISOString(), sessions,
    speakers: (event.speakers || []).map(({ name, title, bio, photoUrl }) => ({ name, title, bio, photoUrl: webLink(photoUrl) })),
  };
}

function agendaText(agenda) {
  const lines = [agenda.title, [agenda.venue, agenda.timezone].filter(Boolean).join(' · '), agenda.url];
  for (const item of agenda.sessions) {
    const when = [item.date, [item.start, item.end].filter(Boolean).join('–'), item.room].filter(Boolean).join(' · ');
    lines.push('', when, [item.title, item.speaker].filter(Boolean).join(' — '));
    for (const url of [item.streamUrl, item.recordingUrl]) if (url) lines.push(url);
  }
  return lines.join('\n') + '\n';
}

const escape = value => String(value ?? '').replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function agendaXml(agenda) {
  // Keys are fixed by agendaFor. User-supplied labels only appear as text.
  const itemName = { sessions: 'session', speakers: 'speaker', fields: 'field' };
  const xml = (key, value) => {
    const content = Array.isArray(value) ? value.map(entry => xml(itemName[key], entry)).join('') :
      value && typeof value === 'object' ? Object.entries(value).map(([k, v]) => xml(k, v)).join('') : escape(value);
    return '<' + key + '>' + content + '</' + key + '>';
  };
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml('agenda', agenda);
}

function response(request, data, type, options = {}) {
  const { status = 200, cors, embed, headers } = options;
  return new Response(request.method === 'HEAD' ? null : data, {
    status, headers: {
      'content-type': type === 'image/png' ? type : type + '; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; img-src 'self' https:; frame-ancestors " +
        (embed ? 'https: http://localhost:* http://127.0.0.1:*' : "'none'"),
      ...(cors && { 'access-control-allow-origin': '*' }), ...headers,
    },
  });
}

const feedbackKey = (pk, token) => digest([pk, token]);
export function createAttendees({ store, getCity, getOrganizer, auth, now, publicDomain = 'awsday.org' }) {
  function allowed(member) {
    const permissions = permissionsOf(member);
    return { manage: permissions.includes('website'), analyze: permissions.includes('speaker') };
  }

  async function workspace({ pk, member }) {
    const { manage, analyze } = allowed(member);
    if (!manage && !analyze) return undefined;
    const settings = await store.get(pk, SETTINGS) || defaults;
    const { title, color, feedback, version } = settings;
    return { manage, analyze, title, color, feedback, version, customIcon: !!settings.icon };
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    const { manage, analyze } = allowed(member);
    const archived = body.year != null;
    let edition = editionOf(city);
    if (archived) {
      must(member.role === 'owner' || user.masterAdmin, 403, 'Only the owner can inspect past feedback.');
      must(body.action === 'results' && /^20\d{2}$/.test(String(body.year)), 400, 'Choose an archived year.');
      const record = await store.get(cityKey(city.slug), 'ARCHIVE#' + body.year);
      edition = must(record, 404, 'Past event not found.').edition;
    } else checkEdition(city, body);
    const pk = eventKey(city, edition);
    if (body.action === 'publicAgenda') {
      must(manage || analyze, 403, 'Ask the owner for speaker or website access.');
      const [record, settings] = await Promise.all([
        store.get(cityKey(city.slug), 'PUBLIC_EVENT'), store.get(pk, SETTINGS),
      ]);
      must(record?.event.published, 409, 'Publish this event first.');
      const at = now();
      return agendaFor(publicEvent(record.event, at), city, edition, settings || defaults, at, publicDomain);
    }
    if (body.action === 'results') {
      must(analyze || manage, 403, 'Ask the owner for speaker or website access.');
      const rows = await store.list(pk, 'FEEDBACK#');
      const offset = body.after ? rows.findIndex(r => r.sk === body.after) + 1 : 0;
      must(!body.after || offset > 0, 409, 'Refresh to see updated feedback.');
      const batch = rows.slice(offset, offset + 500);
      return {
        rows: batch.map(({ title, session, person, rating, reaction, at }) => ({ title, session, person, rating, reaction, at })),
        after: offset + batch.length < rows.length ? batch.at(-1).sk : null,
      };
    }
    must(manage, 403, 'Website access is required to change or preview the app.');
    const old = await store.get(pk, SETTINGS);
    if (body.action === 'preview') {
      const event = (await store.get(pk, 'EVENT'))?.event;
      must(event, 409, 'Save an event before testing the app.');
      const at = text(body.at, 'simulation time', 16);
      const date = at ? new Date(localClock(event.timezone)(at, 'simulation time')) : now();
      const sample = buildProgram(event, await store.list(pk, 'APPLICATION#'));
      return agendaFor(publicEvent(sample, date), city, edition, old || defaults, date, publicDomain);
    }
    must(body.action === 'configure', 400, 'Choose a valid app setting.');
    must(body.version === (old?.version ?? null), 409, 'App settings changed. Refresh before saving.');
    const title = text(body.title, 'app title', 80);
    const color = text(body.color, 'theme color', 7, true);
    must(colorPattern.test(color), 400, 'Choose a valid app color.');
    const icon = body.icon === undefined ? old?.icon || '' : checkedIcon(body.icon);
    const settings = { title, color, icon, feedback: body.feedback === true, version: randomUUID() };
    await store.write({ pk, sk: SETTINGS, version: old?.version ?? null, item: settings }, ...guards);
    return { saved: true };
  }

  async function submit(request, { city, pk, agenda, published, settings, clientIp }) {
    must(agenda.feedback, 409, 'Feedback is closed.');
    must(request.headers.get('origin') === new URL(request.url).origin, 403, 'Use the event app to rate a session.');
    must(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
      415, 'Use JSON to submit feedback.');
    must(Number(request.headers.get('content-length')) <= 1200, 413, 'Feedback is too large.');
    const raw = await request.text();
    must(Buffer.byteLength(raw) <= 1200, 413, 'Feedback is too large.');
    let body;
    try { body = JSON.parse(raw); } catch { throw new Problem(400, 'Invalid feedback.'); }
    must(body?.key === agenda.key, 409, 'Refresh the app to see the latest event.');
    const session = must(agenda.sessions.find(s => s.id === body.session), 404, 'This session is no longer on the schedule.');
    must(Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5 && reactions.has(body.reaction ?? ''),
      400, 'Choose a rating from one to five and an optional reaction.');
    must(typeof body.token === 'string' && /^[a-f0-9]{32}$/.test(body.token), 400, 'Open the app again to submit a rating.');
    const person = feedbackKey(pk, body.token);
    if (clientIp) await auth.takeLimit('feedback-network', pk + '/' + clientIp, 300, 60);
    await auth.takeLimit('feedback-browser', person, 30, 60);
    const item = { session: session.id, person, title: session.title, rating: body.rating,
      reaction: body.reaction || '', at: now().toISOString() };
    await store.write({ pk, sk: 'FEEDBACK#' + session.id + '#' + person, item },
      checkVersion(city), checkVersion(published), checkVersion(settings));
    return response(request, JSON.stringify({ saved: true }), 'application/json');
  }

  async function handle(request, { slug, clientIp }) {
    citySlug(slug);
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/city\/[^/]+/, '');
    const read = ['GET', 'HEAD'].includes(request.method);
    if (path === '/attend' && read) return response(request, '', 'text/plain', { status: 302, headers: { location: url.pathname + '/' + url.search } });
    must(path.startsWith('/attend/'), 404, 'Unknown path.');
    const file = path.slice('/attend/'.length);
    must(read || (request.method === 'POST' && file === 'feedback'), 405, 'Method not allowed.');
    if (assets.has(file)) {
      const [asset, type] = assets.get(file);
      return response(request, await readFile(new URL('../public/' + asset, import.meta.url)), type, { embed: file === 'embed' });
    }
    must(['agenda.json', 'agenda.xml', 'agenda.txt', 'agenda.ics', 'feedback', 'manifest.webmanifest', 'icon.png'].includes(file),
      404, 'Unknown path.');
    const city = await getCity(slug);
    const pk = eventKey(city);
    const [published, settings] = await Promise.all([store.get(cityKey(slug), 'PUBLIC_EVENT'), store.get(pk, SETTINGS)]);
    must(published?.event.published, 404, 'The event is unpublished.');
    const date = now();
    const event = publicEvent(published.event, date);
    const agenda = agendaFor(event, city, editionOf(city), settings || defaults, date, publicDomain);
    if (file === 'feedback') {
      must(request.method === 'POST', 405, 'Use POST for feedback.');
      return submit(request, { city, pk, agenda, published, settings, clientIp });
    }
    if (file === 'manifest.webmanifest') {
      return response(request, JSON.stringify({
        name: agenda.title, short_name: [...agenda.title].slice(0, 24).join(''), display: 'standalone',
        theme_color: agenda.color, background_color: '#fff9ef', start_url: './', scope: './', id: './',
        icons: [{ src: './icon.png', type: 'image/png', sizes: '512x512', purpose: 'any' }],
      }), 'application/manifest+json');
    }
    if (file === 'icon.png') return response(request, appIcon(settings || defaults), 'image/png');
    if (file === 'agenda.xml') return response(request, agendaXml(agenda), 'application/xml', { cors: true });
    if (file === 'agenda.txt') return response(request, agendaText(agenda), 'text/plain', { cors: true });
    if (file === 'agenda.ics') return response(request, agendaCalendar(agenda), 'text/calendar', { cors: true });
    return response(request, JSON.stringify(agenda), 'application/json', { cors: true });
  }

  async function route(request, context) {
    try { return await handle(request, context); }
    catch (error) {
      const status = error instanceof Problem ? error.status : error instanceof WriteConflict ? 409 : 503;
      const message = error instanceof Problem ? error.message : 'Refresh the schedule and try again.';
      return response(request, JSON.stringify({ error: message }), 'application/json', { status });
    }
  }
  return { route, update, workspace };
}
