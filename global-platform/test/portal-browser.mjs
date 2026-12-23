import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const playwrightPath = process.env.AWS_DAY_PLAYWRIGHT_MODULE;
const adminEmail = 'admin@example.com';
const masterEmail = 'master@example.com';
const coOrganizerEmail = 'co-organizer@example.com';
const organizerEmail = 'organizer@example.com';
const volunteerEmail = 'volunteer@example.com';
const sponsorEmail = 'sponsor@example.com';
const speakerEmail = 'speaker@example.com';
const origin = 'https://awsday.org';
const mailbox = [];
const service = createService({
  admins: [adminEmail],
  reviewEmail: adminEmail,
  masterAdminEmail: masterEmail,
  loginSecret: 'browser-test-secret-at-least-thirty-two-characters',
  secureCookies: true,
  store: createMemoryStore(),
  mailer: { async send(message) { mailbox.push(message); } },
});

const route = createHttpHandler({ service });
const errors = [];

async function makePage(browser, options) {
  const page = await browser.newPage(options);
  await page.route('**/*', async intercepted => {
    const incoming = intercepted.request();
    const url = incoming.url();
    if (!/^https:\/\/(?:[a-z0-9-]+\.)?awsday\.org\//.test(url)) return intercepted.abort();
    try {
      const request = new Request(url, {
        method: incoming.method(),
        headers: await incoming.allHeaders(),
        body: incoming.postDataBuffer() ?? undefined,
      });
      const response = await route(request, { clientIp: '127.0.0.1' });
      await intercepted.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    } catch (error) {
      errors.push(error.message);
      await intercepted.abort();
    }
  });
  page.setDefaultTimeout(8_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
  });
  return page;
}

async function signIn(page, email) {
  await page.locator('input[type=email]').fill(email);
  await page.getByRole('button', { name: /send.*code/i }).click();
  const input = page.locator('input[autocomplete=one-time-code]');
  await input.waitFor();
  const message = mailbox.findLast(mail => mail.to === email && mail.subject.includes('sign-in code'));
  assert.ok(message, 'A login message was sent');
  await input.fill(message.body.match(/\b\d{8}\b/)[0]);
  await page.getByRole('button', { name: /verify|sign in/i }).click();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
}

async function reviewVolunteer(page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const review = page.locator('form').filter({ has: page.locator('input[name=status][type=radio]') });
  const approved = review.getByRole('radio', { name: 'Approved' });
  const rejected = review.getByRole('radio', { name: 'Rejected' });
  const send = review.getByRole('checkbox', { name: 'Send the decision by email now' });
  const preview = review.getByRole('button', { name: 'Preview and edit decision email' });
  const dialog = page.getByRole('dialog');
  const subject = dialog.getByLabel('Subject');
  const message = dialog.getByLabel('Message');
  const save = dialog.getByRole('button', { name: 'Save changes' });
  const requests = [];
  const track = request => {
    if (request.url() === origin + '/api/review' && request.method() === 'POST') requests.push(request);
  };
  page.on('request', track);
  const before = mailbox.length;
  assert.equal(await page.locator('select[name=status]').count(), 0);
  assert.equal(await review.getByRole('button', { name: 'Save review' }).count(), 0);
  assert.ok(await preview.isDisabled());
  assert.ok(await review.getByRole('button', { name: 'Submit', exact: true }).isDisabled());
  assert.equal(await send.isChecked(), false);
  await review.getByLabel('Private review notes').fill('Private reason for selecting Val');
  await rejected.check();
  await preview.click();
  assert.ok((await dialog.innerText()).includes(volunteerEmail));
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  const rejection = await message.inputValue();
  assert.ok(rejection.trim());
  assert.doesNotMatch(rejection, /Private reason/);
  await message.fill('  ');
  await save.click();
  assert.ok(await dialog.isVisible());
  await dialog.getByRole('button', { name: 'Reset to template' }).click();
  assert.equal(await message.inputValue(), rejection);
  await message.fill('One-off rejection');
  await save.click();

  await approved.check();
  assert.equal(await rejected.isChecked(), false);
  await preview.click();
  const approval = await message.inputValue();
  assert.ok(approval.trim() && approval !== rejection);
  assert.doesNotMatch(approval, /Private reason|One-off rejection/);
  await message.fill('Discard this edit');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await preview.click();
  assert.equal(await message.inputValue(), approval);
  await subject.fill('Welcome to the Halifax team');
  await message.fill('Hi Val,\n\nSee you at registration!');
  await save.click();
  await send.check();
  await rejected.check();
  assert.equal(await send.isChecked(), false);
  await preview.click();
  assert.equal(await message.inputValue(), 'One-off rejection');
  await page.keyboard.press('Escape');
  await approved.check();
  await send.check();
  assert.equal(requests.length, 0);
  assert.equal(mailbox.length, before);
  await review.getByRole('button', { name: 'Submit', exact: true }).click();
  await page.getByText('Assign a volunteer shift', { exact: true }).waitFor();
  page.off('request', track);
  assert.equal(requests.length, 1);
  assert.deepEqual(mailbox.slice(before).map(({ to, subject, body }) => ({ to, subject, body })), [
    { to: volunteerEmail, subject: 'Welcome to the Halifax team', body: 'Hi Val,\n\nSee you at registration!' },
  ]);
  assert.equal(await review.getByLabel('Private review notes').inputValue(), 'Private reason for selecting Val');
  await page.setViewportSize(viewport);
}

test('homepage navigation, featured city links and search work with the published directory', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 30_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await makePage(browser, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await page.route(origin + '/api/cities', request => request.fulfill({ json: { data: [
    { slug: 'toronto', name: 'Toronto', country: 'Canada' },
    { slug: 'sao-paulo', name: 'São Paulo', country: 'Brazil' },
    { slug: 'bad/slug', name: 'Invalid city' },
  ] } }));
  await page.goto(origin);
  const menu = page.getByRole('button', { name: 'Menu' });
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await menu.press('Enter');
  await page.keyboard.press('Tab');
  assert.ok(await nav.getByText('Organizer tools').evaluate(link => link === document.activeElement));
  await page.keyboard.press('Escape');
  assert.equal(await nav.isVisible(), false);
  assert.ok(await menu.evaluate(button => button === document.activeElement));
  await page.getByRole('button', { name: 'Next city' }).click();
  const featured = page.getByRole('group', { name: 'Featured cities' }).getByRole('link');
  assert.equal(await featured.innerText(), 'Toronto, Canada');
  assert.equal(await featured.getAttribute('href'), 'https://toronto.awsday.org/');
  await page.getByRole('button', { name: 'Previous city' }).click();
  assert.equal(await featured.getAttribute('href'), 'https://vancouver.awsday.ca/');

  await menu.click();
  await nav.getByText('Explore cities').click();
  await page.waitForURL(origin + '/#cities');
  assert.equal(await nav.isVisible(), false);
  const search = page.getByRole('searchbox');
  const cards = page.locator('#city-directory').getByRole('link');
  assert.equal(await cards.count(), 4);
  await search.fill('sao paulo');
  assert.equal(await cards.getAttribute('href'), 'https://sao-paulo.awsday.org/');
  await search.fill('CANADA');
  assert.equal(await cards.count(), 3);
  await search.fill('Atlantis');
  assert.equal(await cards.count(), 0);
  assert.match(await page.getByRole('status').innerText(), /No city sites/);
  await search.fill('');
  assert.equal(await cards.count(), 4);
  for (const width of [320, 375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  assert.deepEqual(errors, []);
});

test('homepage keeps links available without JavaScript or the directory service', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 30_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await makePage(browser, { javaScriptEnabled, viewport: { width: 360, height: 800 } });
    await page.route(origin + '/api/cities', request => request.abort());
    await page.goto(origin);
    const links = page.locator('#city-directory').getByRole('link');
    assert.equal(await links.count(), 3);
    for (const link of await links.all()) assert.match(await link.getAttribute('href'), /\.awsday\.ca\/$/);
    assert.ok(await page.getByRole('link', { name: 'Request a city site' }).first().isVisible());
    assert.equal(await page.getByRole('button', { name: 'Next city' }).isVisible(), javaScriptEnabled);
    if (javaScriptEnabled) await page.getByRole('button', { name: 'Menu' }).click();
    assert.ok(await page.getByRole('link', { name: 'Organizer tools' }).isVisible());
    await page.close();
  }
  assert.deepEqual(errors, []);
});

test('Google sign-in uses the official button and keeps the login action on phone and desktop', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 35_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await makePage(browser);
  const providers = [{ id: 'google', name: 'Google' }, { id: 'microsoft', name: 'Microsoft' }];
  const attempts = [];
  await page.route(origin + '/api/federation', intercepted => {
    const request = intercepted.request();
    if (request.method() === 'POST') {
      attempts.push(request.postDataJSON());
      return intercepted.fulfill({ json: { data: { url: '/organize/?federation=failed' } } });
    }
    return intercepted.fulfill({ json: { data: { providers } } });
  });
  await page.goto(origin + '/organize/');
  const google = page.getByRole('button', { name: 'Sign in with Google', exact: true });
  const microsoft = page.getByRole('button', { name: 'Sign in with Microsoft', exact: true });
  const image = google.locator('img');
  await image.evaluate(img => img.decode());
  assert.equal(await image.getAttribute('src'), '/organize/google-sign-in.png');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    const g = await image.boundingBox();
    const m = await microsoft.boundingBox();
    assert.ok(g.x >= 0 && g.x + g.width <= width);
    assert.ok(Math.abs(g.width / g.height - 4.5) < .01);
    assert.ok(g.width >= m.width && g.height >= m.height);
  }
  await google.click();
  await page.getByText(/We could not complete sign-in/).waitFor();
  assert.deepEqual(attempts, [{ provider: 'google', action: 'login' }]);
});

test('browser workflow from city request to participant access and published speaker schedule', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST,
  timeout: 90_000,
}, async t => {
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const organizer = await makePage(browser);
  const admin = await makePage(browser);
  const volunteer = await makePage(browser, { viewport: { width: 390, height: 844 } });
  const sponsor = await makePage(browser);
  const speaker = await makePage(browser);

  await organizer.goto(origin);
  await organizer.getByRole('link', { name: 'Request a city site' }).first().click();
  await signIn(organizer, organizerEmail);
  await organizer.locator('[name=slug]').fill('halifax');
  await organizer.locator('[name=name]').fill('Halifax');
  await organizer.locator('[name=country]').fill('Canada');
  const groupUrl = 'https://www.meetup.com/halifax-aws/';
  const leadershipNotes = 'I am listed as the lead organizer on our Meetup group.';
  const groupField = organizer.getByLabel('User group URL', { exact: true });
  assert.equal(await groupField.getAttribute('type'), 'url');
  await groupField.fill(groupUrl);
  await organizer.getByLabel('Leadership verification notes', { exact: true }).fill(leadershipNotes);
  assert.equal(await organizer.getByText('About your community', { exact: true }).count(), 0);
  await organizer.getByRole('button', { name: /request.*site|submit.*request/i }).click();
  await organizer.getByText(/pending|under review/i).first().waitFor();

  const reviewLink = origin + '/organize/?review=halifax';
  const reviewMail = mailbox.find(message => message.to === adminEmail && message.body.includes(reviewLink));
  assert.ok(reviewMail, 'The organizer request emailed a link to the review queue');
  assert.ok(reviewMail.body.includes(groupUrl));
  assert.ok(reviewMail.body.includes(leadershipNotes));
  await admin.goto(reviewLink);
  await signIn(admin, adminEmail);
  const selectedRequest = admin.locator('#selected-city-request');
  await selectedRequest.locator(`a[href="${groupUrl}"]`).waitFor();
  assert.ok((await selectedRequest.innerText()).includes(leadershipNotes));
  await admin.getByRole('button', { name: 'Approve Halifax' }).click();
  await admin.getByText('Approved', { exact: true }).waitFor();
  await volunteer.goto('https://halifax.awsday.org/');
  await volunteer.getByText('Coming soon', { exact: true }).waitFor();
  assert.ok(mailbox.some(item => item.to === organizerEmail && item.body.includes('/organize/?city=halifax')));

  await organizer.goto(origin + '/organize/?city=halifax');
  await organizer.getByLabel('Start date', { exact: true }).fill('2027-04-01');
  await organizer.getByLabel('Event timezone').fill('America/Halifax');
  await organizer.getByLabel('Event title').fill('AWS Community Day Halifax');
  await organizer.getByLabel(/RSVP link/i).fill('https://luma.com/halifax-aws');
  await organizer.getByLabel('Venue name').fill('Harbour Conference Centre');
  await organizer.locator('[name="volunteer.open"]').check();
  await organizer.locator('[name="sponsor.open"]').check();
  await organizer.locator('[name="speaker.open"]').check();
  await organizer.locator('[name="volunteer.instructions"]').fill('Meet at the west door at 08:00.');
  await organizer.locator('[name="volunteer.chatUrl"]').fill('https://chat.whatsapp.com/halifax');
  await organizer.locator('[name="sponsor.instructions"]').fill('Sponsor setup begins at 07:30.');
  await organizer.getByRole('button', { name: 'Publish city site' }).click();
  await organizer.getByRole('button', { name: 'Update public site' }).waitFor();

  const samplePng = {
    name: 'sample.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  };
  async function countersign(participant, signer) {
    await organizer.getByText('Prepare a new version', { exact: true }).click();
    await organizer.getByLabel('Agreement terms').fill('Please meet the organizer at the registration desk.');
    await organizer.getByRole('button', { name: 'Save private draft' }).click();
    const signature = organizer.locator('form').filter({ has: organizer.locator('[name=signature]') });
    await signature.locator('[name=signature]').fill('Olivia Organizer');
    await signature.locator('[name=consent]').check();
    await signature.getByText(/portal link in their next daily update/).waitFor();
    assert.equal(await signature.locator('[name=notify]').count(), 0);
    await signature.getByRole('button', { name: 'Sign and send to portal' }).click();
    await organizer.getByText(/Awaiting participant signature/).waitFor();
    await participant.reload();
    const form = participant.locator('form').filter({ has: participant.locator('[name=signature]') });
    await form.locator('[name=signature]').fill(signer);
    await form.locator('[name=consent]').check();
    await form.getByRole('button', { name: 'Sign agreement' }).click();
    await participant.getByText(/Signed by both parties/).first().waitFor();
    assert.equal(await participant.evaluate(() => document.documentElement.scrollWidth), await participant.evaluate(() => innerWidth));
  }
  await volunteer.goto('https://halifax.awsday.org/');
  await volunteer.getByRole('heading', { name: 'AWS Community Day Halifax', level: 1 }).waitFor();
  await volunteer.getByRole('link', { name: /RSVP on Luma/i }).waitFor();
  await volunteer.getByRole('link', { name: /sign up to volunteer/i }).click();
  await signIn(volunteer, volunteerEmail);
  await volunteer.locator('[name=name]').fill('Val Volunteer');
  await volunteer.locator('[name=details]').fill('I can help with registration.');
  await volunteer.getByRole('button', { name: /apply|submit/i }).click();
  await volunteer.getByText('Submitted', { exact: true }).waitFor();
  assert.equal(await volunteer.getByText('Meet at the west door at 08:00.').count(), 0);

  await organizer.reload();
  await organizer.getByRole('button', { name: 'Volunteers', exact: true }).click();
  await organizer.getByText('Val Volunteer', { exact: true }).waitFor();
  await reviewVolunteer(organizer);

  await volunteer.reload();
  await volunteer.getByText('Meet at the west door at 08:00.').waitFor();
  assert.doesNotMatch(await volunteer.content(), /Private reason for selecting Val/);
  assert.equal(await volunteer.locator('a[href="https://chat.whatsapp.com/halifax"]').count(), 1);

  await organizer.getByText('Assign a volunteer shift', { exact: true }).click();
  await organizer.getByLabel('Volunteer duty').fill('Check-in desk');
  await organizer.getByLabel('Committee lead').selectOption(organizerEmail);
  await organizer.getByLabel('Shift start').fill('2027-04-01T08:00');
  await organizer.getByLabel('Shift end').fill('2027-04-01T10:00');
  await organizer.getByRole('button', { name: 'Save assignment' }).click();
  await organizer.getByText('Check-in desk', { exact: true }).waitFor();
  await countersign(volunteer, 'Val Volunteer');
  await volunteer.getByText('Check-in desk', { exact: true }).waitFor();
  await volunteer.getByText('Private messages', { exact: true }).click();
  await volunteer.getByLabel('Message to the committee').fill('Can I arrive early?');
  await volunteer.getByRole('button', { name: 'Send message' }).click();
  await volunteer.getByText('Message posted.', { exact: true }).waitFor();
  await organizer.reload();
  await organizer.getByRole('button', { name: 'Volunteers', exact: true }).click();
  await organizer.getByText(/Latest reply from applicant/).click();
  await organizer.getByText('Can I arrive early?', { exact: true }).waitFor();
  await organizer.getByText(/applicant gets up to one update email per day/).waitFor();
  assert.equal(await organizer.getByLabel('Email a link to this portal').count(), 0);
  await organizer.getByLabel('Message to applicant').fill('Yes, please.');
  await organizer.getByRole('button', { name: 'Send message' }).click();
  await organizer.getByText('Message posted.', { exact: true }).waitFor();
  await organizer.getByRole('button', { name: 'Committee', exact: true }).click();
  await organizer.getByText('Add task', { exact: true }).click();
  const task = organizer.locator('details[open] form').filter({ has: organizer.locator('[name=assignee]') }).first();
  await task.locator('[name=title]').fill('Print badges');
  await task.locator('[name=assignee]').selectOption(organizerEmail);
  await task.locator('[name=due]').fill('2027-03-30T16:00');
  await task.getByRole('button', { name: 'Save task' }).click();
  await organizer.getByText('Print badges', { exact: true }).waitFor();
  await organizer.getByRole('button', { name: 'Updates and email' }).click();
  await organizer.getByLabel('Subject').fill('Volunteer update');
  await organizer.getByLabel('Message', { exact: true }).fill('Registration opens at 08:30.');
  await organizer.getByLabel('Also email approved participants in this role').check();
  await organizer.getByRole('button', { name: 'Post update' }).click();
  await organizer.getByText(/Update posted/).waitFor();
  assert.ok(mailbox.some(item => item.to === volunteerEmail && item.subject.includes('Volunteer update')));

  await volunteer.reload();
  await volunteer.getByText('Registration opens at 08:30.').waitFor();
  assert.equal(await volunteer.evaluate(() => document.documentElement.scrollWidth), 390);

  await volunteer.getByText(/Latest reply from committee/).click();
  await volunteer.getByText('Yes, please.', { exact: true }).waitFor();
  await sponsor.goto('https://halifax.awsday.org/');
  await sponsor.getByRole('link', { name: /express sponsor interest/i }).click();
  await signIn(sponsor, sponsorEmail);
  await sponsor.locator('[name=name]').fill('Sam Sponsor');
  await sponsor.locator('[name=title]').fill('Harbour Computing');
  await sponsor.locator('[name=details]').fill('We are interested in sponsoring the conference.');
  await sponsor.getByRole('button', { name: 'Express sponsor interest' }).click();
  await sponsor.getByText('Submitted', { exact: true }).waitFor();
  assert.equal(await sponsor.getByText('Sponsor setup begins at 07:30.').count(), 0);

  await organizer.reload();
  await organizer.getByRole('button', { name: 'Sponsors', exact: true }).click();
  await organizer.getByText('Harbour Computing', { exact: true }).waitFor();
  const sponsorship = organizer.locator('form').filter({ has: organizer.locator('select[name=status]') });
  await sponsorship.locator('select[name=status]').selectOption('approved');
  await sponsorship.getByRole('button', { name: 'Save review' }).click();
  await organizer.getByText('Approved', { exact: true }).first().waitFor();

  await sponsor.reload();
  await sponsor.getByText('Sponsor setup begins at 07:30.').waitFor();
  assert.equal(await sponsor.getByText('Registration opens at 08:30.').count(), 0);

  await sponsor.getByLabel('Billing name').fill('Harbour Computing Ltd.');
  await sponsor.getByLabel('Billing address').fill('25 Private St');
  await sponsor.locator('input[type=file]').setInputFiles(samplePng);
  await sponsor.locator('.photo-preview').waitFor();
  await sponsor.getByLabel(/Allow the organizers/).check();
  await sponsor.getByRole('button', { name: 'Save sponsor profile' }).click();
  await sponsor.getByText(/Sponsor profile saved/).waitFor();
  await organizer.reload();
  await organizer.getByRole('button', { name: 'Sponsors', exact: true }).click();
  await organizer.getByText('Sponsorship and payment', { exact: true }).click();
  await organizer.getByLabel('Sponsorship tier').fill('Gold');
  await organizer.getByLabel('Sponsorship amount').fill('1000');
  await organizer.getByLabel('Currency code').fill('CAD');
  await organizer.getByLabel('Payment due date').fill('2027-03-01');
  await organizer.getByLabel('Show this sponsor on the public site').check();
  await organizer.getByRole('button', { name: 'Save sponsorship' }).click();
  await organizer.getByText('Sponsorship saved.', { exact: true }).waitFor();
  await countersign(sponsor, 'Sam Sponsor');

  await speaker.goto('https://halifax.awsday.org/');
  await speaker.getByRole('heading', { name: 'Harbour Computing' }).waitFor();
  await speaker.locator('#sponsors img').evaluate(image => image.decode());
  assert.doesNotMatch(await speaker.content(), /Private St|CAD 1000|Print badges|Check-in desk|Olivia Organizer/);
  await speaker.getByRole('link', { name: /submit a session/i }).click();
  await signIn(speaker, speakerEmail);
  await speaker.locator('[name=name]').fill('Alex Speaker');
  await speaker.locator('[name=title]').fill('Getting started with cloud engineering');
  await speaker.locator('[name=track]').fill('Main');
  await speaker.locator('[name=details]').fill('A hands-on walkthrough of a cloud deployment.');
  await speaker.getByRole('button', { name: 'Submit a session' }).click();
  await speaker.getByText('Submitted', { exact: true }).waitFor();

  await organizer.reload();
  await organizer.getByRole('button', { name: 'Speaker proposals' }).click();
  const proposal = organizer.locator('form').filter({ has: organizer.locator('input[name=score]') });
  await proposal.locator('select[name=status]').selectOption('approved');
  await proposal.locator('input[name=score]').fill('5');
  await proposal.locator('textarea[name=notes]').fill('Private reviewer feedback.');
  await proposal.getByRole('button', { name: 'Save review' }).click();
  await organizer.getByLabel('Room', { exact: true }).fill('Harbour Hall');
  await organizer.getByLabel('Start time', { exact: true }).fill('09:00');
  await organizer.getByLabel('End time', { exact: true }).fill('09:30');
  await organizer.getByRole('button', { name: 'Save time slot' }).click();
  await organizer.getByText(/Time slot saved/).waitFor();
  await speaker.reload();
  await speaker.getByLabel('Public biography').fill('Community organizer in Halifax.');
  await speaker.locator('input[type=file]').setInputFiles(samplePng);
  await speaker.locator('.photo-preview').waitFor();
  await speaker.getByLabel('Slides link').fill('https://example.org/private-deck');
  await speaker.getByLabel(/I will present this session/).check();
  await speaker.getByRole('button', { name: 'Confirm session', exact: true }).click();
  await speaker.getByText(/Session confirmed/).waitFor();
  await speaker.getByText('Approved', { exact: true }).waitFor();
  assert.equal(await speaker.getByText('Private reviewer feedback.').count(), 0);
  await speaker.goto('https://halifax.awsday.org/');
  await speaker.getByRole('heading', { name: 'Getting started with cloud engineering' }).waitFor();

  await speaker.getByRole('heading', { name: 'Alex Speaker' }).waitFor();
  assert.doesNotMatch(await speaker.content(), /private-deck|Private reviewer/);
  await organizer.reload();
  await organizer.getByRole('button', { name: 'Schedule builder' }).click();
  await organizer.getByRole('button', { name: /Getting started with cloud engineering.*Confirmed/ }).click();
  await organizer.getByLabel('End', { exact: true }).fill('08:50');
  await organizer.getByText(/choose a room and an end time/i).waitFor();
  await organizer.getByLabel('End', { exact: true }).fill('09:40');
  await organizer.getByText(/no conflicts in the visible schedule/i).waitFor();
  await organizer.getByRole('button', { name: 'Save placement' }).click();
  await organizer.getByText(/Time slot saved/).waitFor();
  await speaker.reload();
  await speaker.locator('#schedule').getByText(/09:40/).first().waitFor();
  await organizer.getByRole('button', { name: 'Speaker tools' }).click();
  await organizer.getByRole('button', { name: 'Preview banner' }).click();
  await organizer.locator('canvas.banner-preview:visible').waitFor();
  for (const [name, file] of [['Download PNG', 'session.png'], ['All banners ZIP', 'halifax-banners.zip'],
    ['All photos ZIP', 'halifax-headshots.zip']]) {
    const [download] = await Promise.all([
      organizer.waitForEvent('download'), organizer.getByRole('button', { name }).click(),
    ]);
    assert.equal(download.suggestedFilename(), file);
    assert.equal(await download.failure(), null);
  }
  const master = await makePage(browser);
  await master.goto(origin + '/organize/');
  await signIn(master, masterEmail);
  await master.getByRole('link', { name: /Halifax.*Master Admin/ }).waitFor();
  await master.getByRole('link', { name: 'Review city requests' }).click();
  await master.getByRole('link', { name: 'Manage Halifax' }).click();
  await master.getByRole('button', { name: 'Organizer team' }).click();
  await master.getByRole('button', { name: 'Add Co-organizer' }).waitFor();
  assert.equal(await master.getByRole('button', { name: /Transfer ownership/ }).count(), 0);

  await organizer.getByRole('button', { name: 'Organizer team' }).click();
  await organizer.getByLabel('Co-organizer email address').fill(coOrganizerEmail);
  await organizer.getByRole('button', { name: 'Add Co-organizer' }).click();
  const transfer = organizer.getByRole('button', { name: 'Transfer ownership to ' + coOrganizerEmail });
  await transfer.waitFor();

  const coOrganizer = await makePage(browser, { viewport: { width: 390, height: 844 } });
  await coOrganizer.goto(origin + '/organize/?city=halifax');
  await signIn(coOrganizer, coOrganizerEmail);
  await coOrganizer.getByRole('button', { name: 'Update public site' }).waitFor();
  await coOrganizer.getByRole('button', { name: 'Organizer team' }).click();
  await coOrganizer.getByText('Co-organizer', { exact: true }).waitFor();
  assert.equal(await coOrganizer.getByRole('button', { name: /Transfer ownership|Add Co-organizer|Remove Co-organizer/ }).count(), 0);

  await transfer.click();
  const dialog = organizer.getByRole('dialog', { name: 'Transfer ownership of Halifax?' });
  assert.ok((await dialog.innerText()).includes(organizerEmail));
  assert.ok((await dialog.innerText()).includes(coOrganizerEmail));
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await transfer.click();
  await dialog.getByRole('button', { name: 'Confirm transfer' }).click();
  await organizer.getByRole('heading', { name: 'Co-organizer workspace' }).waitFor();
  assert.equal(await organizer.getByRole('button', { name: 'Add Co-organizer' }).count(), 0);
  await coOrganizer.reload();
  await coOrganizer.getByRole('heading', { name: 'City Owner workspace' }).waitFor();
  await coOrganizer.getByRole('button', { name: 'Organizer team' }).click();
  await coOrganizer.getByRole('button', { name: 'Transfer ownership to ' + organizerEmail }).waitFor();
  assert.equal(await coOrganizer.evaluate(() => document.documentElement.scrollWidth), 390);

  // The new owner can limit the former owner to the volunteer portal.
  const access = coOrganizer.locator('article').filter({ hasText: organizerEmail });
  await access.getByText('Edit responsibilities').click();
  for (const permission of ['website', 'speaker', 'sponsor', 'communications', 'operations']) {
    await access.locator('[name="' + permission + '"]').uncheck();
  }
  await access.locator('[name=volunteer]').check();
  await access.getByRole('button', { name: 'Save responsibilities' }).click();
  await coOrganizer.getByText('Committee responsibilities updated.').waitFor();
  await organizer.reload();
  await organizer.getByText('Val Volunteer', { exact: true }).waitFor();
  for (const name of ['Event website', 'Sponsors', 'Speaker proposals', 'Event years']) {
    assert.equal(await organizer.getByRole('button', { name, exact: true }).count(), 0);
  }
  await organizer.getByText('Volunteer applications and portal settings').click();
  await organizer.locator('[name="volunteer.instructions"]').fill('Your second shift starts at 10:00.');
  await organizer.getByRole('button', { name: 'Save volunteer settings' }).click();
  await organizer.getByText('Volunteer settings saved.').waitFor();
  await volunteer.goto(origin + '/organize/?city=halifax&role=volunteer');
  await volunteer.getByText('Your second shift starts at 10:00.').waitFor();

  // Schedule a closing date, hide an existing session and change the carousel order.
  await coOrganizer.reload();
  await coOrganizer.getByLabel('Show schedule').uncheck();
  const speakerWindow = coOrganizer.locator('.visibility').filter({ has: coOrganizer.locator('[name="speaker.open"]') });
  await speakerWindow.getByText('Set dates').click();
  await speakerWindow.getByLabel('Close at').fill('2020-03-01T17:00');
  const photos = coOrganizer.locator('#edit-photos');
  await photos.getByRole('button', { name: 'Add photo' }).click();
  await photos.locator('input[type=file]').setInputFiles(samplePng);
  await photos.locator('.photo-preview').waitFor();
  await photos.locator('.photo-preview').evaluate(image => image.decode());
  await photos.locator('[name="photos.0.alt"]').fill('Welcome reception');
  await photos.getByRole('button', { name: 'Add photo' }).click();
  await photos.locator('[name="photos.1.url"]').fill(origin + '/assets/city-toronto.jpg');
  await photos.locator('[name="photos.1.alt"]').fill('Toronto skyline');
  await photos.getByRole('button', { name: 'Move up' }).last().click();
  assert.equal(await coOrganizer.evaluate(() => document.documentElement.scrollWidth), 390);
  await coOrganizer.getByRole('button', { name: 'Update public site' }).click();
  await coOrganizer.getByText('City website updated.', { exact: true }).waitFor();
  await speaker.goto('https://halifax.awsday.org/');
  assert.equal(await speaker.locator('#schedule').count(), 0);
  assert.equal(await speaker.getByRole('link', { name: /submit a session/i }).count(), 0);
  assert.equal(await speaker.locator('#photo-strip img').first().getAttribute('alt'), 'Toronto skyline');
  await speaker.getByRole('button', { name: 'Next photo' }).click();
  await speaker.getByAltText('Welcome reception').waitFor();

  // Annual rollover freezes public content and keeps private records in the old edition.
  await coOrganizer.getByRole('button', { name: 'Event years' }).click();
  await coOrganizer.getByRole('button', { name: 'Review year change' }).click();
  await coOrganizer.getByRole('button', { name: 'Archive and start new year' }).click();
  await coOrganizer.getByText(/2027 archived/).waitFor();
  await coOrganizer.getByRole('button', { name: 'Volunteers', exact: true }).click();
  await coOrganizer.getByText('There are no submissions yet.').waitFor();
  await coOrganizer.getByRole('button', { name: 'Event years' }).click();
  await coOrganizer.getByRole('link', { name: 'View records' }).click();
  await coOrganizer.getByRole('button', { name: 'Volunteers', exact: true }).click();
  await coOrganizer.getByText('Val Volunteer', { exact: true }).waitFor();
  await coOrganizer.getByText('Private reason for selecting Val').waitFor();
  assert.equal(await coOrganizer.getByRole('radio', { name: 'Approved' }).count(), 0);
  assert.equal(await coOrganizer.getByRole('button', { name: 'Preview and edit decision email' }).count(), 0);
  await speaker.goto('https://halifax.awsday.org/');
  await speaker.getByText('Coming soon', { exact: true }).waitFor();
  await speaker.locator('footer a[href$="/past-events/2027/"]').click();
  await speaker.getByText('2027 archive', { exact: true }).waitFor();
  assert.equal(await speaker.getByRole('link', { name: /RSVP on Luma/i }).count(), 0);
  assert.deepEqual(errors, []);
});
