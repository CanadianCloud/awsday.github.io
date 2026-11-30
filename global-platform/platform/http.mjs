import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { citySlug } from './event.mjs';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const alternateDomains = new Set(['awsday.ca', 'awsdays.com', 'awsday.net']);
const legacyCities = new Set(['toronto', 'victoria', 'vancouver']);
const cityArchives = new Set(['toronto', 'vancouver']);
const archiveRoutes = new Set(['/about', '/speakers', '/speakers-2026']);
const archivePath = /^\/past-events(?:\/|$)/;
const assetPath = /^\/assets(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;
const rootFiles = new Set([
  '/favicon.svg', '/favicon.ico', '/robots.txt', '/sitemap.xml',
  '/styles.css', '/site.css', '/app.js', '/site.js', '/city.css', '/homepage.css', '/homepage.js',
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
  const hostMatches = host => parsed.hostname === host || parsed.hostname.endsWith('.' + host);
  if (hostMatches('luma.com') || hostMatches('lu.ma')) return { url: parsed.href, label: 'RSVP on Luma' };
  if (hostMatches('meetup.com')) return { url: parsed.href, label: 'RSVP on Meetup' };
  return null;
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

const cloud = '<svg class="brand-cloud" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 19a5 5 0 0 1-.8-9.9A7 7 0 0 1 20 8a5.5 5.5 0 0 1-1.5 11Z"/></svg>';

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
      (details ? '<p>' + escapeHtml(details) + '</p>' : '') + '</div></li>';
  }).join('');
  return '<section id="schedule" class="content section"><h2>Schedule</h2>' +
    (timezone ? '<p class="section-context">Times shown in ' + escapeHtml(timezone) + '.</p>' : '') +
    '<ol class="schedule">' + rows + '</ol></section>';
}

function renderPeople(kind, entries) {
  if (entries.length === 0) return '';
  const speaker = kind === 'Speakers';
  const cards = entries.map(person => {
    const media = secureUrl(speaker ? person.photoUrl : person.logoUrl);
    const subtitle = speaker ? person.title : person.tier;
    const link = speaker ? null : secureUrl(person.url);
    const name = escapeHtml(person.name);
    return '<li>' +
      (media ? '<img alt="" src="' + escapeHtml(media.href) + '" loading="lazy" referrerpolicy="no-referrer">' : '') +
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

function renderCity({ city, event }, { publicDomain, origin, canonical }) {
  const title = event.title || 'AWS Community Day ' + city.name;
  const tagline = event.summary || 'A day to learn, build, and connect with the local AWS community.';
  const rsvp = rsvpFor(event.rsvpUrl);
  const date = [event.startDate, event.endDate === event.startDate ? '' : event.endDate].filter(Boolean)
    .map(value => formatEventDate(value, event.timezone)).join(' – ');
  const schedule = renderSchedule(event.schedule ?? [], event.timezone);
  const speakers = renderPeople('Speakers', event.speakers ?? []);
  const venue = renderVenue(event, city);
  const sponsors = renderPeople('Sponsors', event.sponsors ?? []);
  const participation = renderApplications(event.applicationOpen ?? {}, origin, city.slug);
  const portal = escapeHtml(workspaceUrl(origin, city.slug));
  const rsvpButton = rsvp ? '<a class="button" rel="noopener noreferrer" href="' + escapeHtml(rsvp.url) + '">' +
    rsvp.label + ' <span aria-hidden="true">→</span></a>' : '';
  const nav = [[schedule, 'schedule', 'Schedule'], [speakers, 'speakers', 'Speakers'], [venue, 'venue', 'Venue'],
    [sponsors, 'sponsors', 'Sponsors'], [participation, 'get-involved', 'Get involved']]
    .filter(([content]) => Boolean(content))
    .map(([, target, text]) => '<a href="#' + target + '">' + text + '</a>').join('');
  const cityArt = legacyCities.has(city.slug)
    ? '<img class="hero-art" src="/assets/city-' + city.slug + '.jpg" alt="" fetchpriority="high">'
    : '<div class="hero-pattern" aria-hidden="true">' + cloud + '</div>';
  const location = [event.venue || event.address, city.name].filter(Boolean).join(' · ');
  const facts = [date, location].filter(Boolean).map(value => '<li>' + escapeHtml(value) + '</li>').join('');
  const body = '<header class="header"><div class="content nav-wrap"><a class="brand" href="' + escapeHtml(origin) + '/">' +
    cloud + '<span>AWS Community Day<strong>' + escapeHtml(city.name) + '</strong></span></a>' +
    (nav ? '<nav aria-label="Event navigation">' + nav + '</nav>' : '') +
    '<a class="portal-link" href="' + portal + '">Event portal</a></div></header>' +
    '<main id="content"><section class="hero">' + cityArt + '<div class="content hero-copy">' +
    '<p class="hero-city">' + escapeHtml([city.name, city.country].filter(Boolean).join(' · ')) + '</p>' +
    '<h1>' + escapeHtml(title) + '</h1><p class="hero-summary">' + escapeHtml(tagline) + '</p>' +
    (facts ? '<ul class="event-facts">' + facts + '</ul>' : '') + rsvpButton + '</div></section>' +
    schedule + speakers + venue + sponsors + participation + '</main>' +
    '<footer class="footer content"><p>Built by the community, for the community.</p><div>' +
    (cityArchives.has(city.slug) ? '<a href="https://' + city.slug + '.awsday.ca/past-events/">Past events</a>' : '') +
    '<a href="' + escapeHtml(origin) + '/">' + escapeHtml(publicDomain) +
    '</a><a href="' + portal + '">Event portal</a></div></footer>';
  return page(title, tagline, canonical, body);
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
    const match = isLocal ? /^\/city\/([^/]+)\/?$/.exec(url.pathname) : null;
    const slugCandidate = match?.[1] ??
      (hostname.endsWith('.' + publicDomain) ? hostname.slice(0, -publicDomain.length - 1) : '');
    const slug = slugFromHost(slugCandidate);
    const isApex = hostname === publicDomain || (isLocal && !match);
    if (!isApex && !slug) return notFound(origin, headOnly);

    if (isApex && url.pathname.startsWith('/api/')) return service.handle(request, context);
    if (request.method !== 'GET' && !headOnly) {
      return new Response('Method not allowed', {
        status: 405,
        headers: { ...commonHeaders, allow: 'GET, HEAD', 'content-type': mimeTypes.txt },
      });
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
    if (cityArchives.has(slug) && archivePath.test(url.pathname)) {
      return redirect(changeHost(url, slug + '.awsday.ca'), 302);
    }

    const published = await service.getPublicEvent(slug);
    if (!published && legacyCities.has(slug)) {
      const legacyPath = match ? new URL('/' + url.search, origin) : url;
      return redirect(changeHost(legacyPath, slug + '.awsday.ca'), 302);
    }
    if (!published || (url.pathname !== '/' && !match)) return notFound(origin, headOnly, !published);
    const canonical = 'https://' + slug + '.' + publicDomain + '/';
    return renderHtml(renderCity(published, { publicDomain, origin, canonical }), { headOnly });
  };
}
