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
  return { store, mail, owner, committee, applicant, speaker, sponsor };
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
