import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const playwrightPath = process.env.AWS_DAY_PLAYWRIGHT_MODULE;
test('browser creates a conditional call, restores a private draft, confirms a co-speaker and connects a community calendar', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 60_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const origin = 'https://awsday.org';
  const errors = [];
  const mail = [];
  const service = createService({
    store: createMemoryStore(),
    calendarFetch: async () => new Response([
      'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:Build night', 'DTSTART:20300601T230000Z',
      'URL:https://www.meetup.com/aws-ottawa/events/987654/', 'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n')), mailer: { async send(message) { mail.push(message); } },
    loginSecret: 'standalone-browser-test-only-login-secret',
  });
  const route = createHttpHandler({ service });
  await service.registerApprovedCity({
    id: 'event-2', citySlug: 'ottawa', cityName: 'Ottawa', email: 'owner@example.com', createdAt: new Date().toISOString(),
  });
  async function open(email, owner = false) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const post = async (path, body, cookie) => {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: 'POST', headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify(body),
      }));
      assert.equal(response.status, 200);
      return response;
    };
    await post('login', { email });
    const login = await post('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    if (owner) await post('event', { slug: 'ottawa', event: {
      title: 'Ottawa', published: true, timezone: 'America/Toronto', applicationOpen: { speaker: true },
    } }, cookie);
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(5_000);
    await page.route('**/*', async intercepted => {
      const incoming = intercepted.request();
      if (!incoming.url().startsWith(origin + '/')) return intercepted.abort();
      const request = new Request(incoming.url(), {
        method: incoming.method(), headers: { ...await incoming.allHeaders(), cookie }, body: incoming.postDataBuffer() || undefined,
      });
      const response = await route(request, { clientIp: '127.0.0.1' });
      if (response.status >= 400) errors.push([response.status, incoming.url()]);
      await intercepted.fulfill({
        status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()),
      });
    });
    await page.goto(origin + '/organize/?city=ottawa' + (owner ? '' : '&role=speaker'));
    return page;
  }
  const owner = await open('owner@example.com', true);
  assert.deepEqual(errors, []);
  await owner.getByRole('button', { name: 'Speaker proposals', exact: true }).click();
  await owner.getByText('Submission form and invitations', { exact: true }).click();
  const add = owner.getByRole('button', { name: 'Add a question' });
  await add.click();
  await owner.locator('[name=label]').last().fill('Format');
  await owner.locator('[name=type]').last().selectOption('select');
  await owner.locator('[name=options]').last().fill('Talk\nLab');
  await add.click();
  await owner.locator('[name=label]').last().fill('Lab setup');
  await owner.locator('[name=when]').last().selectOption({ label: 'Format' });
  await owner.locator('[name=equals]').last().selectOption('Lab');
  await owner.locator('[name=required]').last().check();
  await add.click();
  await owner.locator('[name=label]').last().fill('Support file');
  await owner.locator('[name=type]').last().selectOption('file');
  assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth), 390);
  await owner.getByRole('button', { name: 'Save submission form' }).click();
  await owner.getByText('Submission form saved.', { exact: true }).waitFor();
  const speaker = await open('lead@example.com');
  const form = speaker.locator('.cfp-form');
  await form.getByLabel('Your name').fill('Cole');
  await form.getByLabel('Session title').fill('How to host a lab');
  await form.getByLabel('Session abstract').fill('A short demo');
  await form.getByLabel('Co-speaker emails').fill('friend@example.com');
  await form.getByLabel('Format').selectOption('Talk');
  assert.equal(await form.getByLabel(/Lab setup/).isVisible(), false);
  await form.getByLabel('Format').selectOption('Lab');
  await form.getByLabel(/Lab setup/).fill('Projector');
  await form.locator('input[type=file]').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('A private file') });
  await form.getByText('sample.txt').waitFor();
  await form.getByText('Draft saved', { exact: true }).waitFor();
  await speaker.reload();
  await form.getByText('Draft restored', { exact: true }).waitFor();
  assert.equal(await form.getByLabel(/Lab setup/).inputValue(), 'Projector');
  await form.getByRole('button', { name: 'Submit a session' }).click();
  await speaker.getByText('Session submitted.', { exact: true }).waitFor();
  await speaker.getByText('Copy a submitted proposal', { exact: true }).click();
  await speaker.getByRole('button', { name: 'Copy to new draft' }).click();
  await form.getByText('Draft restored', { exact: true }).waitFor();
  assert.equal(await form.getByLabel('Session title').inputValue(), 'Copy of How to host a lab');
  assert.equal(await form.getByLabel('Format').inputValue(), 'Lab');
  assert.equal(await form.getByLabel(/Lab setup/).inputValue(), 'Projector');
  assert.equal(await form.getByLabel('Co-speaker emails').inputValue(), '');
  assert.equal(await form.getByText('sample.txt').count(), 0);
  const guest = await open('friend@example.com');
  await guest.getByLabel('Public name', { exact: true }).fill('Leslie');
  await guest.getByLabel('Public biography', { exact: true }).fill('Speaker and host');
  await guest.getByLabel(/I will present/).check();
  await guest.getByRole('button', { name: 'Accept invitation', exact: true }).click();
  await guest.getByText('Co-speaker profile saved.', { exact: true }).waitFor();
  await owner.reload();
  await owner.getByRole('button', { name: 'Speaker proposals', exact: true }).click();
  const file = owner.waitForEvent('download');
  await owner.getByRole('button', { name: /files as ZIP/ }).click();
  assert.equal((await file).suggestedFilename(), 'ottawa-speaker-files.zip');
  await owner.getByRole('button', { name: 'Regular events', exact: true }).click();
  await owner.getByRole('heading', { name: 'Regular events', exact: true }).waitFor();
  assert.equal(await owner.getByLabel('Meetup start').count(), 0);
  await owner.getByLabel('Calendar or organizer URL').fill('https://www.meetup.com/aws-ottawa/');
  await owner.getByRole('button', { name: 'Add source' }).click();
  await owner.getByText('Connected', { exact: true }).waitFor();
  await owner.getByRole('link', { name: /Build night/ }).waitFor();
  await owner.getByRole('button', { name: 'Show on city page' }).click();
  await owner.getByText('Visible on your city page', { exact: true }).waitFor();
  await owner.getByRole('button', { name: 'Hide event', exact: true }).click();
  await owner.getByRole('button', { name: 'Include event' }).waitFor();
  await owner.getByRole('button', { name: 'Include event' }).click();
  await owner.getByRole('button', { name: 'Hide event', exact: true }).waitFor();
  for (const page of [owner, speaker, guest]) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const publicPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await publicPage.route('**/*', async intercepted => {
    const response = await route(new Request(intercepted.request().url()));
    await intercepted.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()) });
  });
  await publicPage.goto('https://ottawa.awsday.org/');
  await publicPage.getByRole('heading', { name: 'Regular events', exact: true }).waitFor();
  assert.equal(await publicPage.getByRole('link', { name: 'Regular events', exact: true }).getAttribute('href'), '#meetups');
  const ticket = publicPage.getByRole('link', { name: 'RSVP on Meetup for Build night' });
  assert.equal(await ticket.getAttribute('href'), 'https://www.meetup.com/aws-ottawa/events/987654/');
  for (const width of [390, 1280]) {
    await publicPage.setViewportSize({ width, height: 820 });
    assert.equal(await publicPage.evaluate(() => document.documentElement.scrollWidth), width);
  }
  assert.deepEqual(errors, []);
});
