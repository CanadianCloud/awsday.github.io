import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpHandler } from '../platform/http.mjs';

const halifax = {
  city: { slug: 'halifax', name: 'Halifax', country: 'Canada' },
  event: {
    title: 'AWS Community Day Halifax',
    summary: 'Learn together and meet other people building on AWS.',
    startDate: '2027-06-12',
    endDate: '2027-06-12',
    timezone: 'America/Halifax',
    venue: 'Harbour Conference Centre',
    address: '1 Harbour Road, Halifax',
    mapUrl: 'https://maps.google.com/?q=Halifax',
    rsvpUrl: 'https://luma.com/halifax-community-day',
    schedule: [{ date: '2027-06-12', start: '09:30', end: '10:00', title: 'Cloud engineering keynote', track: 'Main', speaker: 'Avery Organizer' }],
    speakers: [{ name: 'Avery Organizer', title: 'Cloud Architect', bio: 'Local organizer and builder.' }],
    sponsors: [{ name: 'Harbour Computing', tier: 'Gold', url: 'https://example.com/' }],
    applicationOpen: { volunteer: true, sponsor: true, speaker: true },
  },
};

function handler(publishedEvent = halifax) {
  return createHttpHandler({ service: {
    async getPublicEvent(slug) { return slug === publishedEvent.city.slug ? publishedEvent : null; },
    async handle(request) { return Response.json({ forwarded: new URL(request.url).pathname }); },
  } });
}

test('apex and www alternate domains redirect with the full path and query', async () => {
  const route = handler();
  for (const domain of ['awsday.ca', 'awsdays.com', 'awsday.net', 'www.awsday.org']) {
    const hosts = domain.startsWith('www.') ? [domain] : [domain, 'www.' + domain];
    for (const host of hosts) {
      const response = await route(new Request(`https://${host}/organize/?city=halifax&role=speaker`));
      assert.equal(response.status, 301, host);
      assert.equal(response.headers.get('location'), 'https://awsday.org/organize/?city=halifax&role=speaker');
    }
  }
});

test('the global homepage, organizer portal, and API have distinct routes', async () => {
  const route = handler();
  const home = await route(new Request('https://awsday.org/'));
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /^text\/html/);
  const homepage = await home.text();
  assert.match(homepage, /<link[^>]+rel="canonical"[^>]+href="https:\/\/awsday\.org\//);
  for (const goal of ['Luma', 'Meetup', 'volunteer', 'sponsor', 'speaker']) {
    assert.match(homepage, new RegExp(goal, 'i'));
  }
  assert.match(homepage, /href="\/organize\//);
  const assets = new Set([...homepage.matchAll(/(?:href|src)="(\/[\w./-]+\.(?:css|js|svg|jpe?g|webp|png|woff2))"/g)]
    .map(match => match[1]));
  assert.ok(assets.size > 0, 'homepage includes local styles or assets');
  for (const path of assets) {
    const asset = await route(new Request('https://awsday.org' + path, { method: 'HEAD' }));
    assert.equal(asset.status, 200, path);
  }

  const portal = await route(new Request('https://awsday.org/organize/?request=1'));
  assert.equal(portal.status, 200);
  assert.match(await portal.text(), /Community Day portal/i);

  const apiResponse = await route(new Request('https://awsday.org/api/cities'));
  assert.deepEqual(await apiResponse.json(), { forwarded: '/api/cities' });

  const head = await route(new Request('https://awsday.org/', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('published city websites render event logistics, RSVP and participation links', async () => {
  const route = handler();
  const response = await route(new Request('https://halifax.awsday.org/'));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<h1>AWS Community Day Halifax<\/h1>/);
  assert.match(html, /rel="canonical" href="https:\/\/halifax\.awsday\.org\/"/);
  assert.match(html, /href="https:\/\/luma\.com\/halifax-community-day">RSVP on Luma/);
  assert.match(html, /id="schedule"[\s\S]+Cloud engineering keynote/);
  assert.match(html, /id="venue"[\s\S]+Harbour Conference Centre[\s\S]+Venue map/i);
  assert.match(html, /id="speakers"[\s\S]+Avery Organizer/);
  assert.match(html, /id="sponsors"[\s\S]+Harbour Computing/);
  for (const role of ['volunteer', 'sponsor', 'speaker']) {
    assert.match(html, new RegExp(`https://awsday\\.org/organize/\\?city=halifax&amp;role=${role}`));
  }

  const meetupRoute = handler({ ...halifax, event: { ...halifax.event, rsvpUrl: 'https://www.meetup.com/halifax-aws/events/123/' } });
  const meetup = await meetupRoute(new Request('https://halifax.awsday.org/'));
  assert.match(await meetup.text(), /href="https:\/\/www\.meetup\.com\/halifax-aws\/events\/123\/">RSVP on Meetup/);
});

test('unknown cities return 404 and established city fallback preserves legacy links', async () => {
  const route = handler();
  const unlisted = await route(new Request('https://not-listed.awsday.org/'));
  assert.equal(unlisted.status, 404);
  assert.match(await unlisted.text(), /No event is published here yet/);
  for (const slug of ['toronto', 'victoria', 'vancouver']) {
    const fallback = await route(new Request(`https://${slug}.awsday.org/past-events/?source=directory`));
    assert.equal(fallback.status, 302);
    assert.equal(fallback.headers.get('location'), `https://${slug}.awsday.ca/past-events/?source=directory`);
  }
});

test('historical links resolve to the published city archives after the apex migration', async () => {
  const route = handler();
  const old2025 = await route(new Request('https://awsday.org/past-events/2025/index.html?source=legacy'));
  assert.equal(old2025.headers.get('location'), 'https://vancouver.awsday.ca/past-events/2025/index.html?source=legacy');

  const old2026 = await route(new Request('https://awsday.org/speakers-2026/'));
  assert.equal(old2026.headers.get('location'), 'https://toronto.awsday.ca/past-events/2026/speakers-2026/');

  const cityPicker = await route(new Request('https://awsday.org/?city=toronto&campaign=cfp'));
  assert.equal(cityPicker.headers.get('location'), 'https://toronto.awsday.org/?campaign=cfp');
});
