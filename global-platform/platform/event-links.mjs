// Only the adapters in calendar-sources can make network requests. Registration
// buttons and organizer links use this same list of recognizable destinations.
const providers = new Map([
  ['Luma', ['luma.com', 'lu.ma']],
  ['Meetup', ['meetup.com']],
  ['Eventbrite', ['com', 'ca', 'com.au', 'co.uk', 'co.nz', 'ie', 'de', 'fr', 'it', 'nl', 'es', 'pt', 'be', 'at',
    'ch', 'se', 'dk', 'fi', 'com.br', 'com.mx', 'com.ar', 'cl', 'com.sg', 'hk', 'in'].map(suffix => 'eventbrite.' + suffix)],
  ['Humanitix', ['humanitix.com']],
  ['Ticket Tailor', ['tickettailor.com']],
  ['Partiful', ['partiful.com']],
  ['AWS User Groups', ['awsusergroups.community']],
  ['Bevy', ['bevy.com']],
  ['pretix', ['pretix.eu']],
  ['Zeffy', ['zeffy.com']],
  ['Peatix', ['peatix.com']],
  ['connpass', ['connpass.com']],
  ['Doorkeeper', ['doorkeeper.jp']],
]);

export function providerFor(value) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  for (const [provider, domains] of providers) {
    if (domains.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return provider;
  }
  return null;
}

// Variants of the same ticket URL must not bypass the Community Day RSVP
// visibility window. Keep the original event URL, including tracking, on the CTA.
export function eventKeyFor(value) {
  const url = URL.parse(value);
  if (!url) return '';
  const provider = providerFor(value);
  const path = url.pathname.replace(/\/+$/, '');
  if (provider === 'Meetup') return 'meetup:' + (path.match(/\/events\/([\w-]+)$/i)?.[1] || path).toLowerCase();
  if (provider === 'Luma') return 'luma:' + path.toLowerCase();
  if (provider === 'Eventbrite' && /\d+$/.test(path)) return 'eventbrite:' + path.match(/\d+$/)[0];
  return url.hostname.replace(/^www\./, '') + path;
}
