import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { publicEvent, validateEvent } from '../platform/event.mjs';
import { createHttpHandler } from '../platform/http.mjs';

const city = { name: 'Halifax', slug: 'halifax', country: 'Canada' };
const site = 'https://halifax.awsday.org/';
const preview = 'http://localhost:3000/city/halifax/';
const photoId = 'c36b9f92-b850-4005-8e3b-f11aa7358462';
const photoPath = 'photos/' + photoId + '.jpg';
const photo = { url: site + photoPath, alt: 'Members at the kickoff', caption: 'Hello, Halifax!' };
const details = {
  title: 'AWS Community Day Halifax', published: true,
  startDate: '2027-08-20', endDate: '2027-08-21', timezone: 'America/Halifax',
  summary: 'Hands-on labs', rsvpUrl: 'https://luma.com/kickoff', venue: 'Harbour Centre',
  address: '100 Main Street', mapUrl: 'https://example.org/map',
  schedule: [{ title: 'Cloud basics', start: '10:00' }], speakers: [{ name: 'Speaker One' }],
  sponsors: [{ name: 'Sponsor One' }], photos: [photo],
  applicationOpen: { speaker: true, sponsor: true, volunteer: true },
  roleInfo: { speaker: { instructions: 'Private details' } },
};

test('earlier events keep their visibility while members-only details and publishing rules stay private', () => {
  const legacy = publicEvent(details);
  assert.equal(legacy.venue, details.venue);
  assert.deepEqual(legacy.applicationOpen, details.applicationOpen);
  assert.deepEqual(legacy.schedule, details.schedule);
  const event = validateEvent(details);
  for (const section of Object.values(event.sections)) section.enabled = false;
  const view = publicEvent(event);
  for (const key of ['summary', 'venue', 'address', 'mapUrl', 'startDate', 'endDate', 'rsvpUrl']) {
    assert.equal(view[key], '', key);
  }
  for (const key of ['photos', 'schedule', 'speakers', 'sponsors']) assert.deepEqual(view[key], [], key);
  assert.deepEqual(view.applicationOpen, { speaker: false, sponsor: false, volunteer: false });
  for (const key of ['roleInfo', 'sections']) assert.equal(Object.hasOwn(view, key), false);
  assert.equal(event.photos[0].alt, photo.alt);
});

test('independent windows open inclusively and close exclusively in the event time zone', () => {
  const event = validateEvent({
    ...details,
    sections: {
      speaker: { from: '2027-07-01T00:00', until: '2027-07-01T16:00' },
      schedule: { from: '2027-07-01T16:00' },
      photos: { enabled: false, from: '2027-07-01T16:00' },
    },
  });
  const at = time => publicEvent(event, new Date('2027-07-01T' + time + 'Z'));
  assert.equal(at('02:59:59').applicationOpen.speaker, false);
  assert.equal(at('03:00:00').applicationOpen.speaker, true);
  assert.equal(at('18:59:59').applicationOpen.speaker, true);
  assert.deepEqual(at('18:59:59').schedule, []);
  const closed = at('19:00:00');
  assert.deepEqual(closed.applicationOpen, { speaker: false, sponsor: true, volunteer: true });
  assert.equal(closed.schedule.length, 1);
  assert.equal(closed.photos.length, 0);
  event.applicationOpen.speaker = false;
  assert.equal(at('18:59:59').applicationOpen.speaker, false);
});

test('rejects missing time zones, inverted windows and nonexistent local minutes', () => {
  const invalid = [
    { from: '2027-01-01T01:00', until: '2027-01-01T01:00' },
    { from: '2027-01-01T01:00', until: '2026-12-31T23:00' },
    { from: '2027-02-29T12:00' }, { from: '2027-03-14T02:15' },
    { until: '2027-01-10T24:00' }, { until: '2027-01-10' }, { enabled: 'false' },
  ];
  for (const rule of invalid) {
    assert.throws(() => validateEvent({ ...details, sections: { photos: rule } }), { status: 400 });
  }
  assert.throws(() => validateEvent({
    ...details, timezone: '', sections: { sponsor: { until: '2027-07-01T16:00' } },
  }), /time zone/);
});

test('the first repeated local deadline closes once without reopening after the clock change', () => {
  const event = validateEvent({ ...details, sections: { speaker: { until: '2027-11-07T01:30' } } });
  const open = time => publicEvent(event, new Date('2027-11-07T' + time + 'Z')).applicationOpen.speaker;
  assert.equal(open('04:29:59'), true);
  assert.equal(open('04:30:00'), false);
  assert.equal(open('05:00:00'), false);
  assert.equal(open('05:30:00'), false);
});

test('photos require descriptive text and safe HTTPS URLs, with up to forty entries', () => {
  for (const photos of [
    [{ ...photo, alt: '' }], [{ ...photo, url: '' }], [{ ...photo, url: 'javascript:alert(1)' }],
    [{ ...photo, url: 'https://user:pass@example.org/event.jpg' }], Array(41).fill(photo),
  ]) assert.throws(() => validateEvent({ ...details, photos }), { status: 400 });
  assert.equal(validateEvent({ ...details, photos: Array(40).fill(photo) }).photos.length, 40);
});

function handler(event, jpeg) {
  return createHttpHandler({
    preview: true,
    service: {
      async getPublicEvent(slug, year) {
        if (!['halifax', 'toronto'].includes(slug) || (year && year !== '2027')) return null;
        return {
          city: { ...city, slug },
          event: year ? { ...details, title: 'Remember 2027' } : event,
          archives: [{ year: '2027', title: 'Remember 2027' }],
        };
      },
      async getPhoto(slug, id) { return slug === city.slug && id === photoId ? jpeg : null; },
    },
  });
}

test('coming-soon pages have a portal and footer links to inactive, canonical past editions', async () => {
  const route = handler({ title: details.title, comingSoon: true });
  for (const origin of [site, preview]) {
    const current = await (await route(new Request(origin))).text();
    assert.match(current, /Coming soon/);
    assert.match(current, /organize\/\?city=halifax/);
    const path = new URL(origin).pathname;
    assert.ok(current.includes('href="' + path + 'past-events/2027/"'));
    const archived = await (await route(new Request(origin + 'past-events/2027/'))).text();
    assert.ok(archived.includes('rel="canonical" href="' + site + 'past-events/2027/"'));
    assert.ok(archived.includes('href="' + path + '">Current event'));
    assert.match(archived, /Remember 2027/);
    assert.doesNotMatch(archived, /RSVP|luma.com|role=speaker|Submit a session|Sign up to volunteer|Express sponsor interest/);
    assert.equal((await route(new Request(origin + 'past-events/2026/'))).status, 404);
  }
  const migrated = await route(new Request('https://toronto.awsday.org/past-events/2027/'));
  assert.equal(migrated.status, 200);
  assert.match(await migrated.text(), /https:\/\/toronto.awsday.ca\/past-events\//);
  const legacy = await route(new Request('https://toronto.awsday.org/past-events/2026/'));
  assert.equal(legacy.headers.get('location'), 'https://toronto.awsday.ca/past-events/2026/');
});

test('gallery images stay city-scoped with local previews, no caching, and no markup in captions', async () => {
  const jpeg = new Uint8Array([255, 216, 255, 217]);
  const route = handler({
    ...details, photos: [photo, { ...photo, caption: '<script>oops</script>' }],
    speakers: [{ name: 'Rae', photoUrl: photo.url }],
    sponsors: [{ name: 'Local', logoUrl: photo.url }, { name: 'Partner', logoUrl: 'https://example.org/logo.jpg' }],
  }, jpeg);
  for (const origin of [site, preview]) {
    const page = await (await route(new Request(origin))).text();
    assert.equal(page.split('src="' + new URL(origin).pathname + photoPath + '"').length - 1, 4);
    assert.ok(page.includes('src="https://example.org/logo.jpg"'));
    assert.match(page, /&lt;script&gt;oops&lt;\/script&gt;/);
    assert.match(page, /aria-label="Next photo"/);
    const src = new URL(photoPath, origin);
    const image = await route(new Request(src));
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.equal(image.headers.get('cache-control'), 'no-store');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), jpeg);
    const head = await route(new Request(src, { method: 'HEAD' }));
    assert.equal(head.headers.get('content-length'), String(jpeg.length));
    assert.equal(head.body, null);
    assert.equal((await route(new Request(src, { method: 'POST' }))).status, 405);
  }
  assert.equal((await route(new Request(site + 'photos/invalid.jpg'))).status, 404);
  assert.equal((await route(new Request('https://other.awsday.org/' + photoPath))).status, 404);
  const script = await route(new Request(site + 'carousel.js'));
  assert.match(script.headers.get('content-type'), /javascript/);
});

const playwrightPath = process.env.AWS_DAY_PLAYWRIGHT_MODULE;
test('carousel responds to buttons and keyboard, with no horizontal page overflow on mobile', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 30_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 360, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const route = handler({ ...details, mapUrl: '', photos: [photo, photo, photo] },
    await readFile(new URL('../public/assets/city-toronto.jpg', import.meta.url)));
  await page.route('**/*', async intercepted => {
    const url = intercepted.request().url();
    if (!url.startsWith(site)) return intercepted.abort();
    const response = await route(new Request(url));
    await intercepted.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  page.setDefaultTimeout(4_000);
  await page.goto(site);
  const strip = page.locator('#photo-strip');
  const counter = page.getByRole('status');
  const next = page.getByRole('button', { name: 'Next photo' });
  await next.click();
  await counter.getByText('2 of 3').waitFor();
  await strip.press('End');
  await counter.getByText('3 of 3').waitFor();
  await next.click();
  await counter.getByText('1 of 3').waitFor();
  await page.getByRole('button', { name: 'Previous photo' }).click();
  await counter.getByText('3 of 3').waitFor();
  await strip.press('ArrowLeft');
  await counter.getByText('2 of 3').waitFor();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  assert.deepEqual(errors, []);
});
