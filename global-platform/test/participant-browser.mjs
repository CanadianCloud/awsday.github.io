import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const playwright = process.env.AWS_DAY_PLAYWRIGHT_MODULE;

test('one login keeps general applications, invitations, event workflows and private chats separate by role and city', {
  skip: !playwright && !process.env.AWS_DAY_BROWSER_TEST, timeout: 90_000,
}, async t => {
  const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6_000);
  const origin = 'https://awsday.org';
  const owner = 'organizer@example.com';
  const email = 'alex@example.com';
  const mail = [];
  const service = createService({
    store: createMemoryStore(), loginSecret: 'combined-participation-test-only-login-secret',
    mailer: { async send(item) { mail.push(item); } },
  });
  async function login(email) {
    let cookie;
    async function post(path, payload) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: 'POST', body: JSON.stringify(payload),
        headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, 200, error || path);
      return data;
    }
    await post('login', { email });
    await post('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return { cookie, post };
  }

  const organizer = await login(owner);
  for (const city of ['Ottawa', 'Kingston']) {
    const slug = city.toLowerCase();
    await service.registerApprovedCity({
      id: 'event-' + slug, citySlug: slug, cityName: city, country: 'Canada', email: owner, createdAt: new Date().toISOString(),
    });
    await organizer.post('event', { slug, event: {
      title: 'AWS Day ' + city, published: true, timezone: 'America/Toronto',
      applicationOpen: { speaker: true, sponsor: true, volunteer: true },
      roleInfo: { sponsor: { instructions: 'Exhibitor setup at 7.' }, speaker: { instructions: 'Meet your stage host.' } },
    } });
  }
  const alex = await login(email);
  const slug = 'ottawa';
  const name = 'Alex';
  const general = { action: 'save', email, name, consent: true, alertsEnabled: true };
  await alex.post('general', { ...general, role: 'speaker', title: 'Regional talk', details: 'General abstract',
    locations: [{ type: 'country', id: 'CA' }] });
  await alex.post('general', { ...general, role: 'sponsor', title: 'Global Company', locations: [{ type: 'any' }] });
  const speaker = await alex.post('apply', { slug, name, role: 'speaker', title: 'My Ottawa talk', details: 'Ottawa abstract' });
  const sponsor = await alex.post('apply', { slug, name, role: 'sponsor', title: 'Ottawa Company' });
  for (const { id, role } of [speaker, sponsor]) {
    await organizer.post('review', { slug, id, status: 'approved' });
    await organizer.post('message', { slug, id, message: 'A note for the ' + role });
  }

  const errors = [];
  const route = createHttpHandler({ service });
  let session = organizer.cookie;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async intercepted => {
    const incoming = intercepted.request();
    const url = new URL(incoming.url());
    if (url.origin !== origin) return intercepted.abort();
    const response = await route(new Request(url, {
      method: incoming.method(), headers: { ...await incoming.allHeaders(), cookie: session },
      body: incoming.postDataBuffer() ?? undefined,
    }), { clientIp: '127.0.0.1' });
    if (response.status >= 400) errors.push([response.status, url.pathname, await response.clone().text()]);
    await intercepted.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  const open = query => page.goto(origin + '/organize/' + query);
  const sponsors = page.locator('#my-sponsor');
  const speakers = page.locator('#my-speaker');
  const volunteers = page.locator('#my-volunteer');
  const ottawaSponsor = sponsors.getByRole('article', { name: 'Ottawa sponsor' });
  const ottawaSpeaker = speakers.getByRole('article', { name: 'Ottawa speaker' });
  const kingstonSponsor = sponsors.getByRole('article', { name: 'Kingston sponsor' });
  const logo = {
    name: 'company.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  };

  // Both invitations originate from the relevant review list. Neither discloses
  // the participant's account address before the invitation has been accepted.
  await open('?city=kingston');
  for (const [role, tab] of [['speaker', 'Speaker proposals'], ['sponsor', 'Sponsors']]) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await page.getByText('Find ' + role + 's for Kingston').click();
    await page.getByRole('button', { name: 'Invite ' + role }).click();
    assert.equal(await page.getByText(email, { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await page.getByText('Invitation pending').waitFor();
  }
  session = alex.cookie;
  await open('?profile=1');
  await speakers.getByRole('heading', { name: 'Regional talk' }).waitFor();
  await speakers.getByText('Canada', { exact: true }).waitFor();
  await sponsors.getByText('Worldwide').waitFor();
  await page.locator('a[href="/#apply/volunteer"]').waitFor();
  await sponsors.locator('a[href="/#apply/sponsor"]').waitFor();
  await speakers.getByRole('button', { name: 'Decline' }).click();
  await page.getByText(/You declined the speaker invitation/).waitFor();
  await sponsors.getByRole('button', { name: 'Accept invitation' }).click();
  await kingstonSponsor.getByText('Submitted').waitFor();
  assert.equal(await speakers.getByText(/Kingston/).count(), 0);
  await kingstonSponsor.getByText('Global Company').waitFor();
  await kingstonSponsor.getByText('Application details and logo').click();
  await kingstonSponsor.locator('input[type=file]').setInputFiles(logo);
  await kingstonSponsor.locator('.photo-preview').waitFor();
  assert.equal(await kingstonSponsor.getByLabel('Billing address').count(), 0);
  await kingstonSponsor.getByRole('button', { name: 'Save company logo' }).click();
  await page.getByText('Private company logo saved.').waitFor();

  // Both sponsor applications share a deterministic ID. The event and edition
  // must travel with each chat, image and save even outside a city workspace.
  await open('');
  await kingstonSponsor.getByText('Application details and logo').click();
  await kingstonSponsor.locator('.photo-preview').waitFor();
  await kingstonSponsor.getByText(/Private chat/).click();
  await ottawaSponsor.getByText(/Private chat/).click();
  await ottawaSponsor.getByText('A note for the sponsor').waitFor();
  assert.equal(await kingstonSponsor.getByText('A note for the sponsor').count(), 0);
  await ottawaSpeaker.getByText(/Private chat/).click();
  await ottawaSpeaker.getByText('A note for the speaker').waitFor();
  await ottawaSpeaker.getByLabel('Message to the committee').fill('I will bring slides.');
  await ottawaSpeaker.getByRole('button', { name: 'Send message' }).click();
  await ottawaSpeaker.getByText('I will bring slides.').waitFor();
  assert.equal(await sponsors.getByText('I will bring slides.').count(), 0);
  await ottawaSpeaker.getByText('Talk details and presentation materials').click();
  await ottawaSpeaker.getByText('Ottawa abstract', { exact: true }).first().waitFor();
  await ottawaSpeaker.getByText('Meet your stage host.').waitFor();
  await ottawaSponsor.getByText('Company logo, billing and agreements').click();
  await ottawaSponsor.getByText('Exhibitor setup at 7.').waitFor();
  await ottawaSponsor.getByLabel('Billing name').fill('Ottawa Company Ltd');
  await ottawaSponsor.getByLabel('Billing address').fill('1 Ottawa Street');
  await ottawaSponsor.locator('input[type=file]').setInputFiles(logo);
  await ottawaSponsor.locator('.photo-preview').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await ottawaSponsor.getByRole('button', { name: 'Save sponsor profile' }).click();
  await page.getByText(/Sponsor profile saved/).waitFor();

  // A deep link targets the specified role even when another chat is newer.
  await open('?city=ottawa&role=sponsor#chat');
  await sponsors.getByText('A note for the sponsor').waitFor();
  assert.equal(await speakers.locator('details[data-chat-at][open]').count(), 0);
  await speakers.getByText('My Ottawa talk', { exact: true }).first().waitFor();
  await sponsors.getByText('Company and billing details').click();
  assert.equal(await sponsors.getByLabel('Billing address').inputValue(), '1 Ottawa Street');
  assert.equal(await page.getByText('Global Company').count(), 0);
  await open('?city=ottawa&role=volunteer');
  await volunteers.getByLabel('Your name').fill(name);
  await volunteers.getByLabel('How would you like to help?').fill('Registration desk');
  await volunteers.getByRole('button', { name: 'Apply to volunteer' }).click();
  await volunteers.getByText('Submitted', { exact: true }).waitFor();
  await open('?city=ottawa');
  await volunteers.getByText('Registration desk').waitFor();
  await speakers.getByText('Meet your stage host.').waitFor();
  await sponsors.getByText('Exhibitor setup at 7.').waitFor();
  assert.equal(await page.locator('.personal-role').count(), 3);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // A participant who also joins the committee still has a personal dashboard.
  const other = await login('other@example.com');
  await other.post('apply', { slug, role: 'sponsor', name: 'Other', title: 'Another applicant' });
  await organizer.post('team', { slug, email, action: 'add', permissions: ['sponsor'] });
  await open('?city=ottawa&role=speaker');
  await sponsors.getByText('Ottawa Company', { exact: true }).waitFor();
  assert.equal(await page.getByText('Another applicant').count(), 0);
  await open('?profile=1');
  await ottawaSponsor.getByText('Ottawa Company').waitFor();
  assert.equal(await page.getByText('Another applicant').count(), 0);
  assert.deepEqual(errors, []);
});
