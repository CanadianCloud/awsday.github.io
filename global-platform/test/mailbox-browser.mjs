import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const playwright = process.env.AWS_DAY_PLAYWRIGHT_MODULE;

test('committee mailbox handles incoming mail, replies, saved messages and private portal conversations', {
  skip: !playwright && !process.env.AWS_DAY_BROWSER_TEST, timeout: 90_000,
}, async t => {
  const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Toronto' });
  page.setDefaultTimeout(7_000);
  const origin = 'https://awsday.org';
  const slug = 'ottawa';
  const owner = 'owner@example.com';
  const helper = 'helper@example.com';
  const lead = 'volunteer-lead@example.com';
  const volunteer = 'volunteer@example.com';
  const guest = 'guest@example.com';
  const out = [];
  const service = createService({
    store: createMemoryStore(), loginSecret: 'mailbox-browser-test-only-login-secret',
    mailer: { async send(item) {
      out.push(item);
      return { messageId: 'message-' + out.length + '@example.com' };
    } },
  });
  await service.registerApprovedCity({
    id: 'event-ottawa', citySlug: slug, cityName: 'Ottawa', email: owner, createdAt: new Date().toISOString(),
  });
  const route = createHttpHandler({ service });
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
    await post('verify', { email, code: out.at(-1).body.match(/\b\d{8}\b/)[0] });
    return { cookie, post };
  }
  const organizer = await login(owner);
  await organizer.post('team', { slug, email: helper, action: 'add', permissions: ['communications'] });
  await organizer.post('team', { slug, email: lead, action: 'add', permissions: ['volunteer'] });
  const editor = 'editor@example.com';
  await organizer.post('team', { slug, email: editor, action: 'add', permissions: ['website'] });
  await organizer.post('event', { slug, event: {
    title: 'AWS Day Ottawa', published: true, timezone: 'America/Toronto', applicationOpen: { volunteer: true },
  } });
  const applicant = await login(volunteer);
  const { id } = await applicant.post('apply', { slug, role: 'volunteer', name: 'Jordan', details: 'Registration team' });
  await organizer.post('review', { slug, id, status: 'approved' });
  await applicant.post('message', { slug, id, message: 'When does registration open?' });
  await service.mailbox.receive({
    slug, messageId: 'arrival@example.com', subject: 'Arrival details', from: guest,
    body: 'Can I arrive at 8? <b>Thanks!</b>',
  });
  const errors = [];
  const attempts = [];
  let session = applicant.cookie;
  let mailboxRequests = 0;
  let failLoad = true;
  let loseResponse = true;
  page.on('pageerror', error => errors.push(error.message));
  // No requests leave the local test. A lost response after a successful
  // send must preserve the form and reuse its original idempotency key.
  await page.route('**/*', async intercepted => {
    const incoming = intercepted.request();
    const url = new URL(incoming.url());
    if (url.origin !== origin) return intercepted.abort();
    const mail = url.pathname === '/api/mailbox';
    if (mail) mailboxRequests++;
    if (mail && failLoad && incoming.method() === 'GET') {
      failLoad = false;
      return intercepted.fulfill({ status: 503, json: { error: 'Test inbox unavailable' } });
    }
    const response = await route(new Request(url, {
      method: incoming.method(), headers: { ...await incoming.allHeaders(), cookie: session },
      body: incoming.postDataBuffer() || undefined,
    }), { clientIp: '127.0.0.1' });
    if (url.pathname === '/api/verify') session = response.headers.get('set-cookie').split(';')[0];
    if (response.status >= 400) errors.push([response.status, url.pathname, await response.clone().text()]);
    if (mail && incoming.method() === 'POST' && incoming.postDataJSON().action === 'send') {
      attempts.push(incoming.postDataJSON());
      if (loseResponse) {
        loseResponse = false;
        return intercepted.fulfill({ status: 503, json: { error: 'Test lost response' } });
      }
    }
    return intercepted.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });

  const panel = page.locator('.mailbox');
  const click = name => panel.getByRole('button', { name, exact: true }).click();
  const folder = name => panel.getByRole('navigation').getByRole('button', { name }).click();
  const entry = text => panel.locator('.mail-entry').filter({ hasText: text });
  async function fits(width) {
    await page.setViewportSize({ width, height: 850 });
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'fits at ' + width);
  }

  const cityPage = origin + '/organize/?city=' + slug;
  const deepLink = cityPage + '&tab=mailbox';
  await page.goto(deepLink);
  await page.getByText('Find your event role', { exact: true }).waitFor();
  assert.equal(await panel.count(), 0);
  assert.ok(failLoad, 'An applicant never fetched the mailbox');
  session = (await login(editor)).cookie;
  await page.goto(deepLink);
  await page.getByRole('button', { name: 'Event website', exact: true }).waitFor();
  assert.equal(await page.locator('#nav-mailbox').count(), 0);
  assert.ok(failLoad, 'A website editor never fetched the mailbox');
  session = organizer.cookie;
  await page.goto(cityPage + '&tab=team');
  await page.getByRole('button', { name: 'Event website', exact: true }).waitFor();
  assert.equal(await page.locator('[aria-current=page]').first().innerText(), 'Event website');
  session = '';
  await page.goto(deepLink);
  await page.getByLabel('Email address', { exact: true }).fill(owner);
  await page.getByRole('button', { name: 'Send sign-in code' }).click();
  const code = page.getByLabel('Email code', { exact: true });
  await code.waitFor();
  await code.fill(out.at(-1).body.match(/\b\d{8}\b/)[0]);
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await panel.getByText('Test inbox unavailable').waitFor();
  await click('Try again');
  await panel.getByText(slug + '@awsday.org').waitFor();
  await entry('Arrival details').getByText('Unread').waitFor();
  await fits(320);
  await fits(1280);
  await entry('Arrival details').click();
  await panel.getByText('Can I arrive at 8? <b>Thanks!</b>', { exact: true }).waitFor();
  assert.equal(await panel.locator('.mail-thread b').count(), 0);
  await page.getByRole('button', { name: 'Communications', exact: true }).waitFor();
  await panel.getByLabel('Assigned to').selectOption(helper);
  await click('Save assignment');
  await panel.getByText('Conversation assigned.').waitFor();
  await click('Reply');
  assert.equal(await panel.locator('[name=to]').inputValue(), guest);
  assert.equal(await panel.getByRole('combobox', { name: 'Delivery', exact: true }).count(), 0, 'Private replies cannot become announcements');
  await panel.locator('[name=body]').fill('Yes, meet us at the west entrance.');
  const [leaving] = await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      const prompt = dialog.message();
      await dialog.dismiss();
      return prompt;
    }),
    page.getByRole('button', { name: 'Event website', exact: true }).click(),
  ]);
  assert.match(leaving, /unsaved changes/);
  assert.equal(await panel.locator('[name=body]').inputValue(), 'Yes, meet us at the west entrance.');
  await service.mailbox.receive({
    slug, messageId: 'follow-up@example.com', inReplyTo: 'arrival@example.com', subject: 'Re: Arrival details',
    from: guest, body: 'Can I use the west entrance?',
  });
  await click('Review latest messages');
  await panel.getByText('Can I use the west entrance?').waitFor();
  await click('Reply to this version');
  await click('Send email');
  await panel.getByText('Test lost response').waitFor();
  assert.equal(await panel.locator('[name=body]').inputValue(), 'Yes, meet us at the west entrance.');
  await click('Send email');
  await folder('Inbox');
  await entry('Arrival details').getByText('Replied').waitFor();
  assert.equal(out.filter(item => item.to === guest).length, 1);
  assert.equal(out.find(item => item.to === guest).inReplyTo, 'follow-up@example.com');
  assert.deepEqual(attempts[0], attempts[1]);
  assert.ok(attempts[0].requestId && attempts[0].replyVersion);
  await entry('Arrival details').click();
  await click('Archive');
  await folder('Archive');
  await entry('Arrival details').click();
  await click('Move to trash');
  await folder('Trash');
  await entry('Arrival details').click();
  await click('Restore');
  await folder('Inbox');
  await entry('Arrival details').waitFor();

  await folder('Portal');
  await entry('Jordan').click();
  await panel.getByText('When does registration open?').waitFor();
  await panel.getByLabel('Message to applicant').fill('Registration opens at nine.');
  await click('Send message');
  await panel.getByText('Message posted.').waitFor();
  await panel.getByText('Replied', { exact: true }).waitFor();
  await click('Portal');
  await entry('Jordan').getByText('Replied').waitFor();

  await click('Templates & signature');
  await panel.getByLabel('Shared signature').fill('Ottawa committee');
  await click('Add template');
  await panel.getByLabel('Template name').fill('Briefing');
  await panel.locator('[name=subject]').fill('Volunteer briefing');
  await panel.locator('[name=body]').fill('Please check the shift roster.');
  await click('Save settings');
  await panel.getByText('Mailbox settings saved.').waitFor();
  await click('Compose');
  const delivery = page.getByRole('combobox', { name: 'Delivery', exact: true });
  assert.equal(await delivery.locator('option:checked').innerText(), 'Email only');
  assert.deepEqual(await delivery.locator('option').allTextContents(), [
    'Email only', 'Portal announcement only', 'Email and portal announcement',
  ]);
  await panel.getByText('Select event contacts').click();
  await panel.getByLabel(/Jordan/).check();
  const groups = panel.getByRole('group', { name: 'Email groups', exact: true });
  await groups.getByText(/participants approved at send time/).waitFor();
  for (const name of ['Volunteers', 'Sponsors', 'Speakers']) {
    await groups.getByRole('checkbox', { name, exact: true }).waitFor();
  }
  await groups.getByRole('checkbox', { name: 'Volunteers', exact: true }).check();
  await panel.getByLabel('Use a template').selectOption({ label: 'Briefing' });
  await panel.locator('[type=file]').setInputFiles({
    name: 'briefing.txt', mimeType: 'text/plain', buffer: Buffer.from('West entrance'),
  });
  await delivery.selectOption('portal');
  assert.equal(await panel.locator('[name=to], [name=roles], [type=file], [name=timing], .mail-signature').count(), 0);
  assert.equal(await panel.locator('[name=role]').inputValue(), '', 'Email recipients never select a portal audience');
  assert.equal(await panel.locator('[name=subject]').inputValue(), 'Volunteer briefing');
  assert.equal(await panel.locator('[name=body]').inputValue(), 'Please check the shift roster.');
  await fits(320);
  await delivery.selectOption('email');
  assert.equal(await panel.locator('[name=role]').count(), 0);
  assert.equal(await panel.locator('[name=to]').inputValue(), volunteer);
  await fits(320);
  await click('Save draft');
  await entry('Volunteer briefing').click();
  assert.equal(await panel.locator('[name=to]').inputValue(), volunteer);
  await panel.getByText(/briefing.txt/).waitFor();
  await panel.getByRole('combobox', { name: 'Send time', exact: true }).selectOption('later');
  const future = await page.evaluate(() => {
    const date = new Date(Date.now() + 86400000);
    return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  await panel.getByLabel('Send on').fill(future);
  await fits(320);
  page.on('dialog', dialog => dialog.accept());
  await click('Schedule email');
  await entry('Volunteer briefing').click();
  await click('Cancel schedule');
  await entry('Volunteer briefing').click();
  await click('Send email');
  await folder('Sent');
  await entry('Volunteer briefing').click();
  await panel.getByText(/Please check the shift roster.+Ottawa committee/s).waitFor();
  const downloaded = page.waitForEvent('download');
  await panel.getByRole('button', { name: /briefing.txt/ }).click();
  assert.equal((await downloaded).suggestedFilename(), 'briefing.txt');
  const sent = out.filter(item => item.subject === 'Volunteer briefing');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, volunteer);
  assert.equal(sent[0].from, 'ottawa@awsday.org');

  // A group lead can post to their own participants without accessing any shared mail.
  await organizer.post('announcement', { slug, role: 'sponsor', subject: 'Sponsor setup', body: 'Meet the exhibits team.' });
  session = (await login(lead)).cookie;
  const previousRequests = mailboxRequests;
  const previousMail = out.length;
  await page.goto(cityPage);
  await page.getByRole('button', { name: 'Communications', exact: true }).click();
  const newAnnouncement = page.getByRole('button', { name: 'New announcement', exact: true });
  await newAnnouncement.waitFor();
  assert.equal(await page.getByRole('button', { name: /^(Inbox|Compose|Templates & signature)$/ }).count(), 0);
  assert.equal(await page.getByText('Sponsor setup', { exact: true }).count(), 0);
  await newAnnouncement.click();
  assert.deepEqual(await delivery.locator('option').allTextContents(), [
    'Portal announcement only', 'Email and portal announcement',
  ]);
  assert.equal(await delivery.locator('option:checked').innerText(), 'Portal announcement only');
  const audience = page.getByRole('combobox', { name: 'Audience' });
  assert.deepEqual(await audience.locator('option:not([value=""])').allTextContents(), ['Volunteers']);
  await audience.selectOption({ label: 'Volunteers' });
  await page.getByLabel('Subject', { exact: true }).fill('Volunteer shifts');
  await page.getByLabel('Message', { exact: true }).fill('Collect badges at desk three.');
  await page.getByRole('button', { name: 'Post announcement', exact: true }).click();
  await page.getByText('Collect badges at desk three.', { exact: true }).waitFor();
  assert.equal(mailboxRequests, previousRequests, 'A group lead never fetches the shared mailbox');
  assert.equal(out.length, previousMail, 'Portal-only announcements send no email');

  session = applicant.cookie;
  await page.goto(cityPage + '&role=volunteer');
  await page.getByText('Collect badges at desk three.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Sponsor setup', { exact: true }).count(), 0);
  assert.equal(await page.getByText('Volunteer briefing', { exact: true }).count(), 0, 'Email-only sends stay out of the portal');

  // Simulate the provider returning to the portal root in the same tab.
  session = '';
  let providerSession = organizer.cookie;
  await page.route(origin + '/api/federation', intercepted => {
    if (intercepted.request().method() === 'POST') {
      session = providerSession;
      return intercepted.fulfill({ json: { data: { url: '/organize/' } } });
    }
    return intercepted.fulfill({ json: { data: { providers: [{ id: 'google', name: 'Google' }] } } });
  });
  await page.goto(deepLink);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await entry('Arrival details').waitFor();
  assert.equal(page.url(), deepLink);
  await page.goto(origin + '/organize/');
  await page.getByRole('button', { name: 'Event website', exact: true }).waitFor();
  assert.equal(page.url(), cityPage);
  assert.equal(await panel.count(), 0, 'Mailbox intent is consumed on the provider return');
  session = '';
  providerSession = applicant.cookie;
  await page.goto(origin + '/organize/?city=ottawa&role=volunteer#chat');
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByText('Registration opens at nine.', { exact: true }).waitFor();
  assert.equal(await page.locator('#nav-mailbox').count(), 0);
  assert.equal(page.url(), origin + '/organize/?city=ottawa&role=volunteer');
  assert.deepEqual(errors, []);
});
