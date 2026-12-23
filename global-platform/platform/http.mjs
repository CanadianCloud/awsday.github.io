import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { providerFor } from './event-links.mjs';
import { citySlug } from './event.mjs';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const alternateDomains = new Set(['awsday.ca', 'awsdays.com', 'awsday.net']);
const legacyCities = new Set(['toronto', 'victoria', 'vancouver']);
const cityArchives = new Set(['toronto', 'vancouver']);
const archiveRoutes = new Set(['/about', '/speakers', '/speakers-2026']);
const archivePath = /^\/past-events(?:\/|$)/;
const photoPath = /^\/photos\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.jpg$/;
const assetPath = /^\/assets(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;
const rootFiles = new Set([
  '/favicon.svg', '/favicon.ico', '/robots.txt', '/sitemap.xml',
  '/styles.css', '/site.css', '/app.js', '/site.js', '/city.css', '/carousel.js', '/homepage.css', '/homepage.js',
]);
const workspaceAsset = /^\/organize\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:css|js|mjs|svg|png)$/;
const mimeTypes = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  ico: 'image/x-icon',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  webp: 'image/webp',
  woff2: 'font/woff2',
  xml: 'application/xml; charset=utf-8',
};
const commonHeaders = {
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' https:; frame-src https://www.google.com https://openstreetmap.org https://www.openstreetmap.org; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => entities[character]);

function secureUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed : null;
  } catch {
    return null;
  }
}

function rsvpFor(value) {
  const parsed = secureUrl(value);
  if (!parsed) return null;
  const provider = providerFor(parsed.href);
  return provider ? { url: parsed.href, label: 'RSVP on ' + provider } : null;
}

function mapLinks(event, city) {
  const configured = secureUrl(event.mapUrl);
  const destination = [event.venue, event.address, city.name, city.country].filter(Boolean).join(', ');
  const fallback = new URL('https://www.google.com/maps/search/');
  fallback.search = new URLSearchParams({ api: '1', query: destination });

  const googleEmbed = configured?.hostname === 'www.google.com' && /^\/maps\/embed(?:\/|$)/.test(configured.pathname);
  const osmEmbed = ['openstreetmap.org', 'www.openstreetmap.org'].includes(configured?.hostname) &&
    configured.pathname === '/export/embed.html';
  return {
    link: googleEmbed || osmEmbed ? fallback.href : configured?.href ?? fallback.href,
    embed: googleEmbed || osmEmbed ? configured.href : null,
  };
}

function formatEventDate(value, timezone) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  try {
    return new Intl.DateTimeFormat('en', {
      dateStyle: 'long',
      timeZone: dateOnly ? 'UTC' : timezone || 'UTC',
    }).format(date);
  } catch {
    return value;
  }
}

function renderHtml(body, { status = 200, headOnly = false, cache = 'no-store' } = {}) {
  return new Response(headOnly ? null : body, {
    status,
    headers: { ...commonHeaders, 'content-type': mimeTypes.html, 'cache-control': cache },
  });
}

function redirect(target, status = 301) {
  return new Response(null, {
    status,
    headers: { ...commonHeaders, location: String(target), 'cache-control': 'no-store' },
  });
}

function changeHost(url, hostname) {
  return 'https://' + hostname + url.pathname + url.search;
}

function slugFromHost(name) {
  try {
    return citySlug(name);
  } catch {
    return '';
  }
}

function redirectLegacy(url, publicDomain) {
  const city = url.searchParams.get('city');
  const path = url.pathname.replace(/\/$/, '');
  if (!path && legacyCities.has(city)) {
    const target = new URL(changeHost(url, city + '.' + publicDomain));
    target.searchParams.delete('city');
    return redirect(target, 302);
  }
  if (archiveRoutes.has(path)) {
    let archive = path === '/speakers-2026' ? 'toronto' : 'vancouver';
    if (cityArchives.has(city)) archive = city;
    return redirect('https://' + archive + '.awsday.ca/past-events/2026' + path + '/' + url.search, 302);
  }
  if (archivePath.test(path)) {
    const oldYear = /^\/past-events\/(2024|2025)(?:\/|$)/.test(path);
    const modernYear = /^\/past-events\/2026(?:\/|$)/.test(path);
    let archive = modernYear ? 'toronto' : 'vancouver';
    if (!oldYear && cityArchives.has(city)) archive = city;
    return redirect(changeHost(url, archive + '.awsday.ca'), 302);
  }
  return null;
}

function page(title, description, canonical, body) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + escapeHtml(title) + '</title><meta name="description" content="' +
    escapeHtml(description) + '">' +
    (canonical ? '<link rel="canonical" href="' + escapeHtml(canonical) + '">' : '<meta name="robots" content="noindex">') +
    '<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/city.css"></head>' +
    '<body><a class="skip-link" href="#content">Skip to content</a>' + body + '</body></html>';
}

const cloud = '<svg class="brand-cloud" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round" aria-hidden="true"><path d="M14 36a9 9 0 0 1-1.3-17.9 12 12 0 0 1 23.6-3.2A10.6 10.6 0 0 1 35.5 36Z"/></svg>';

// A neutral city illustration until a local event has its own photos.
const skyline = `<svg class="skyline" viewBox="0 0 510 430" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="dawn" x2="0" y2="1">
      <stop stop-color="#ff8c33"/><stop offset=".7" stop-color="#ffdda0"/>
    </linearGradient>
    <clipPath id="arch"><path d="M54 377V208a200 200 0 0 1 400 0v169q0 26-26 26H80q-26 0-26-26Z"/></clipPath>
    <pattern id="windows" width="16" height="15" patternUnits="userSpaceOnUse">
      <rect width="8" height="6" rx="1" fill="#fff0b8"/>
    </pattern>
    <path id="cumulus" d="M0 0a24 24 0 0 1 26-24 34 34 0 0 1 67-4 25 25 0 0 1 36 14A15 15 0 0 1 149 0Z"/>
  </defs>
  <g clip-path="url(#arch)">
    <path fill="url(#dawn)" d="M54 7h400v396H54z"/>
    <circle cx="283" cy="182" r="97" fill="#ffe2a2"/>
    <circle cx="283" cy="182" r="84" fill="#fff6d2"/>
    <path fill="#f39b59" d="m54 212 81-50 51 25 82 57 100-80 86 24v135H54z"/>
    <path fill="#d67b4a" d="m54 192 87 59 66-26 83 18 70-46 94 28v102H54z"/>
    <path fill="#40795d" d="M54 270h24v-52h27v-28h22v81h41v-48h53v-26h10v-10h23v90h17v-45h43v-28h32v32h29v-64h52v43h27v100H54z"/>
    <path fill="#12543f" d="M54 258h36v-40h39v58h14V148l52-24v119h21v-24h25v73h32v-37h29v-92h14v-17h29v17h10v100h11v-42h38v31h13V111h37v215H54z"/>
    <path fill="url(#windows)" d="M154 154h32v105h-32zM313 174h32v47h-32zM425 129h24v84h-24zM101 230h16v42h-16z"/>
    <path fill="#092e23" d="M54 262h46v25h21v-44h51v54h37v-18h47v-13h32v27h43v-32h21v-13h30v49h72v43H54z"/>
    <path fill="#69af99" d="M54 328h400v78H54z"/>
    <path fill="#1c765f" d="M54 355q89-19 188 7t212-11v58H54z"/>
    <path fill="none" stroke="#ffdc87" stroke-width="4" stroke-linecap="round" d="M209 342h65m-33 11h76m-37 14h21m-53 14h33"/>
    <path fill="none" stroke="#bce0c5" stroke-width="3" stroke-linecap="round" d="M114 363h65m-30 17h55m119-29h48m-13 24h74"/>
    <g fill="none" stroke="#ffa568" stroke-linejoin="round">
      <path stroke-width="4" d="M40 289q41-3 79-67c53 97 207 97 280 0q24 48 74 59"/>
      <path stroke-width="2" d="M78 279v27m73-46v46m32-25v25m32-14v14m32-12v12m32-14v14m32-23v23m32-36v36m32-58v58m61-41v41"/>
      <path stroke-width="9" d="M119 209v139m280-139v139M42 306h427"/>
    </g>
  </g>
  <g fill="#fff9ef"><use href="#cumulus" x="8" y="127"/><use href="#cumulus" transform="translate(340 113) scale(1.08)"/></g>
  <path d="M228 107q10-2 14 5 5-9 13-10m14-29q9 1 13 8 7-8 15-7" fill="none" stroke="#073b29" stroke-linecap="round" stroke-width="4"/>
</svg>`;

function workspaceUrl(origin, slug, action) {
  const url = new URL('/organize/', origin);
  url.searchParams.set('city', slug);
  if (action) url.searchParams.set('role', action);
  return url.href;
}

function renderSchedule(entries, timezone) {
  if (entries.length === 0) return '';
  const rows = entries.map(session => {
    const date = formatEventDate(session.date, timezone);
    const time = [session.start, session.end].filter(Boolean).join(' – ');
    const details = [session.track, session.speaker].filter(Boolean).join(' · ');
    return '<li><p class="schedule-time">' + escapeHtml([date, time].filter(Boolean).join(' · ')) +
      '</p><div><h3>' + escapeHtml(session.title) + '</h3>' +
      (details ? '<p>' + escapeHtml(details) + '</p>' : '') +
      (session.fields || []).map(({ label, value }) => '<p><strong>' + escapeHtml(label) + '</strong> ' + escapeHtml(value) + '</p>').join('') +
      [[session.streamUrl, 'Watch live'], [session.recordingUrl, 'Watch recording']].filter(([url]) => secureUrl(url))
        .map(([url, label]) => '<a rel="noopener noreferrer" href="' + escapeHtml(url) + '">' + label + '</a>').join(' · ') + '</div></li>';
  }).join('');
  return '<section id="schedule" class="content section"><h2>Schedule</h2>' +
    (timezone ? '<p class="section-context">Times shown in ' + escapeHtml(timezone) + '.</p>' : '') +
    '<ol class="schedule">' + rows + '</ol></section>';
}

function renderPeople(kind, entries, srcFor) {
  if (entries.length === 0) return '';
  const speaker = kind === 'Speakers';
  const cards = entries.map(person => {
    const media = secureUrl(speaker ? person.photoUrl : person.logoUrl);
    const subtitle = speaker ? person.title : person.tier;
    const link = speaker ? null : secureUrl(person.url);
    const name = escapeHtml(person.name);
    return '<li>' +
      (media ? '<img alt="" src="' + escapeHtml(srcFor(media)) + '" loading="lazy" referrerpolicy="no-referrer">' : '') +
      '<h3>' + (link ? '<a href="' + escapeHtml(link.href) + '" rel="noopener noreferrer">' + name + '</a>' : name) + '</h3>' +
      (subtitle ? '<p class="person-subtitle">' + escapeHtml(subtitle) + '</p>' : '') +
      (speaker && person.bio ? '<p class="person-bio">' + escapeHtml(person.bio) + '</p>' : '') + '</li>';
  }).join('');
  return '<section id="' + kind.toLowerCase() + '" class="content section"><h2>' + kind +
    '</h2><ul class="people ' + (speaker ? 'speakers' : 'sponsors') + '">' + cards + '</ul></section>';
}

function renderVenue(event, city) {
  if (!event.venue && !event.address && !event.mapUrl) return '';
  const maps = mapLinks(event, city);
  return '<section id="venue" class="content section"><h2>Venue</h2><div class="venue-card"><div>' +
    (event.venue ? '<h3>' + escapeHtml(event.venue) + '</h3>' : '') +
    (event.address ? '<p class="venue-address">' + escapeHtml(event.address) + '</p>' : '') +
    '<a class="button button-light" href="' + escapeHtml(maps.link) + '" rel="noopener noreferrer">Open venue map <span aria-hidden="true">↗</span></a>' +
    '</div>' + (maps.embed ? '<iframe title="Venue map" src="' + escapeHtml(maps.embed) +
      '" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>' : '') + '</div></section>';
}

function renderPhotos(photos, srcFor) {
  const slides = photos.map(({ url, alt, caption }) => ({ media: secureUrl(url), alt, caption }))
    .filter(slide => slide.media);
  const count = slides.length;
  if (!count) return '';
  const controls = count > 1
    ? '<div class="photo-controls" hidden>' +
      '<button type="button" aria-controls="photo-strip" aria-label="Previous photo">←</button>' +
      '<span role="status" aria-atomic="true">1 of ' + count + '</span>' +
      '<button type="button" aria-controls="photo-strip" aria-label="Next photo">→</button></div>'
    : '';
  const strip = slides.map(({ media, alt, caption }, index) => {
    return '<figure role="group" aria-label="Photo ' + (index + 1) + ' of ' + count + '">' +
      '<img src="' + escapeHtml(srcFor(media)) + '" alt="' + escapeHtml(alt) + '" loading="lazy" referrerpolicy="no-referrer">' +
      (caption ? '<figcaption>' + escapeHtml(caption) + '</figcaption>' : '') + '</figure>';
  }).join('');
  return '<section class="content section" id="photos" aria-labelledby="photo-title">' +
    '<div class="photo-heading"><h2 id="photo-title">Event photos</h2>' + controls + '</div>' +
    '<div id="photo-strip"' + (count > 1 ? ' tabindex="0" role="group" aria-label="Photo carousel"' : '') +
    '>' + strip + '</div>' + (count > 1 ? '<script type="module" src="/carousel.js"></script>' : '') + '</section>';
}

function archiveLinks(city, archives, base, year) {
  const links = archives.filter(archive => /^[1-9]\d{3}$/.test(archive.year))
    .sort((a, b) => b.year - a.year)
    .map(archive => '<a href="' + base + 'past-events/' + archive.year + '/"' +
      (String(archive.year) === year ? ' aria-current="page"' : '') +
      ' title="' + escapeHtml(archive.title) + '">' + archive.year + '</a>');
  if (cityArchives.has(city.slug)) {
    links.push('<a href="https://' + city.slug + '.awsday.ca/past-events/">' +
      (links.length ? 'Earlier events' : 'Past events') + '</a>');
  }
  return links.length ? '<div class="archive-links" id="past-events">' +
    (archives.length ? '<strong>Past events</strong>' : '') + links.join('') + '</div>' : '';
}

const applications = [
  ['volunteer', 'Volunteer', 'Help bring the day to life with the local organizing team.', 'Sign up to volunteer'],
  ['sponsor', 'Sponsor', 'Support the event and meet the people building in the cloud.', 'Express sponsor interest'],
  ['speaker', 'Speak', 'Share a practical talk, workshop, or story with the community.', 'Submit a session'],
];

function renderApplications(open, origin, slug) {
  const cards = applications.filter(([type]) => open[type]).map(([type, title, description, label]) =>
    '<li><h3>' + title + '</h3><p>' + description + '</p><a href="' +
    escapeHtml(workspaceUrl(origin, slug, type)) + '">' + label + ' <span aria-hidden="true">→</span></a></li>'
  ).join('');
  return cards ? '<section id="get-involved" class="content section"><h2>Get involved</h2><ul class="applications">' +
    cards + '</ul></section>' : '';
}

function renderMeetups(plan) {
  if (!plan?.links?.length && !plan?.items?.length) return '';
  const zone = plan.timezone || 'UTC';
  const dates = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: zone });
  const days = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const times = new Intl.DateTimeFormat('en', { weekday: 'short', hour: 'numeric', minute: '2-digit',
    timeZone: zone, timeZoneName: 'short' });
  const years = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: zone });
  const cards = plan.items.map(item => {
    const button = rsvpFor(item.url);
    if (!button) return '';
    const date = item.allDay ? days.format(Date.parse(item.allDay)) : dates.format(item.startAt);
    const time = item.allDay ? 'All day · ' + item.allDay.slice(0, 4) : times.format(item.startAt) + ' · ' + years.format(item.startAt);
    return '<li><time datetime="' + (item.allDay || new Date(item.startAt).toISOString()) + '">' + escapeHtml(date) +
      '</time><div><h3>' + escapeHtml(item.title) + '</h3><p>' + escapeHtml(time) + '</p></div>' +
      '<a href="' + escapeHtml(button.url) + '" rel="noopener noreferrer" aria-label="' +
      escapeHtml(button.label + ' for ' + item.title) + '">' + escapeHtml(button.label) + ' ↗</a></li>';
  }).filter(Boolean);
  const list = rows => '<ol class="community-list">' + rows.join('') + '</ol>';
  const links = plan.links.filter(link => providerFor(link.url)).map(link =>
    '<a rel="noopener noreferrer" href="' + escapeHtml(link.url) + '">' +
      escapeHtml(link.label || 'View events on ' + link.provider) + ' ↗</a>').join('');
  return '<section class="section content community" id="meetups"><h2>Community events</h2>' +
    (cards.length ? list(cards.slice(0, 5)) : '<p>Find the next user group event on the organizer’s page.</p>') +
    (cards.length > 5 ? '<details><summary>Show ' + (cards.length - 5) + ' more</summary>' + list(cards.slice(5)) + '</details>' : '') +
    '<div class="community-links">' + links + '</div></section>';
}

function renderCity({ city, event, archives = [], meetups = null }, { publicDomain, origin, canonical, base, year }) {
  const srcFor = media => media.host === city.slug + '.' + publicDomain && photoPath.test(media.pathname)
    ? base + media.pathname.slice(1) : media.href;
  const title = event.title || 'AWS Community Day ' + city.name;
  const tagline = event.comingSoon
    ? 'Our local organizers are planning the next Community Day. Check back here for dates, tickets and ways to get involved.'
    : event.summary;
  const rsvp = !year && rsvpFor(event.rsvpUrl);
  const date = [event.startDate, event.endDate === event.startDate ? '' : event.endDate].filter(Boolean)
    .map(value => formatEventDate(value, event.timezone)).join(' – ');
  const schedule = renderSchedule(event.schedule ?? [], event.timezone);
  const speakers = renderPeople('Speakers', event.speakers ?? [], srcFor);
  const venue = renderVenue(event, city);
  const sponsors = renderPeople('Sponsors', event.sponsors ?? [], srcFor);
  const photos = renderPhotos(event.photos ?? [], srcFor);
  const participation = year ? '' : renderApplications(event.applicationOpen ?? {}, origin, city.slug);
  const portal = escapeHtml(workspaceUrl(origin, city.slug));
  const rsvpButton = rsvp ? '<a class="button" rel="noopener noreferrer" href="' + escapeHtml(rsvp.url) + '">' +
    rsvp.label + ' <span aria-hidden="true">→</span></a>' : '';
  const community = renderMeetups(meetups);
  const nav = [[community, 'meetups', 'Community events'], [schedule, 'schedule', 'Schedule'], [speakers, 'speakers', 'Speakers'], [venue, 'venue', 'Venue'],
    [sponsors, 'sponsors', 'Sponsors'], [photos, 'photos', 'Photos'], [participation, 'get-involved', 'Get involved']]
    .filter(([content]) => Boolean(content))
    .map(([, target, text]) => '<a href="#' + target + '">' + text + '</a>').join('');
  const cityArt = legacyCities.has(city.slug)
    ? '<img class="hero-art" src="/assets/city-' + city.slug + '.jpg" alt="" fetchpriority="high">'
    : skyline;
  const location = event.venue || event.address;
  const facts = [date, location].filter(Boolean).map(value => '<li>' + escapeHtml(value) + '</li>').join('');
  const portalLink = year
    ? '<a class="portal-link" href="' + base + '">Current event</a>'
    : '<a class="portal-link" href="' + portal + '">Event portal</a>';
  const status = year ? year + ' archive' : event.comingSoon ? 'Coming soon' : '';
  const pageTitle = title + (status ? ' · ' + status : '');
  const body = '<header class="header"><div class="content nav-wrap"><a class="brand" href="' + escapeHtml(origin) + '/">' +
    cloud + '<span>AWS Community Day<strong>' + escapeHtml(city.name) + '</strong></span></a>' +
    (nav ? '<nav aria-label="Event navigation">' + nav + '</nav>' : '') +
    portalLink + '</div></header>' +
    '<main id="content"><section class="hero">' + cityArt + '<div class="content hero-copy">' +
    '<p class="hero-city">' + (status ? '<span class="event-status">' + status + '</span>' : '') +
    escapeHtml([city.name, city.country].filter(Boolean).join(' · ')) + '</p>' +
    '<h1>' + escapeHtml(title) + '</h1>' +
    (tagline ? '<p class="hero-summary">' + escapeHtml(tagline) + '</p>' : '') +
    (facts ? '<ul class="event-facts">' + facts + '</ul>' : '') + rsvpButton + '</div></section>' +
    (schedule && !year ? '<div class="content"><a class="button" href="' + base + 'attend/">Open attendee schedule</a></div>' : '') +
    schedule + speakers + venue + sponsors + photos + participation + community + '</main>' +
    '<footer class="footer content">' + archiveLinks(city, archives, base, year) +
    '<p>Built by the community, for the community.</p><div>' +
    '<a href="' + escapeHtml(origin) + '/">' + escapeHtml(publicDomain) +
    '</a>' + (year ? '<a href="' + base + '">Current event</a>' : '<a href="' + portal + '">Event portal</a>') +
    '</div></footer>';
  return page(pageTitle, tagline || pageTitle, canonical, body);
}

function notFound(origin, headOnly, city = false) {
  const title = city ? 'City site unavailable' : 'Page unavailable';
  const body = '<main id="content" class="content missing"><h1>' + title + '</h1><p>' +
    (city ? 'No event is published here yet.' : 'Check the address or return to the AWS Community Day homepage.') +
    '</p><a class="button" href="' + escapeHtml(origin) + '/">Visit AWS Day</a></main>';
  return renderHtml(page(title, title, '', body), { status: 404, headOnly });
}

async function staticFile(path, headOnly, directory) {
  const contentType = mimeTypes[path.split('.').at(-1)];
  if (!contentType) return null;
  try {
    const data = await readFile(join(directory, path));
    return new Response(headOnly ? null : data, {
      headers: {
        ...commonHeaders, 'content-type': contentType, 'content-length': String(data.length),
        'cache-control': path.startsWith('/assets/') ? 'public, max-age=3600' : 'no-cache',
      },
    });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function createHttpHandler({
  service, publicDomain = 'awsday.org', directory = publicDirectory, preview = false, stageHost,
}) {
  const canonicalOrigin = 'https://' + publicDomain;
  return async function handle(request, context = {}) {
    const url = new URL(request.url);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const headOnly = request.method === 'HEAD';
    const bareHost = hostname.replace(/^www\./, '');
    if (alternateDomains.has(bareHost) || hostname === 'www.' + publicDomain) {
      return redirect(changeHost(url, publicDomain));
    }

    const isLocal = (preview && localHosts.has(hostname)) || hostname === stageHost;
    const origin = isLocal ? url.origin : canonicalOrigin;
    const match = isLocal ? /^\/city\/([^/]+)(\/.*)?$/.exec(url.pathname) : null;
    const slugCandidate = match?.[1] ??
      (hostname.endsWith('.' + publicDomain) ? hostname.slice(0, -publicDomain.length - 1) : '');
    const slug = slugFromHost(slugCandidate);
    const isApex = hostname === publicDomain || (isLocal && !match);
    if (!isApex && !slug) return notFound(origin, headOnly);

    if (isApex && url.pathname.startsWith('/api/')) return service.handle(request, context);
    if (slug && /^\/attend(?:\/|$)/.test(match ? match[2] || '/' : url.pathname)) {
      return service.attendeeRoute(request, { slug, clientIp: context.clientIp });
    }
    if (request.method !== 'GET' && !headOnly) {
      return new Response('Method not allowed', {
        status: 405,
        headers: { ...commonHeaders, allow: 'GET, HEAD', 'content-type': mimeTypes.txt },
      });
    }

    if (isApex && (url.pathname === '/privacy/' || url.pathname === '/privacy')) {
      return (await staticFile('/privacy/index.html', headOnly, directory)) ?? notFound(origin, headOnly);
    }
    const isWorkspace = url.pathname === '/organize/' || url.pathname === '/organize';
    if (slug && isWorkspace) {
      const target = new URL('/organize/' + url.search, origin);
      target.searchParams.set('city', slug);
      return redirect(target, 302);
    }
    if (isApex && isWorkspace) {
      return (await staticFile('/organize/index.html', headOnly, directory)) ?? notFound(origin, headOnly);
    }
    if (assetPath.test(url.pathname) || rootFiles.has(url.pathname) || (isApex && workspaceAsset.test(url.pathname))) {
      return (await staticFile(url.pathname, headOnly, directory)) ?? notFound(origin, headOnly);
    }
    if (isApex) {
      const legacy = redirectLegacy(url, publicDomain);
      if (legacy) return legacy;
    }
    if (isApex && url.pathname === '/') {
      return (await staticFile('/index.html', headOnly, directory)) ?? notFound(origin, headOnly);
    }
    if (!slug) return notFound(origin, headOnly);
    const path = match ? match[2] || '/' : url.pathname;
    const base = match ? '/city/' + slug + '/' : '/';
    const photoId = photoPath.exec(path)?.[1];
    if (photoId) {
      const bytes = await service.getPhoto(slug, photoId);
      if (!bytes) return notFound(origin, headOnly);
      return new Response(headOnly ? null : bytes, {
        headers: {
          ...commonHeaders, 'content-type': mimeTypes.jpg, 'content-length': String(bytes.byteLength),
          'cache-control': 'no-store',
        },
      });
    }
    const year = /^\/past-events\/([1-9]\d{3})\/?$/.exec(path)?.[1];
    const published = await service.getPublicEvent(slug, year);
    if (legacyCities.has(slug) && (!published || (!year && cityArchives.has(slug) && archivePath.test(path)))) {
      return redirect('https://' + slug + '.awsday.ca' + path + url.search, 302);
    }
    if (published?.archives?.length && /^\/past-events\/?$/.test(path)) {
      return redirect(base + '#past-events', 302);
    }
    if (!published || (!year && path !== '/')) return notFound(origin, headOnly, !year && !published);
    const canonical = 'https://' + slug + '.' + publicDomain + '/' + (year ? 'past-events/' + year + '/' : '');
    const meetups = !year && service.meetups ? await service.meetups(slug) : null;
    return renderHtml(renderCity({ ...published, meetups }, { publicDomain, origin, canonical, base, year }), { headOnly });
  };
}
