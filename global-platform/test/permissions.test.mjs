import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'halifax';
const workspace = 'workspace?slug=' + slug;
const member = 'committee@example.com';
const sponsorNotice = { slug, role: 'sponsor', subject: 'Exhibit hall', body: 'Setup at 8' };
const event = {
  title: 'Halifax', startDate: '2027-05-01', timezone: 'America/Halifax', published: true,
  schedule: [{ start: '09:00', title: 'Private programme' }],
  sections: { schedule: { enabled: false }, sponsor: { until: '2027-04-01T09:00' } },
  applicationOpen: { speaker: true, sponsor: true, volunteer: true },
  roleInfo: {
    speaker: { instructions: 'Private speaker brief' },
    sponsor: { instructions: 'Private sponsor brief' },
    volunteer: { chatUrl: 'https://example.com/private-chat' },
  },
};

async function setup(permission) {
  const store = createMemoryStore();
  const mail = [];
  const service = createService({
    store, mailer: { async send(message) { mail.push(message); } },
    masterAdminEmail: 'master@example.com', loginSecret: 'permissions-test-key-at-least-32-characters',
    now: () => new Date('2027-01-01T12:00Z'),
  });
  async function signIn(email) {
    let cookie;
    async function api(path, body, expected = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    }
    await api('login', { email });
    const code = mail.findLast(item => item.to === email).body.match(/\b\d{8}\b/)[0];
    await api('verify', { email, code });
    return api;
  }
  const admin = await signIn('master@example.com');
  const owner = await signIn('owner@example.com');
  const committee = await signIn(member);
  const applicant = await signIn('attendee@example.com');
  await owner('city-request', {
    slug, name: 'Halifax', country: 'Canada',
    groupUrl: 'https://example.com/group', leadershipNotes: 'Listed as organizer',
  });
  await admin('approve-city', { slug });
  await owner('event', { slug, event });
  await owner('team', { slug, email: member, action: 'add', permissions: [permission] });
  const speaker = await applicant('apply', { slug, role: 'speaker', name: 'Sam', title: 'Logs', details: 'Speaker proposal' });
  const sponsor = await applicant('apply', { slug, role: 'sponsor', name: 'Sam', title: 'Exhibitor' });
  await owner('announcement', sponsorNotice);
  return { store, mail, owner, committee, applicant, speaker, sponsor, signIn, service };
}

test('website access edits public content without reading or overwriting portal settings and applications', async () => {
  const { owner, committee, speaker } = await setup('website');
  const view = await committee(workspace);
  assert.deepEqual(view.permissions, ['website']);
  assert.equal(view.event.schedule[0].title, 'Private programme');
  assert.deepEqual(view.event.roleInfo, {});
  assert.deepEqual(view.applications, []);
  assert.deepEqual(view.announcements, []);
  assert.equal(view.canManageTeam, false);
  assert.equal(view.github, undefined);
  const result = await committee('event', {
    slug, revision: view.revision, event: {
      ...view.event, title: 'Updated page',
      roleInfo: { volunteer: { instructions: 'Change the volunteer brief' } },
      sections: { ...view.event.sections, sponsor: { enabled: false } }, applicationOpen: {},
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /Private speaker|Private sponsor|private-chat/);
  const updated = (await owner(workspace)).event;
  assert.equal(updated.title, 'Updated page');
  assert.equal(updated.roleInfo.volunteer.chatUrl, event.roleInfo.volunteer.chatUrl);
  assert.equal(updated.roleInfo.sponsor.instructions, event.roleInfo.sponsor.instructions);
  assert.equal(updated.sections.sponsor.until, event.sections.sponsor.until);
  assert.deepEqual(updated.applicationOpen, event.applicationOpen);
  await committee('review', { slug, id: speaker.id, status: 'approved' }, 403);
  await committee('role-settings', { slug, role: 'speaker', open: false }, 403);
  await committee('announcement', sponsorNotice, 403);
  await committee('team', { slug, action: 'permissions', email: member, permissions: ['speaker'] }, 403);
});

test('speaker lead can close the call, review and send updates only to their group', async () => {
  const { owner, committee, applicant, speaker, sponsor } = await setup('speaker');
  const view = await committee(workspace);
  assert.deepEqual(view.applications.map(item => item.id), [speaker.id]);
  assert.deepEqual(Object.keys(view.event.roleInfo), ['speaker']);
  assert.deepEqual(Object.keys(view.event.sections), ['speaker']);
  assert.deepEqual(view.announcements, []);
  assert.doesNotMatch(JSON.stringify(view), /Private programme|Private sponsor|private-chat|Exhibitor/);
  const saved = await committee('role-settings', {
    slug, role: 'speaker', open: false, revision: view.revision,
    section: { enabled: false }, roleInfo: { instructions: 'New speaker instructions' },
  });
  assert.deepEqual(saved, { saved: true });
  const edited = (await owner(workspace)).event;
  assert.equal(edited.applicationOpen.speaker, false);
  assert.equal(edited.roleInfo.speaker.instructions, 'New speaker instructions');
  assert.equal(edited.applicationOpen.sponsor, true);
  assert.equal(edited.schedule[0].title, 'Private programme');
  await committee('review', { slug, id: speaker.id, status: 'approved', notes: 'Review panel only', score: 4 });
  await committee('announcement', { ...sponsorNotice, role: 'speaker' });
  const participant = await applicant(workspace);
  assert.equal(participant.event.roleInfo.speaker.instructions, 'New speaker instructions');
  assert.doesNotMatch(JSON.stringify(participant), /Review panel only|Private sponsor/);
  await committee('review', { slug, role: 'speaker', id: sponsor.id, status: 'approved' }, 403);
  await committee('announcement', sponsorNotice, 403);
  await committee('role-settings', { slug, role: 'volunteer', open: true }, 403);
  await committee('event', { slug, event }, 403);
});

test('communications access sends updates without access to submissions, private settings or decisions', async () => {
  const { owner, committee, mail, sponsor } = await setup('communications');
  await owner('review', { slug, id: sponsor.id, status: 'approved' });
  const view = await committee(workspace);
  assert.equal(view.announcements[0].body, sponsorNotice.body);
  assert.deepEqual(view.applications, []);
  assert.deepEqual(view.event.roleInfo, {});
  assert.doesNotMatch(JSON.stringify(view), /attendee@example|Private programme|private-chat/);
  const before = mail.length;
  await committee('announcement', { ...sponsorNotice, email: true });
  assert.deepEqual(mail.slice(before).map(item => item.to), ['attendee@example.com']);
  await committee('announcement', { ...sponsorNotice, role: 'volunteer' });
  await committee('event', { slug, event }, 403);
  await committee('review', { slug, id: sponsor.id, status: 'declined' }, 403);
  await committee('role-settings', { slug, role: 'sponsor', open: false }, 403);
});

// Inject a competing, authorized transaction after the service reads its guards.
function beforeCommit(store, prefix, change) {
  const write = store.write;
  store.write = async (...operations) => {
    if (operations.some(op => op.item && op.sk.startsWith(prefix))) {
      store.write = write;
      await change();
    }
    return write(...operations);
  };
}

test('removing a lead during review cancels the decision and prevents subsequent changes', async () => {
  const { owner, store, committee, mail, speaker } = await setup('speaker');
  const before = mail.length;
  beforeCommit(store, 'APPLICATION#', () => owner('team', { slug, email: member, action: 'remove' }));
  const decision = { slug, id: speaker.id, status: 'approved', email: true };
  await committee('review', decision, 409);
  await committee('review', decision, 403);
  assert.equal(mail.length, before);
  assert.equal((await owner(workspace)).applications.find(item => item.id === speaker.id).status, 'submitted');
  assert.equal((await committee(workspace)).organizer, false);
});

test('a submission cannot commit across a rollover or carry a stale edition into the new year', async () => {
  const { owner, store, applicant, committee } = await setup('volunteer');
  const { revision, edition } = await owner(workspace);
  const rollover = { slug, edition, revision, year: '2027', nextYear: '2028' };
  await committee('edition', rollover, 403);
  beforeCommit(store, 'APPLICATION#', () => owner('edition', rollover));
  const application = { slug, edition, role: 'volunteer', name: 'Sam' };
  await applicant('apply', application, 409);
  const fresh = await owner(workspace);
  assert.equal(fresh.edition, '2028');
  assert.deepEqual(fresh.applications, []);
  const archive = workspace + '&year=2027';
  assert.equal((await owner(archive)).applications.length, 2);
  await committee(archive, undefined, 403);
  await owner('event', {
    slug, edition: fresh.edition, revision: fresh.revision,
    event: { ...event, startDate: '2028-05-01' },
  });
  await applicant('apply', application, 409);
  await applicant('apply', { ...application, edition: fresh.edition });
  assert.equal((await owner(workspace)).applications.length, 1);
  assert.equal((await owner(archive)).applications.length, 2);
});

test('application conversations have two sides, hide contact details and stay isolated across editions', async () => {
  const { owner, committee, applicant, speaker, sponsor, signIn, mail, store } = await setup('speaker');
  const other = await signIn('other@example.com');
  const link = 'thread?' + new URLSearchParams({ slug, id: speaker.id });
  const body = { slug, id: speaker.id, message: 'My private question', notify: true };
  const before = mail.length;
  await applicant('message', body);
  assert.equal(mail.length, before);
  await other(link, undefined, 403);
  await other('message', body, 403);
  await committee('message', { ...body, id: sponsor.id }, 403);
  await committee('message', { ...body, message: 'A private reply' });
  assert.equal(mail.length, before, 'Even an old notify flag cannot bypass daily notifications');
  const pending = await store.list('PORTAL_DIGEST_PENDING');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, speaker.id);
  assert.doesNotMatch(JSON.stringify(pending), /private reply|private question|attendee@example/);
  const thread = await applicant(link);
  assert.deepEqual(thread.messages.map(row => row.message), [body.message, 'A private reply']);
  assert.doesNotMatch(JSON.stringify(thread), /committee@example/);
  assert.equal((await owner(link)).messages.at(-1).email, member);
  const dashboard = await applicant(workspace);
  assert.equal(dashboard.applications.find(row => row.id === speaker.id).conversation.count, 2);
  assert.doesNotMatch(JSON.stringify(dashboard), /My private question|A private reply/);
  const { revision } = await owner(workspace);
  await owner('edition', { slug, year: '2027', nextYear: '2028', revision });
  await applicant(link, undefined, 409);
  await applicant('message', body, 409);
  await committee(link + '&year=2027', undefined, 403);
  assert.equal((await owner(link + '&year=2027')).messages.length, 2);
  await owner('event', { slug, edition: '2028', revision: null, event: { ...event, startDate: '2028-05-01' } });
  const current = await applicant('apply', { slug, edition: '2028', role: 'speaker', name: 'Sam', title: 'Logs', details: 'New' });
  assert.equal(current.id, speaker.id);
  assert.deepEqual((await applicant(link + '&edition=2028')).messages, []);
});

test('a revoked committee member cannot send a pending private message or trigger its email', async () => {
  const { owner, committee, speaker, mail, store } = await setup('speaker');
  const before = mail.length;
  beforeCommit(store, 'THREAD#', () => owner('team', { slug, email: member, action: 'remove' }));
  await committee('message', { slug, id: speaker.id, message: 'Hello!', notify: true }, 409);
  assert.equal(mail.length, before);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
  const path = 'thread?' + new URLSearchParams({ slug, id: speaker.id });
  assert.deepEqual((await owner(path)).messages, []);
  await committee(path, undefined, 403);
});

test('a conversation longer than one page can be read in order without duplicate messages', async () => {
  const { committee, speaker, applicant } = await setup('speaker');
  const path = 'thread?' + new URLSearchParams({ slug, id: speaker.id });
  for (let index = 0; index < 43; index++) {
    await committee('message', { slug, id: speaker.id, message: 'Message ' + index });
  }
  const latest = await applicant(path);
  assert.equal(latest.messages.length, 40);
  const older = await applicant(path + '&before=' + latest.before);
  assert.equal(older.before, null);
  assert.deepEqual([...older.messages, ...latest.messages].map(m => m.message),
    Array.from({ length: 43 }, (_, i) => 'Message ' + i));
});

test('approved participants upload private previews and withdrawal removes the public photo and group access', async () => {
  const { owner, committee, speaker, sponsor, applicant, service, mail } = await setup('speaker');
  const data = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 1, 2, 3, 4, 5, 255, 217]).toString('base64');
  const upload = { slug, id: speaker.id, data };
  await applicant('photo', upload, 403);
  const accepted = await owner('review', { slug, id: speaker.id, status: 'approved' });
  const { url } = await applicant('photo', upload);
  const id = url.split('/').at(-1).slice(0, -4);
  assert.equal(await service.getPhoto(slug, id), null);
  await committee('photo', upload, 403);
  await applicant('photo', { ...upload, id: sponsor.id }, 403);
  const confirm = { slug, id: speaker.id, action: 'confirmSpeaker', name: 'Sam', bio: 'Biography', consent: true, photoUrl: url };
  const confirmed = await applicant('participant', { ...confirm, version: accepted.version });
  assert.equal((await service.getPhoto(slug, id)).length, 10);
  await applicant('participant', { slug, id: speaker.id, action: 'withdrawSpeaker', confirm: true, version: confirmed.version });
  assert.equal(await service.getPhoto(slug, id), null);
  const before = mail.length;
  await committee('announcement', { ...sponsorNotice, email: true, role: 'speaker' });
  assert.equal(mail.length, before);
  assert.doesNotMatch(JSON.stringify(await applicant(workspace)), /Private speaker brief|Exhibit hall/);
});

test('volunteer decisions are silent by default and only the volunteer team can share review notes', async () => {
  const { owner, committee, applicant, store, mail, signIn } = await setup('volunteer');
  const other = await signIn('other@example.com');
  await owner('team', { slug, action: 'add', email: 'other@example.com', permissions: ['communications'] });
  const { id, version } = await applicant('apply', { slug, role: 'volunteer', name: 'Kiran' });
  const decision = { slug, id, version, status: 'approved', notes: 'Private review reason', email: false,
    decisionEmail: { status: 'approved', subject: 'Not for delivery', body: 'Unused draft' } };
  const before = mail.length;
  await other('review', decision, 403);
  await applicant('review', decision, 403);
  for (const status of ['submitted', 'shortlisted', 'waitlisted', 'rejected', '']) {
    await committee('review', { ...decision, status }, 400);
  }
  const saved = await committee('review', decision);
  assert.equal(saved.status, 'approved');
  assert.equal(saved.notes, decision.notes);
  assert.equal(saved.emailSent, undefined);
  for (const reviewer of [owner, committee]) {
    assert.equal((await reviewer(workspace)).applications.find(row => row.id === id).notes, decision.notes);
  }
  for (const viewer of [other, applicant]) {
    assert.doesNotMatch(JSON.stringify(await viewer(workspace)), /Private review reason|Unused draft/);
  }
  await owner('team', { slug, action: 'add', email: 'attendee@example.com', permissions: ['volunteer'] });
  assert.doesNotMatch(JSON.stringify(await applicant(workspace)), /Private review reason/);
  await applicant('review', { ...decision, version: saved.version }, 403);
  assert.doesNotMatch(JSON.stringify(await store.get('CITY#halifax', 'APPLICATION#' + id)), /Unused draft|decisionEmail/);
  assert.equal(mail.length, before);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});

test('volunteer mail validates the chosen outcome, goes only to the applicant, and never changes the template', async () => {
  const { owner, committee, applicant, store, mail } = await setup('volunteer');
  const { id, version } = await applicant('apply', { slug, role: 'volunteer', name: 'Kiran' });
  const decision = { slug, id, version, status: 'declined', notes: 'Committee eyes only', email: true };
  const draft = { status: 'declined', subject: 'Thanks for applying', body: 'Hi Kiran,\n\nA one-off message.',
    to: 'wrong@example.com', from: 'wrong@example.com', cc: 'wrong@example.com' };
  const before = mail.length;
  for (const invalid of [null, { status: 'approved' }, { subject: '  ' }, { body: ' ' }, { body: {} },
    { subject: 'Hi\r\nBCC: other@example.org' }, { subject: 'S'.repeat(181) }, { body: 'x'.repeat(5001) }]) {
    await committee('review', { ...decision, decisionEmail: invalid && { ...draft, ...invalid } }, 400);
  }
  await committee('review', { ...decision, version: undefined, decisionEmail: draft }, 409);
  assert.equal((await store.get('CITY#halifax', 'APPLICATION#' + id)).version, version);
  assert.equal(mail.length, before);

  const custom = { ...decision, decisionEmail: draft };
  const saved = await committee('review', custom);
  assert.equal(saved.emailSent, true);
  assert.equal(saved.status, 'declined');
  await owner('review', custom, 409);
  await committee('review', { ...decision, version: undefined }, 409);
  assert.deepEqual(mail.slice(before), [{
    to: 'attendee@example.com', from: 'halifax@awsday.org', subject: draft.subject, body: draft.body,
  }]);
  assert.doesNotMatch(JSON.stringify(await store.get('CITY#halifax', 'APPLICATION#' + id)), /one-off|Thanks for applying/);
  assert.doesNotMatch(JSON.stringify(await applicant(workspace)), /Committee eyes only|one-off/);

  const resent = await owner('review', { ...decision, version: saved.version });
  assert.equal(resent.emailSent, true);
  assert.match(mail.at(-1).body, /Hi Kiran,[\s\S]*unable to offer/);
  assert.doesNotMatch(mail.at(-1).body, /one-off|Committee eyes only/);
  await owner('review', { ...decision, status: 'approved', version: resent.version });
  assert.match(mail.at(-1).body, /approved your application/);
  assert.ok(mail.at(-1).body.includes((await owner(workspace)).volunteerReview.url));
  assert.doesNotMatch(JSON.stringify(mail.slice(before)), /Committee eyes only/);
  assert.equal(mail.length, before + 3);
  assert.deepEqual(await store.list('PORTAL_DIGEST_PENDING'), []);
});
