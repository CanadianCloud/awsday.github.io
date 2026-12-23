import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleInvocation } from '../platform/lambda.mjs';
import { hash } from '../platform/auth.mjs';
import { createService } from '../platform/service.mjs';
import { TransactionInProgress, createMemoryStore } from '../platform/storage.mjs';

const origin = 'http://localhost:8080';
const adminEmail = 'admin@example.com';
const reviewEmail = 'reviewer@example.com';
const masterAdminEmail = 'master@example.com';

function fixture({ send = async () => {}, now } = {}) {
  const mail = [];
  const store = createMemoryStore();
  const service = createService({
    store, now,
    mailer: { async send(message) { await send(message); mail.push(message); } },
    admins: [adminEmail],
    reviewEmail,
    masterAdminEmail,
    loginSecret: 'local-test-key-at-least-thirty-two-characters',
    secureCookies: false,
  });
  return { mail, service, store };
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
  const message = mail.findLast(item => item.to === email && item.subject.includes('sign-in code'));
  assert.ok(message, `Login instructions sent to ${email}`);
  const code = message.body.match(/\b\d{8}\b/)?.[0];
  assert.ok(code, 'Login message has an eight-digit one-time code');
  await browser.ok('verify', { email, code });
  assert.match(browser.response.headers.get('set-cookie'), /;\s*HttpOnly(?:;|$)/i);
  assert.match(browser.response.headers.get('set-cookie'), /;\s*SameSite=(?:Lax|Strict)(?:;|$)/i);
  return code;
}

function cityRequest(slug) {
  return {
    slug,
    name: slug.charAt(0).toUpperCase() + slug.slice(1),
    country: 'Canada',
    groupUrl: `https://www.meetup.com/${slug}-aws/`,
    leadershipNotes: 'I am listed as the lead organizer on the group profile.',
  };
}

async function onboard(service, mail, admin, slug) {
  const organizer = browser(service);
  await login(organizer, mail, `${slug}-organizer@example.com`);
  await organizer.ok('city-request', cityRequest(slug));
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
  assert.equal((await organizer.denied('city-request', cityRequest('halifax'))).status, 401);
  const code = await login(organizer, mail, email);
  assert.match(JSON.stringify(await organizer.ok('me')), /organizer@example\.com/);
  await organizer.denied('verify', { email, code });
  await organizer.ok('logout', {});
  assert.equal((await organizer.denied('city-request', cityRequest('halifax'))).status, 401);
});

test('a city request requires separate leadership proof and emails it to the reviewer for a decision', async () => {
  const { service, mail } = fixture();
  const email = 'applicant@example.com';
  const applicant = browser(service);
  const reviewer = browser(service);
  const publicVisitor = browser(service);
  await login(applicant, mail, email);
  const request = cityRequest('halifax');

  for (const invalid of [
    { ...request, groupUrl: undefined, details: request.groupUrl },
    { ...request, groupUrl: 'javascript:alert(1)' },
    { ...request, groupUrl: 'http://www.meetup.com/halifax-aws/' },
    { ...request, groupUrl: 'https://organizer:password@www.meetup.com/halifax-aws/' },
    { ...request, groupUrl: 'www.meetup.com/halifax-aws/' },
    { ...request, leadershipNotes: '   ' },
  ]) {
    assert.equal((await applicant.denied('city-request', invalid)).status, 400);
  }
  assert.equal(mail.filter(message => message.to === reviewEmail).length, 0);

  const pending = await applicant.ok('city-request', request);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.groupUrl, request.groupUrl);
  assert.equal(pending.leadershipNotes, request.leadershipNotes);
  assert.equal((await applicant.ok('me')).requests[0].status, 'pending');
  assert.deepEqual(await publicVisitor.ok('cities'), []);
  await publicVisitor.denied('city?slug=halifax');
  await applicant.denied('workspace?slug=halifax');
  await applicant.denied('approve-city', { slug: request.slug });
  await applicant.denied('admin');

  await applicant.ok('city-request', request);
  const notifications = mail.filter(message => message.to === reviewEmail);
  assert.equal(notifications.length, 1);
  for (const expected of [
    request.name, request.country, `${request.slug}.awsday.org`, email, request.groupUrl,
    request.leadershipNotes, `https://awsday.org/organize/?review=${request.slug}`,
  ]) assert.ok(notifications[0].body.includes(expected), `Review email includes ${expected}`);

  await login(reviewer, mail, reviewEmail);
  const { requests } = await reviewer.ok('admin');
  assert.equal(requests[0].email, email);
  assert.equal(requests[0].groupUrl, request.groupUrl);
  assert.equal(requests[0].leadershipNotes, request.leadershipNotes);
  assert.equal((await reviewer.ok('decline-city', { slug: request.slug })).status, 'declined');
  assert.equal((await applicant.ok('me')).requests[0].status, 'declined');
  await applicant.denied('workspace?slug=halifax');
});

test('a failed review notification leaves the request pending and can be retried', async () => {
  let attempts = 0;
  const { service, mail } = fixture({
    async send(message) {
      if (message.to === reviewEmail && ++attempts === 1) throw new Error('Test mail service unavailable');
    },
  });
  const applicant = browser(service);
  await login(applicant, mail, 'applicant@example.com');
  const request = { ...cityRequest('halifax'), groupUrl: 'https://lu.ma/halifax-aws' };
  assert.equal((await applicant.ok('city-request', request)).status, 'pending');
  assert.equal((await applicant.ok('me')).requests[0].status, 'pending');
  assert.equal(mail.filter(message => message.to === reviewEmail).length, 0);
  await applicant.ok('city-request', request);
  await applicant.ok('city-request', request);
  assert.equal(attempts, 2);
  assert.equal(mail.filter(message => message.to === reviewEmail).length, 1);
});

test('older city requests remain available to the reviewer', async () => {
  const { service, mail, store } = fixture();
  const reviewer = browser(service);
  await store.write({
    pk: 'CITIES', sk: 'halifax', item: {
      slug: 'halifax', name: 'Halifax', country: 'Canada',
      details: 'Submission entered before the leadership proof form.',
      status: 'pending', email: 'applicant@example.com',
      createdAt: '2026-11-30T18:00:00.000Z', version: 'legacy-version',
    },
  });
  await login(reviewer, mail, reviewEmail);
  const { requests } = await reviewer.ok('admin');
  assert.equal(requests[0].details, 'Submission entered before the leadership proof form.');
  assert.equal(requests[0].groupUrl, undefined);
  assert.equal((await reviewer.ok('approve-city', { slug: 'halifax' })).status, 'approved');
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
  const publicDirectory = JSON.stringify(await publicVisitor.ok('cities'));
  assert.match(publicDirectory, /halifax/);
  for (const privateValue of [cityRequest('halifax').groupUrl, cityRequest('halifax').leadershipNotes]) {
    assert.ok(!data.includes(privateValue) && !publicDirectory.includes(privateValue), 'Leadership evidence stays private after publication.');
  }

  await halifax.ok('event', { slug: 'halifax', event: { ...draftEvent(true), rsvpUrl: 'https://www.meetup.com/halifax-aws/events/123/' } });
  assert.match(JSON.stringify(await publicVisitor.ok('city?slug=halifax')), /meetup\.com\/halifax-aws/);
  await halifax.ok('event', { slug: 'halifax', event: draftEvent() });
  await publicVisitor.denied('city?slug=halifax');
});

test('public approval, duplicate checks, failed welcome retry and a draft use one city address', async () => {
  let failing = true;
  const { service, mail } = fixture({ send: async message => {
    if (failing && message.subject.includes('site is ready')) throw new Error('simulated mail failure');
  } });
  const admin = browser(service), owner = browser(service), other = browser(service);
  await login(admin, mail, masterAdminEmail);
  await login(owner, mail, 'team@example.com');
  await login(other, mail, 'other@example.com');
  const slug = 'halifax';
  const request = cityRequest(slug);
  await owner.denied('city-request', { ...request, groupUrl: 'https://halifax.awsday.org/' });
  await owner.ok('city-request', request);
  assert.equal((await other.denied('city-request', request)).status, 409);
  assert.equal(await service.getPublicEvent(slug), null);
  const approval = await admin.ok('approve-city', { slug });
  assert.equal(approval.ownerNotificationStatus, 'failed');
  assert.equal((await other.denied('city-request', request)).status, 409);
  assert.equal((await admin.ok('admin')).requests[0].ownerNotificationStatus, 'failed');
  assert.equal((await owner.ok('workspace?slug=halifax')).owner, true);
  assert.equal((await service.getPublicEvent(slug)).event.comingSoon, true);
  await owner.ok('event', { slug, event: draftEvent() });
  assert.doesNotMatch(JSON.stringify(await service.getPublicEvent(slug)), /Harbour|Avery|example.com/);
  failing = false;
  await Promise.all([admin.ok('approve-city', { slug }), admin.ok('approve-city', { slug })]);
  const sent = mail.filter(m => m.subject.includes('site is ready'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'team@example.com');
  assert.ok(sent[0].body.includes('https://awsday.org/organize/?city=halifax'));
});

test('a scheduled deadline closes the server form and a frozen archive cannot reopen', async () => {
  let now = new Date('2027-03-01T19:59:58Z');
  const { service, mail } = fixture({ now: () => now });
  const admin = browser(service), applicant = browser(service);
  await login(admin, mail, masterAdminEmail);
  await login(applicant, mail, 'applicant@example.com');
  const slug = 'halifax';
  const owner = await onboard(service, mail, admin, slug);
  const event = draftEvent(true);
  event.sections = { speaker: { until: '2027-03-01T16:00' }, schedule: { from: '2027-04-01T16:00' } };
  await owner.ok('event', {slug, event});
  assert.equal((await service.getPublicEvent(slug)).event.applicationOpen.speaker, true);
  now = new Date('2027-03-01T20:00:00Z');
  const request = {slug, name:'Person', title:'First', details:'A talk', role:'speaker'};
  assert.equal((await applicant.denied('apply', request)).status, 409);
  assert.equal((await applicant.ok('workspace?slug=halifax')).event.applicationOpen.speaker, false);
  await applicant.ok('apply', { ...request, role: 'volunteer' });
  const before = await owner.ok('workspace?slug=halifax');
  await owner.denied('event', {slug, event:{...event, startDate:'2026-03-01'}});
  await owner.denied('edition', {slug, year:'2027', nextYear:'2028', revision:'stale'});
  await owner.ok('edition', {slug, year:'2027', nextYear:'2028', revision:before.revision});
  await owner.denied('event', {slug, event});
  const next = await owner.ok('workspace?slug=halifax');
  assert.equal(next.year,'2028');
  assert.deepEqual(next.applications, []);
  assert.equal((await owner.ok('workspace?slug=halifax&year=2027')).applications.length,1);
  await applicant.denied('workspace?slug=halifax&year=2027');
  now = new Date('2028-05-05T20:00:00Z');
  const archive = await applicant.ok('city?slug=halifax&year=2027');
  assert.equal(archive.event.rsvpUrl, '');
  assert.deepEqual(archive.event.schedule, []);
  assert.ok(!Object.values(archive.event.applicationOpen).some(Boolean));
  assert.doesNotMatch(JSON.stringify(archive),/applicant@example|roleInfo|whatsapp/);
  await owner.ok('event', { slug, edition: '2028', revision: null, event: {
    published:true, title:'Next year', applicationOpen:{volunteer:true},
  } });
  await applicant.ok('apply', { ...request, role:'volunteer', edition:'2028' });
  assert.equal((await owner.ok('workspace?slug=halifax')).applications.length, 1);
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

test('the verified Master Admin can work across cities while reviewers have only their own memberships', async () => {
  const { service, mail } = fixture();
  const master = browser(service);
  const reviewer = browser(service);
  const applicant = browser(service);
  await login(master, mail, masterAdminEmail);
  await login(reviewer, mail, reviewEmail);
  await login(applicant, mail, 'applicant@example.com');
  await applicant.ok('city-request', cityRequest('halifax'));
  assert.equal((await master.ok('admin')).requests[0].status, 'pending');
  await master.ok('approve-city', { slug: 'halifax' });
  await onboard(service, mail, reviewer, 'calgary');

  const profile = await master.ok('me');
  assert.equal(profile.masterAdmin, true);
  assert.equal(profile.admin, true);
  assert.deepEqual(profile.cities.map(city => city.slug).sort(), ['calgary', 'halifax']);
  assert.ok(profile.cities.every(city => city.organizer && !city.owner));
  assert.equal((await reviewer.ok('me')).masterAdmin, false);
  assert.deepEqual((await reviewer.ok('me')).cities, []);
  await reviewer.denied('workspace?slug=calgary');
  await reviewer.denied('event', { slug: 'halifax', event: draftEvent(), masterAdmin: true });
  await reviewer.denied('team', { slug: 'halifax', action: 'add', email: reviewEmail, masterAdmin: true });

  const workspace = await master.ok('workspace?slug=halifax');
  assert.equal(workspace.masterAdmin, true);
  assert.equal(workspace.owner, false);
  assert.equal(workspace.canManageTeam, true);
  assert.deepEqual(workspace.team, [{ email: 'applicant@example.com', role: 'owner' }]);
  await master.ok('event', { slug: 'halifax', event: draftEvent(true) });
  const volunteer = await reviewer.ok('apply', { slug: 'halifax', role: 'volunteer', name: 'Reviewer' });
  const review = { slug: 'halifax', id: volunteer.id, status: 'approved', notes: 'Private' };
  await applicant.ok('review', review);
  assert.equal((await master.ok('workspace?slug=halifax')).applications[0].notes, undefined);
  assert.equal((await master.denied('review', review)).status, 403);
  const decision = await master.ok('review', { ...review, notes: undefined });
  assert.equal(decision.notes, undefined);
  const update = await master.ok('participant', {
    slug: 'halifax', id: volunteer.id, version: decision.version, action: 'clearAssignment',
  });
  assert.equal(update.notes, undefined);
  assert.equal((await applicant.ok('workspace?slug=halifax')).applications[0].notes, 'Private');
  await applicant.ok('team', { slug: 'halifax', action: 'add', email: masterAdminEmail, permissions: ['volunteer'] });
  assert.equal((await master.ok('workspace?slug=halifax')).applications[0].notes, 'Private');
  assert.equal((await master.ok('review', review)).notes, 'Private');
  assert.equal((await reviewer.ok('workspace?slug=halifax')).applications[0].notes, undefined);
  await master.ok('team', { slug: 'calgary', action: 'add', email: reviewEmail });
  await master.ok('team', {
    slug: 'calgary', action: 'transfer', email: reviewEmail,
    ownershipVersion: (await master.ok('workspace?slug=calgary')).ownershipVersion,
  });
  assert.equal((await reviewer.ok('workspace?slug=calgary')).owner, true);
  assert.equal((await master.ok('workspace?slug=calgary')).owner, false);
});

test('ownership transfers only to an existing city Co-organizer, keeping the original application private', async () => {
  const { service, mail } = fixture();
  const admin = browser(service);
  const colleague = browser(service);
  const email = 'colleague@example.com';
  const outgoing = 'halifax-organizer@example.com';
  await login(admin, mail, adminEmail);
  const owner = await onboard(service, mail, admin, 'halifax');
  const other = await onboard(service, mail, admin, 'calgary');
  await login(colleague, mail, email);
  const { ownershipVersion } = await owner.ok('workspace?slug=halifax');
  assert.ok(ownershipVersion);
  const transfer = { slug: 'halifax', action: 'transfer', email, ownershipVersion };
  await other.ok('team', { slug: 'calgary', email, action: 'add' });
  await owner.denied('team', transfer);
  await owner.denied('team', { ...transfer, email: outgoing });
  await owner.ok('team', { slug: 'halifax', email, action: 'add' });
  await colleague.denied('team', transfer);
  await admin.denied('team', transfer);
  await owner.denied('team', { ...transfer, ownershipVersion: undefined });
  const team = await owner.ok('team', transfer);
  assert.deepEqual(team, [{ email, role: 'owner' }, { email: outgoing, role: 'organizer' }]);
  assert.deepEqual(await owner.ok('team', transfer), team);
  const previous = await owner.ok('workspace?slug=halifax');
  assert.equal(previous.organizer, true);
  assert.equal(previous.owner, false);
  assert.equal(previous.canManageTeam, false);
  assert.equal(previous.ownershipVersion, undefined);
  const current = await colleague.ok('workspace?slug=halifax');
  assert.equal(current.owner, true);
  assert.equal(current.canManageTeam, true);
  assert.notEqual(current.ownershipVersion, ownershipVersion);
  assert.equal((await colleague.ok('workspace?slug=calgary')).owner, false);
  assert.equal((await colleague.ok('me')).cities.find(city => city.slug === 'halifax').owner, true);
  assert.deepEqual((await colleague.ok('me')).requests, []);
  assert.equal((await owner.ok('me')).cities[0].owner, false);
  assert.equal((await owner.ok('me')).requests[0].status, 'approved');
  assert.equal((await admin.ok('admin')).requests.find(row => row.slug === 'halifax').email, outgoing);
  await owner.ok('event', { slug: 'halifax', event: draftEvent() });
  await owner.denied('team', { slug: 'halifax', action: 'remove', email });
  await colleague.ok('team', { slug: 'halifax', action: 'remove', email: outgoing });
  assert.deepEqual((await owner.ok('me')).cities, []);
  assert.equal((await owner.ok('me')).requests[0].status, 'approved');
  await owner.denied('workspace?slug=halifax');
  await owner.denied('team', transfer);
  await owner.denied('event', { slug: 'halifax', event: draftEvent() });
  await colleague.ok('team', { slug: 'halifax', action: 'add', email: outgoing });
  await colleague.ok('team', { ...transfer, email: outgoing, ownershipVersion: current.ownershipVersion });
  assert.equal((await owner.ok('me')).cities[0].owner, true);
  assert.equal((await owner.denied('team', transfer)).status, 409);
});

test('a competing transfer or team removal cannot create a second owner or retain stale authority', async () => {
  const { service, mail, store } = fixture();
  const admin = browser(service);
  await login(admin, mail, adminEmail);
  const owner = await onboard(service, mail, admin, 'halifax');
  const slug = 'halifax';
  for (const email of ['first@example.com', 'second@example.com']) {
    await owner.ok('team', { slug, action: 'add', email });
  }
  const { ownershipVersion } = await owner.ok('workspace?slug=halifax');
  const transfer = { slug, action: 'transfer', ownershipVersion, email: 'first@example.com' };
  const write = store.write;
  let beforeCommit = async () => {
    await owner.ok('team', { slug, action: 'remove', email: transfer.email });
  };
  store.write = async (...writes) => {
    if (beforeCommit && writes.some(row => row.pk === 'CITIES')) {
      const action = beforeCommit;
      beforeCommit = null;
      await action();
    }
    return write(...writes);
  };
  assert.equal((await owner.denied('team', transfer)).status, 409);
  assert.equal((await owner.ok('workspace?slug=halifax')).owner, true);
  await owner.ok('team', { slug, action: 'add', email: transfer.email });
  beforeCommit = async () => owner.ok('team', { ...transfer, email: 'second@example.com' });
  assert.equal((await owner.denied('team', transfer)).status, 409);
  const team = (await owner.ok('workspace?slug=halifax')).team;
  assert.deepEqual(team.filter(member => member.role === 'owner'), [{ email: 'second@example.com', role: 'owner' }]);
  assert.equal(team.filter(member => member.role === 'organizer').length, 2);
  assert.equal((await owner.ok('me')).cities[0].owner, false);

  const second = browser(service);
  await login(second, mail, 'second@example.com');
  const version = (await second.ok('workspace?slug=halifax')).ownershipVersion;
  beforeCommit = async () => second.ok('team', { ...transfer, ownershipVersion: version });
  const staleEdit = await second.denied('team', { slug, action: 'add', email: 'late@example.com' });
  assert.equal(staleEdit.status, 409);
  const finalTeam = (await second.ok('workspace?slug=halifax')).team;
  assert.equal(finalTeam.find(member => member.role === 'owner').email, 'first@example.com');
  assert.ok(!finalTeam.some(member => member.email === 'late@example.com'));
});

function approvedCityEvent(changes) {
  return {
    operation: 'registerApprovedCity',
    params: {
      id: 'c179adb9-5303-4593-beeb-ed064420640e', citySlug: 'halifax', cityName: 'Halifax',
      email: 'Owner@example.com', createdAt: '2026-11-23T15:12:00.000Z', ...changes,
    },
  };
}

test('direct app approval grants one workspace and retries preserve transferred ownership', async () => {
  const { service, mail, store } = fixture();
  const slug = 'a'.repeat(63);
  const invoke = () => handleInvocation(approvedCityEvent({ citySlug: slug }), async () => service);
  const success = { data: { registered: true } };
  assert.deepEqual(await Promise.all([invoke(), invoke()]), [success, success]);
  const original = await store.get('CITIES', slug);
  assert.equal(original.ownerEmail, 'owner@example.com');
  assert.equal(original.createdAt, approvedCityEvent().params.createdAt);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, 'owner@example.com');
  assert.ok(mail[0].body.includes('https://awsday.org/organize/?city=' + slug));
  const owner = browser(service);
  const successor = browser(service);
  const master = browser(service);
  const email = 'successor@example.com';
  await login(owner, mail, 'owner@example.com');
  await login(successor, mail, email);
  await login(master, mail, masterAdminEmail);
  assert.equal((await owner.ok('me')).cities[0].owner, true);
  assert.deepEqual((await owner.ok('me')).requests, []);
  assert.equal((await master.ok('me')).cities[0].slug, slug);
  assert.deepEqual(await owner.ok('cities'), []);
  await owner.ok('team', { slug, action: 'add', email });
  const { ownershipVersion } = await owner.ok('workspace?slug=' + slug);
  await owner.ok('team', { slug, action: 'transfer', email, ownershipVersion });
  assert.deepEqual(await invoke(), success);
  assert.equal((await owner.ok('me')).cities[0].owner, false);
  assert.equal((await successor.ok('me')).cities[0].owner, true);
  await successor.ok('team', { slug, action: 'remove', email: original.email });
  const changed = await store.get('CITIES', slug);
  assert.deepEqual(await invoke(), success);
  assert.deepEqual(await store.get('CITIES', slug), changed);
  assert.deepEqual((await owner.ok('me')).cities, []);
  await owner.denied('workspace?slug=' + slug);
  assert.deepEqual((await successor.ok('workspace?slug=' + slug)).team, [{ email, role: 'owner' }]);
  await successor.ok('event', { slug, event: draftEvent(true) });
  assert.equal((await owner.ok('cities'))[0].slug, slug);
});

test('direct app approval validates the request and never overwrites another claim or team entry', async () => {
  const { service, mail, store } = fixture();
  const invoke = changes => handleInvocation(approvedCityEvent(changes), async () => service);
  for (const changes of [
    { id: '' }, { cityName: '' }, { cityName: 'Ottawa\nExample' }, { email: 'invalid' }, { createdAt: 'yesterday' },
    ...['a'.repeat(64), 'app', 'auth', 'portal', 'xn--city', 'city-', 'invalid.city'].map(citySlug => ({ citySlug })),
  ]) {
    const { error } = await invoke(changes);
    assert.equal(error.status, 400);
    assert.equal(error.code, 'invalid_input');
  }
  assert.equal((await invoke({ citySlug: 'toronto' })).error.code, 'city_conflict');
  assert.deepEqual(await store.list('CITIES'), []);
  assert.equal((await invoke({ citySlug: 'x' })).data.registered, true);
  const collision = await invoke({ id: 'other', citySlug: 'x', email: 'other@example.com' });
  assert.equal(collision.error.status, 409);
  assert.equal(collision.error.code, 'city_conflict');
  assert.deepEqual(await store.list('USER#' + hash('other@example.com')), []);
  const applicant = browser(service);
  await login(applicant, mail, 'owner@example.com');
  await applicant.ok('city-request', cityRequest('halifax'));
  assert.equal((await invoke()).error.code, 'city_conflict');
  assert.equal((await store.get('CITIES', 'halifax')).status, 'pending');
  const pk = 'USER#' + hash('owner@example.com');
  await store.write({ pk, sk: 'TEAM#ottawa', item: { role: 'organizer', slug: 'ottawa' } });
  assert.equal((await invoke({ citySlug: 'ottawa' })).error.status, 409);
  assert.equal(await store.get('CITIES', 'ottawa'), null);
  assert.equal((await store.get(pk, 'TEAM#ottawa')).role, 'organizer');
});

test('an in-flight registration does not report a definitive address conflict', async () => {
  const { service, store } = fixture();
  const write = store.write;
  const invoke = () => handleInvocation(approvedCityEvent(), async () => service);
  store.write = async () => { throw new TransactionInProgress(); };
  assert.equal((await invoke()).error.status, 503);
  store.write = write;
  assert.equal((await invoke()).data.registered, true);
});

test('HTTP and mixed Lambda envelopes cannot trigger internal city registration', async t => {
  const { service, store, mail } = fixture();
  const event = approvedCityEvent();
  const previousSecret = process.env.PLATFORM_ORIGIN_SECRET;
  process.env.PLATFORM_ORIGIN_SECRET = 'test-origin-secret-with-at-least-32-characters';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.PLATFORM_ORIGIN_SECRET;
    else process.env.PLATFORM_ORIGIN_SECRET = previousSecret;
  });
  const http = {
    rawPath: '/api/registerApprovedCity', body: JSON.stringify(event),
    requestContext: { http: { method: 'POST', sourceIp: '127.0.0.1' } },
    headers: {
      'x-awsday-host': 'awsday.org', 'x-awsday-origin': process.env.PLATFORM_ORIGIN_SECRET,
      origin: 'https://awsday.org', 'content-type': 'application/json',
    },
  };
  for (const extra of [{ ...http }, { headers: {} }, { requestContext: {} }, { other: true }]) {
    const result = await handleInvocation({ ...event, ...extra }, async () => assert.fail('No service access allowed'));
    assert.equal(result.error.status, 400);
  }
  assert.equal((await handleInvocation(http, async () => service)).statusCode, 401);
  const master = browser(service);
  await login(master, mail, masterAdminEmail);
  assert.equal((await master.denied('registerApprovedCity', event)).status, 404);
  assert.deepEqual(await store.list('CITIES'), []);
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

test('failed decision mail leaves a saved volunteer review without queuing another notification', async () => {
  const { service, store, mail } = fixture({ send: async message => {
    if (/volunteer application/i.test(message.subject)) throw new Error('Mail unavailable');
  } });
  const admin = browser(service);
  await login(admin, mail, adminEmail);
  const slug = 'halifax';
  const owner = await onboard(service, mail, admin, slug);
  await owner.ok('event', { slug, event: draftEvent(true) });
  const applicant = browser(service);
  await login(applicant, mail, 'volunteer@example.com');
  const { id, version } = await applicant.ok('apply', { slug, role: 'volunteer', name: 'Jo' });
  const result = await owner.ok('review', { slug, id, version, status: 'approved', email: true, notes: 'Private note' });
  assert.equal(result.emailSent, false);
  const view = await applicant.ok('workspace?slug=halifax');
  assert.equal(view.applications.find(row => row.id === id).status, 'approved');
  assert.doesNotMatch(JSON.stringify(view), /Private note/);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});
