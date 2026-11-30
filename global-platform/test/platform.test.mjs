import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createService } from '../platform/service.mjs';
import { createMemoryStore } from '../platform/storage.mjs';

const origin = 'http://localhost:8080';
const adminEmail = 'admin@example.com';

function fixture() {
  const mail = [];
  const service = createService({
    store: createMemoryStore(),
    mailer: { async send(message) { mail.push(message); } },
    admins: [adminEmail],
    loginSecret: 'local-test-key-at-least-thirty-two-characters',
    secureCookies: false,
  });
  return { mail, service };
}

function browser(service) {
  let cookie;
  let response;

  async function request(path, body) {
    const headers = new Headers();
    if (cookie) headers.set('cookie', cookie);
    if (body !== undefined) {
      headers.set('content-type', 'application/json');
      headers.set('origin', origin);
    }
    response = await service.handle(new Request(`${origin}/api/${path}`, {
      headers,
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { clientIp: '127.0.0.1' });
    const received = response.headers.get('set-cookie');
    if (received) cookie = received.split(';', 1)[0];
    return { status: response.status, ...await response.json() };
  }

  return {
    request,
    get response() { return response; },
    async ok(path, body) {
      const result = await request(path, body);
      assert.ok(result.status >= 200 && result.status < 300, `${path}: ${JSON.stringify(result)}`);
      return result.data;
    },
    async denied(path, body) {
      const result = await request(path, body);
      assert.ok(result.status >= 400 && result.status < 500, `${path}: ${JSON.stringify(result)}`);
      return result;
    },
  };
}

async function login(browser, mail, email) {
  await browser.ok('login', { email });
  const message = mail.findLast(item => item.to === email);
  assert.ok(message, `Login instructions sent to ${email}`);
  const code = message.body.match(/\b\d{8}\b/)?.[0];
  assert.ok(code, 'Login message has an eight-digit one-time code');
  await browser.ok('verify', { email, code });
  assert.match(browser.response.headers.get('set-cookie'), /;\s*HttpOnly(?:;|$)/i);
  assert.match(browser.response.headers.get('set-cookie'), /;\s*SameSite=(?:Lax|Strict)(?:;|$)/i);
  return code;
}

async function onboard(service, mail, admin, slug) {
  const organizer = browser(service);
  await login(organizer, mail, `${slug}-organizer@example.com`);
  const name = slug.charAt(0).toUpperCase() + slug.slice(1);
  const request = { slug, name, country: 'Canada', details: 'A local AWS User Group.' };
  await organizer.ok('city-request', request);
  await organizer.denied('approve-city', { slug });
  await admin.ok('approve-city', { slug });
  await organizer.ok(`workspace?slug=${slug}`);
  return organizer;
}

function draftEvent(published = false) {
  return {
    published,
    title: 'AWS Community Day Halifax',
    summary: 'Learn cloud engineering from your local community.',
    startDate: '2027-06-12',
    endDate: '2027-06-12',
    timezone: 'America/Halifax',
    venue: 'Harbour Conference Centre',
    address: '1 Harbour Road, Halifax',
    mapUrl: 'https://maps.google.com/?q=Halifax',
    rsvpUrl: 'https://luma.com/halifax-community-day',
    schedule: [{ date: '2027-06-12', start: '09:30', end: '10:00', title: 'Cloud engineering keynote', track: 'Main', speaker: 'Avery Organizer' }],
    speakers: [{ name: 'Avery Organizer', title: 'Cloud Architect', bio: 'Local community organizer' }],
    sponsors: [{ name: 'Harbour Computing', tier: 'Gold', url: 'https://example.com' }],
    applicationOpen: { volunteer: true, sponsor: true, speaker: true },
    roleInfo: {
      volunteer: { instructions: 'Meet at the west door at 08:00.', chatUrl: 'https://chat.whatsapp.com/organizer-invite' },
      sponsor: { instructions: 'Sponsor setup starts at 07:30.' },
      speaker: { instructions: 'Please upload your final slides one week before the event.' },
    },
  };
}

test('one-time-code sign-in creates an HTTP-only session that logs out', async () => {
  const { service, mail } = fixture();
  const organizer = browser(service);
  const email = 'organizer@example.com';
  await organizer.denied('city-request', { slug: 'halifax', name: 'Halifax', country: 'Canada' });
  const code = await login(organizer, mail, email);
  assert.match(JSON.stringify(await organizer.ok('me')), /organizer@example\.com/);
  await organizer.denied('verify', { email, code });
  await organizer.ok('logout', {});
  await organizer.denied('city-request', { slug: 'halifax', name: 'Halifax', country: 'Canada' });
});

test('organizers submit city requests, then control draft and public city content after approval', async () => {
  const { service, mail } = fixture();
  const admin = browser(service);
  const publicVisitor = browser(service);
  await login(admin, mail, adminEmail);
  const halifax = await onboard(service, mail, admin, 'halifax');
  const quebec = await onboard(service, mail, admin, 'quebec');

  await halifax.ok('event', { slug: 'halifax', event: draftEvent() });
  await publicVisitor.denied('city?slug=halifax');
  await quebec.denied('event', { slug: 'halifax', event: draftEvent(true) });
  await halifax.ok('event', { slug: 'halifax', event: draftEvent(true) });

  const event = await publicVisitor.ok('city?slug=halifax');
  const data = JSON.stringify(event);
  for (const value of [
    'AWS Community Day Halifax', 'Harbour Conference Centre',
    'maps.google.com', 'luma.com/halifax-community-day', 'Cloud engineering keynote',
    'Avery Organizer', 'Harbour Computing',
  ]) assert.ok(data.includes(value), `${value} is present on the public event`);
  assert.doesNotMatch(data, /chat\.whatsapp\.com|Please upload your final slides|halifax-organizer@example\.com/);
  assert.match(JSON.stringify(await publicVisitor.ok('cities')), /halifax/);

  await halifax.ok('event', { slug: 'halifax', event: { ...draftEvent(true), rsvpUrl: 'https://www.meetup.com/halifax-aws/events/123/' } });
  assert.match(JSON.stringify(await publicVisitor.ok('city?slug=halifax')), /meetup\.com\/halifax-aws/);
  await halifax.ok('event', { slug: 'halifax', event: draftEvent() });
  await publicVisitor.denied('city?slug=halifax');
});

test('a city owner can add and remove a co-organizer without transferring ownership', async () => {
  const { service, mail } = fixture();
  const admin = browser(service);
  await login(admin, mail, adminEmail);
  const organizer = await onboard(service, mail, admin, 'halifax');
  const colleague = browser(service);
  const email = 'colleague@example.com';
  await login(colleague, mail, email);

  await colleague.denied('event', { slug: 'halifax', event: draftEvent(true) });
  await organizer.ok('team', { slug: 'halifax', email, action: 'add' });
  assert.match(JSON.stringify(await colleague.ok('me')), /halifax/);
  const workspace = await colleague.ok('workspace?slug=halifax');
  assert.equal(workspace.organizer, true);
  assert.equal(workspace.owner, false);
  assert.ok(workspace.team.some(member => member.role === 'organizer' && member.email === email));
  await colleague.ok('event', { slug: 'halifax', event: draftEvent(true) });
  await colleague.denied('team', { slug: 'halifax', email: 'stranger@example.com', action: 'add' });

  await organizer.ok('team', { slug: 'halifax', email, action: 'remove' });
  await colleague.denied('event', { slug: 'halifax', event: draftEvent() });
  assert.match(JSON.stringify(await colleague.ok('city?slug=halifax')), /AWS Community Day Halifax/);
});

test('volunteers, sponsors and speakers apply, see approval details, and receive role updates', async () => {
  const { service, mail } = fixture();
  const admin = browser(service);
  await login(admin, mail, adminEmail);
  const organizer = await onboard(service, mail, admin, 'halifax');
  await organizer.ok('event', { slug: 'halifax', event: draftEvent(true) });

  const roles = [
    { role: 'volunteer', instruction: 'Meet at the west door', name: 'Val Volunteer' },
    { role: 'sponsor', instruction: 'Sponsor setup starts', name: 'Sam Sponsor', title: 'Harbour Computing' },
    { role: 'speaker', instruction: 'Please upload your final slides', name: 'Sid Speaker', title: 'Building an approachable landing zone', track: 'Main' },
  ];

  for (const { role, instruction, name, title, track } of roles) {
    const applicant = browser(service);
    const email = `${role}@example.com`;
    await login(applicant, mail, email);
    const result = await applicant.ok('apply', { slug: 'halifax', role, name, details: `Details for ${name}`, title, track });
    const id = result.id ?? result.application?.id;
    assert.ok(id, `The ${role} application has an ID`);
    const pending = JSON.stringify(await applicant.ok('workspace?slug=halifax'));
    assert.ok(pending.includes('submitted'), `The ${role} sees submitted status`);
    assert.ok(!pending.includes(instruction), `${role} logistics stay private before approval`);
    await applicant.denied('review', { slug: 'halifax', id, status: 'approved' });

    if (role === 'speaker') {
      await organizer.ok('review', { slug: 'halifax', id, status: 'shortlisted', score: 4, notes: 'Private reviewer note' });
      const shortlisted = JSON.stringify(await applicant.ok('workspace?slug=halifax'));
      assert.match(shortlisted, /shortlisted/);
      assert.doesNotMatch(shortlisted, /Private reviewer note/);
    }

    await organizer.ok('review', { slug: 'halifax', id, status: 'approved' });
    const approved = JSON.stringify(await applicant.ok('workspace?slug=halifax'));
    assert.match(approved, /approved/);
    assert.ok(approved.includes(instruction), `${role} sees role logistics after approval`);
    assert.doesNotMatch(approved, /Private reviewer note/);
    if (role === 'volunteer') assert.match(approved, /chat\.whatsapp\.com\/organizer-invite/);
    else assert.doesNotMatch(approved, /chat\.whatsapp\.com\/organizer-invite/);

    const mailBefore = mail.length;
    await organizer.ok('announcement', { slug: 'halifax', role, subject: 'Event day update', body: `New information for ${role}s.`, email: true });
    assert.deepEqual(mail.slice(mailBefore).map(item => item.to), [email]);
    const updates = JSON.stringify(await applicant.ok('workspace?slug=halifax'));
    assert.match(updates, /Event day update/);
    assert.ok(updates.includes(`New information for ${role}s.`));
  }

  const applications = JSON.stringify(await organizer.ok('workspace?slug=halifax'));
  for (const { name } of roles) assert.ok(applications.includes(name));
  assert.match(applications, /Building an approachable landing zone/);
  assert.match(applications, /Private reviewer note/);
});
