import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'calgary';
const event = {
  title: 'Community Day Calgary', startDate: '2027-09-01', published: true, timezone: 'America/Edmonton',
  applicationOpen: { speaker: true }, sections: { speaker: { until: '2027-04-01T12:00' } },
  roleInfo: { speaker: { instructions: 'Meet backstage' } },
};
const proposal = { slug, role: 'speaker', name: 'Rae', title: 'Testing deployments', track: 'Architecture', details: 'Practical resilience' };
const questions = [
  { id: 'format', scope: 'session', type: 'select', options: ['Talk', 'Lab'], label: 'Format', required: true, locked: true, public: true, review: true },
  { id: 'lab', scope: 'session', type: 'link', label: 'Lab link', when: 'format', equals: 'Lab', required: true },
  { id: 'topics', scope: 'session', type: 'multi', options: ['Testing', 'Security'], label: 'Topics', review: true },
  { id: 'speaker', scope: 'speaker', type: 'text', label: 'Private company', review: true },
  { id: 'agree', scope: 'session', type: 'consent', required: true, label: 'Release', public: true },
  { id: 'attachment', scope: 'session', type: 'file', label: 'Attachment', public: true, review: true },
  { id: 'travel', scope: 'followup', type: 'long', label: 'Travel needs', required: true, public: true },
];

async function setup(settings = {}) {
  const mail = [];
  const store = createMemoryStore();
  let instant = new Date('2027-03-31T16:00:00Z');
  const service = createService({
    store, mailer: { async send(message) { mail.push(message); } }, loginSecret: 'cfp-test-key-never-used-outside-memory',
    now: () => instant,
  });
  function client() {
    let cookie;
    return async (path, body, expected = 200) => {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
        body: JSON.stringify(body),
      }));
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const result = await response.json();
      assert.equal(response.status, expected, path + ' ' + (result.error || 'succeeded'));
      return result.data;
    };
  }
  async function signIn(email) {
    const api = client();
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await signIn('owner@example.com');
  const speaker = await signIn('speaker@example.com');
  const guest = await signIn('guest@example.com');
  await service.registerApprovedCity({ id: 'event-1', citySlug: slug, cityName: 'Calgary', email: 'owner@example.com', createdAt: new Date().toISOString() });
  await owner('event', { slug, event });
  const { version } = await owner('cfp', { slug, action: 'settings', settings, version: null });
  return {
    store, mail, owner, speaker, guest, version, anonymous: client(),
    close() { instant = new Date('2027-04-01T18:00:00Z'); },
  };
}

const workspace = 'workspace?slug=' + slug;
const publicList = 'submissions?slug=' + slug;
const call = (api, action, body, expected) => api('cfp', { slug, action, ...body }, expected);

test('conditional questions, explicit public opt-in, locked values and follow-up privacy', async () => {
  const { owner, speaker, guest, anonymous, version, mail } = await setup({
    fields: questions, share: true, receipt: true, notify: true,
  });
  const view = (await speaker(workspace)).cfp;
  assert.equal(view.untilAt, '2027-04-01T18:00:00.000Z');
  assert.equal(view.notify, undefined);
  assert.equal(view.fields.find(item => item.id === 'attachment').public, false);
  await call(guest, 'settings', { settings: {}, version }, 403);
  const answers = { format: 'Lab', topics: ['Security'], agree: true, speaker: 'Private Inc.' };
  await speaker('apply', { ...proposal, answers }, 400);
  answers.lab = 'https://example.com/private';
  await speaker('apply', { ...proposal, answers: { ...answers, agree: false } }, 400);
  await speaker('apply', { ...proposal, answers: { ...answers, lab: 'javascript:foo' } }, 400);
  await speaker('apply', { ...proposal, answers: { ...answers, topics: ['Other'] } }, 400);
  await speaker('apply', { ...proposal, answers, formVersion: 'stale' }, 409);
  const sent = mail.length;
  const first = await speaker('apply', { ...proposal, answers: { ...answers, travel: 'No' }, formVersion: version });
  assert.equal(first.answers.travel, undefined);
  assert.equal(mail.length, sent + 2);
  assert.deepEqual((await anonymous(publicList)).sessions, []);
  const ctx = { id: first.id, version: first.version };
  await call(speaker, 'followup', { ...ctx, answers: { travel: 'Travel' } }, 409);
  await call(guest, 'edit', { ...ctx, ...proposal, answers }, 403);
  await call(speaker, 'edit', { ...ctx, ...proposal, answers: { ...answers, format: 'Talk' }, publicSubmission: true, shareAnswers: true });
  const publicView = await anonymous(publicList);
  assert.deepEqual(publicView.sessions[0].fields, [{ label: 'Format', value: 'Lab' }]);
  assert.doesNotMatch(JSON.stringify(publicView), /private|Rae|example|speaker|travel/i);
  const approved = await owner('review', { id: first.id, slug, status: 'approved' });
  await call(speaker, 'followup', { id: first.id, version: approved.version, answers: { travel: 'Late flight' } });
  const result = (await owner(workspace)).applications[0];
  assert.equal(result.answers.travel, 'Late flight');
  assert.equal(result.answers.format, 'Lab');
  assert.doesNotMatch(JSON.stringify(await anonymous(publicList)), /Late flight/);
});

test('draft isolation, submission count race, stale draft protection and withdrawn slot', async () => {
  const { store, owner, speaker, guest } = await setup({ maxSubmissions: 1 });
  const draft = { title: 'Private working title' };
  const saved = await call(speaker, 'saveDraft', { draft });
  await call(speaker, 'saveDraft', { draft }, 409);
  assert.equal((await speaker(workspace)).cfp.draft.title, draft.title);
  assert.equal((await owner(workspace)).cfp.draft, undefined);
  assert.equal((await guest(workspace)).cfp.draft, undefined);
  const original = store.write;
  let submitted;
  store.write = async (...writes) => {
    if (writes.some(write => write.sk.startsWith('CFP_LIMIT#'))) {
      store.write = original;
      submitted = await speaker('apply', { ...proposal, title: 'Concurrent', draftVersion: saved.version });
    }
    await original(...writes);
  };
  await speaker('apply', proposal, 409);
  await speaker('apply', proposal, 409);
  assert.equal((await speaker(workspace)).cfp.draft, undefined);
  const ctx = { id: submitted.id, version: submitted.version, confirm: true };
  await call(speaker, 'withdraw', ctx);
  await owner('review', { slug, id: ctx.id, status: 'approved' }, 409);
  await speaker('apply', proposal);
});

test('rotatable late links never expose the token and cannot bypass unpublished events', async () => {
  const { owner, speaker, close, version, anonymous } = await setup({ share: true });
  const late = await call(owner, 'issueLateLink', { version });
  const token = new URLSearchParams(new URL(late.link).hash.slice(1)).get('late');
  assert.ok(token);
  close();
  assert.doesNotMatch(JSON.stringify(await speaker(workspace)), new RegExp(token + '|lateHash|hasLateLink'));
  await anonymous(publicList, undefined, 404);
  await speaker('apply', proposal, 409);
  await speaker('apply', { ...proposal, late: token });
  await call(owner, 'disableLateLink', { version: late.version });
  await speaker('apply', { ...proposal, title: 'Second', late: token }, 409);
  const current = await owner(workspace);
  const newLink = await call(owner, 'issueLateLink', { version: current.cfp.version });
  await owner('event', { slug, event: { ...event, published: false } });
  await speaker('apply', { ...proposal, title: 'Second', late: newLink.link.split('#late=')[1] }, 409);
});

test('verified co-speakers consent, see their own assignment, and can leave the agenda', async () => {
  const { speaker, owner, guest, anonymous } = await setup({ maxCoSpeakers: 1 });
  await speaker('apply', { ...proposal, coSpeakers: ['speaker@example.com'] }, 400);
  await speaker('apply', { ...proposal, coSpeakers: ['another@example.com', 'guest@example.com'] }, 400);
  const row = await speaker('apply', { ...proposal, coSpeakers: ['guest@example.com'] });
  const invitation = (await guest(workspace)).cfp.coSessions[0];
  assert.equal(invitation.title, proposal.title);
  assert.equal(invitation.portal, undefined);
  const answer = { id: row.id, version: row.version, name: 'Leslie', bio: 'Community mentor', consent: true };
  await call(owner, 'acceptCo', answer, 403);
  await call(guest, 'acceptCo', { ...answer, consent: false }, 400);
  await call(guest, 'acceptCo', answer);
  const approved = await owner('review', { slug, id: row.id, status: 'approved' });
  const slot = await owner('participant', { slug, id: row.id, version: approved.version, action: 'scheduleSpeaker',
    room: 'A', date: event.startDate, start: '09:00', end: '10:00' });
  await speaker('participant', { slug, id: row.id, version: slot.version, action: 'confirmSpeaker', name: 'Rae', bio: 'Mentor', consent: true });
  const active = (await guest(workspace)).cfp.coSessions[0];
  assert.equal(active.slot.room, 'A');
  assert.equal(active.portal.instructions, 'Meet backstage');
  const page = await anonymous('city?slug=' + slug);
  assert.match(page.event.schedule[0].speaker, /Leslie/);
  assert.doesNotMatch(JSON.stringify(page), /guest@example|Meet backstage/);
  await call(guest, 'declineCo', { id: row.id, version: active.version });
  assert.doesNotMatch(JSON.stringify(await anonymous('city?slug=' + slug)), /Leslie/);
});

test('a representative prepares a draft and only its verified recipient can submit it', async () => {
  const { owner, speaker, guest } = await setup();
  await call(guest, 'agent', { ...proposal, email: 'speaker@example.com' });
  assert.deepEqual((await owner(workspace)).applications, []);
  const [offer] = (await speaker(workspace)).cfp.prepared;
  assert.equal(offer.by, 'guest@example.com');
  await guest('apply', { ...proposal, agentId: offer.id }, 409);
  const row = await speaker('apply', { ...proposal, agentId: offer.id });
  assert.equal(row.agentEmail, 'guest@example.com');
  assert.equal(row.email, 'speaker@example.com');
  assert.deepEqual((await speaker(workspace)).cfp.prepared, []);
});

test('a speaker can resend, revoke and replace a pending invitation without another person accepting a stale copy', async () => {
  const { owner, speaker, guest, mail } = await setup({ maxCoSpeakers: 1 });
  const email = 'guest@example.com';
  const row = await speaker('apply', { ...proposal, coSpeakers: [email] });
  const before = mail.length;
  const ctx = { id: row.id, version: row.version, email };
  await call(owner, 'inviteCo', ctx, 403);
  await call(speaker, 'inviteCo', ctx);
  assert.equal(mail.length, before + 1);
  await call(speaker, 'inviteCo', { ...ctx, email: 'friend@example.com' }, 409);
  await call(speaker, 'removeCo', ctx);
  assert.deepEqual((await guest(workspace)).cfp.coSessions, []);
  await call(guest, 'acceptCo', { ...ctx, name: 'Guest', bio: 'Bio', consent: true }, 403);
  const current = (await speaker(workspace)).applications[0];
  await call(speaker, 'inviteCo', { ...ctx, version: current.version, email: 'friend@example.com' });
  assert.equal(mail.at(-1).to, 'friend@example.com');
});

test('spam is withheld from the public gallery and co-speaker inbox and draft settings cannot be overwritten by strangers', async () => {
  const { speaker, anonymous, guest, owner, version } = await setup({ fields: questions, share: true });
  await call(owner, 'settings', { version, settings: [] }, 400);
  await call(guest, 'settings', { version, settings: {} }, 403);
  assert.equal((await guest(workspace)).cfp.fields.some(field => field.scope === 'followup'), false);
  const answers = { format: 'Talk', agree: true };
  await speaker('apply', { ...proposal, answers, details: 'https://example.org '.repeat(9),
    coSpeakers: ['guest@example.com'], publicSubmission: true });
  assert.deepEqual((await guest(workspace)).cfp.coSessions, []);
  assert.deepEqual((await anonymous(publicList)).sessions, []);
});

test('proposal files support chunks, reject reuse by other speakers and remain restricted after archive', async () => {
  const { owner, speaker, guest, store } = await setup({ fields: [questions[5]] });
  const bytes = Buffer.alloc(240_030, 90);
  const input = { size: bytes.length, question: 'attachment', name: 'slides.pdf' };
  const file = await call(speaker, 'upload', { ...input, index: 0, data: bytes.subarray(0, 240_000).toString('base64') });
  const next = { ...input, fileId: file.id, index: 1, data: bytes.subarray(240_000).toString('base64') };
  await call(guest, 'upload', next, 403);
  await speaker('apply', { ...proposal, answers: { attachment: file } }, 409);
  await call(speaker, 'upload', next);
  await guest('apply', { ...proposal, answers: { attachment: file } }, 409);
  const fileItems = async () => [await store.get('CITY#calgary', 'CFP_FILE#' + file.id),
    ...await store.list('CITY#calgary#CFP_FILE#' + file.id)];
  assert.equal((await fileItems()).length, 3);
  assert.ok((await fileItems()).every(item => item.expiresAt > Date.now() / 1000));
  const saved = await speaker('apply', { ...proposal, answers: { attachment: file } });
  assert.equal((await fileItems()).length, 3);
  assert.ok((await fileItems()).every(item => !Object.hasOwn(item, 'expiresAt')));
  await speaker('apply', { ...proposal, title: 'Another session', answers: { attachment: file } }, 409);
  await call(speaker, 'copyDraft', { id: saved.id, version: saved.version, fields: ['attachment'] });
  assert.deepEqual((await speaker(workspace)).cfp.draft.answers, {});
  const request = { id: saved.id, question: input.question, fileId: file.id };
  await call(guest, 'download', request, 403);
  assert.equal((await call(owner, 'download', request)).data, bytes.toString('base64'));
  const { revision } = await owner(workspace);
  await owner('edition', { slug, revision, year: '2027', nextYear: '2028' });
  await call(speaker, 'download', { ...request, year: '2027' }, 403);
  assert.equal((await call(owner, 'download', { ...request, year: '2027' })).data, bytes.toString('base64'));
  await call(speaker, 'copyDraft', { id: saved.id, version: saved.version }, 409);
});

test('copy a personal proposal with selected current answers and fresh consents', async () => {
  const { owner, speaker, guest } = await setup({ fields: questions, share: true });
  const answers = { format: 'Lab', lab: 'https://example.com/lab', topics: ['Testing'], speaker: 'Private', agree: true };
  const saved = await speaker('apply', { ...proposal, answers, publicSubmission: true, shareAnswers: true,
    coSpeakers: ['guest@example.com'] });
  const approved = await owner('review', { slug, id: saved.id, status: 'approved' });
  await call(speaker, 'followup', { id: saved.id, version: approved.version, answers: { travel: 'buy followers' } }, 400);
  await call(speaker, 'followup', { id: saved.id, version: approved.version, answers: { travel: 'Late arrival' } });
  const source = (await speaker(workspace)).applications[0];
  const payload = { id: source.id, version: source.version, fields: ['format', 'lab', 'topics', 'agree', 'travel'] };
  await call(guest, 'copyDraft', payload, 403);
  await call(owner, 'copyDraft', payload, 403);
  await call(speaker, 'copyDraft', { ...payload, version: approved.version }, 409);
  const { version } = await call(speaker, 'copyDraft', payload);
  await call(speaker, 'copyDraft', payload, 409);
  const { draft } = (await speaker(workspace)).cfp;
  assert.deepEqual(draft.answers, { format: 'Lab', lab: answers.lab, topics: ['Testing'] });
  assert.equal(draft.publicSubmission, false);
  assert.equal(draft.shareAnswers, false);
  assert.equal(draft.coSpeakers, '');
  const copied = { ...proposal, ...draft, draftVersion: version, coSpeakers: [] };
  await speaker('apply', copied, 400);
  await speaker('apply', { ...copied, answers: { ...draft.answers, agree: true } });
  const result = await speaker(workspace);
  assert.equal(result.applications.length, 2);
  assert.equal(result.cfp.draft, undefined);
});

test('custom field spam stays private and oversized follow-up answers are rejected', async () => {
  const fields = Array.from({ length: 18 }, (_, i) => ({ ...questions[6], id: 'travel' + i }));
  const { owner, speaker, anonymous } = await setup({ fields: [...fields, { ...questions[3], public: true }], share: true });
  const flagged = await speaker('apply', { ...proposal, answers: { speaker: 'buy followers' }, shareAnswers: true, publicSubmission: true });
  assert.deepEqual((await anonymous(publicList)).sessions, []);
  await call(speaker, 'copyDraft', { id: flagged.id, version: flagged.version }, 403);
  const saved = await speaker('apply', { ...proposal, title: 'Another session' });
  const approved = await owner('review', { slug, id: saved.id, status: 'approved' });
  const answers = Object.fromEntries(fields.map(field => [field.id, '日'.repeat(2200)]));
  await call(speaker, 'followup', { id: saved.id, version: approved.version, answers }, 413);
});

test('a 3 MB upload survives draft promotion and only its metadata enters the workspace', async () => {
  const { owner, speaker, store } = await setup({ fields: [questions[5], { ...questions[5], id: 'more' }] });
  const bytes = Buffer.alloc(3_000_000, 77);
  const input = { question: 'attachment', size: bytes.length, name: 'large.pdf' };
  let file;
  for (let offset = 0, index = 0; offset < bytes.length; offset += 240_000, index++) {
    file = await call(speaker, 'upload', { ...input, index, fileId: file?.id,
      data: bytes.subarray(offset, offset + 240_000).toString('base64') });
  }
  const draft = { ...proposal, answers: { attachment: file } };
  const saved = await call(speaker, 'saveDraft', { draft });
  const chunks = () => store.list('CITY#calgary#CFP_FILE#' + file.id);
  assert.equal((await chunks()).length, 13);
  const more = await call(speaker, 'upload', { question: 'more', name: 'tiny.txt', size: 1, index: 0, data: 'YQ==' });
  await speaker('apply', { ...draft, draftVersion: saved.version, answers: { ...draft.answers, more } }, 413);
  assert.ok((await chunks()).every(item => item.expiresAt));
  const submitted = await speaker('apply', { ...draft, draftVersion: saved.version });
  assert.ok((await chunks()).every(item => !item.expiresAt));
  assert.ok(Buffer.byteLength(JSON.stringify(await owner(workspace))) < 100_000);
  const downloaded = await call(owner, 'download', { id: submitted.id, question: input.question, fileId: file.id });
  assert.ok(bytes.equals(Buffer.from(downloaded.data, 'base64')));
});
