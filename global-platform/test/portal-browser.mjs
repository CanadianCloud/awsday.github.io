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
  const review = organizer.locator('form').filter({ has: organizer.locator('select[name=status]') }).first();
  await review.locator('select[name=status]').selectOption('approved');
  await review.getByRole('button', { name: /save|update/i }).click();
  await organizer.getByText('Approved', { exact: true }).first().waitFor();

  await volunteer.reload();
  await volunteer.getByText('Meet at the west door at 08:00.').waitFor();
  assert.equal(await volunteer.locator('a[href="https://chat.whatsapp.com/halifax"]').count(), 1);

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

  await speaker.goto('https://halifax.awsday.org/');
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
  await organizer.getByRole('button', { name: 'Add to schedule' }).click();
  assert.equal(await organizer.locator('[name="schedule.0.title"]').inputValue(), 'Getting started with cloud engineering');
  assert.equal(await organizer.locator('[name="schedule.0.speaker"]').inputValue(), 'Alex Speaker');
  await organizer.locator('[name="schedule.0.start"]').fill('09:00');
  await organizer.locator('[name="schedule.0.end"]').fill('09:30');
  await organizer.getByRole('button', { name: 'Update public site' }).click();
  await organizer.getByText('City website updated.', { exact: true }).waitFor();

  await speaker.reload();
  await speaker.getByText('Approved', { exact: true }).waitFor();
  assert.equal(await speaker.getByText('Private reviewer feedback.').count(), 0);
  await speaker.goto('https://halifax.awsday.org/');
  await speaker.getByRole('heading', { name: 'Getting started with cloud engineering' }).waitFor();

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
  for (const permission of ['website', 'speaker', 'sponsor', 'communications']) {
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
  await photos.locator('input[type=file]').setInputFiles({
    name: 'sample.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  });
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
  assert.equal(await coOrganizer.getByRole('button', { name: 'Save review' }).count(), 0);
  await speaker.goto('https://halifax.awsday.org/');
  await speaker.getByText('Coming soon', { exact: true }).waitFor();
  await speaker.locator('footer a[href$="/past-events/2027/"]').click();
  await speaker.getByText('2027 archive', { exact: true }).waitFor();
  assert.equal(await speaker.getByRole('link', { name: /RSVP on Luma/i }).count(), 0);
  assert.deepEqual(errors, []);
});
