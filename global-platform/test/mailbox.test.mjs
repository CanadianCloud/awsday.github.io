import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';
import { WriteConflict } from '../platform/storage.mjs';

const owner = { email: 'owner@example.org' };
const lead = { email: 'lead@example.org' };
const speaker = { email: 'speaker@example.org' };
const writer = { email: 'writer@example.org' };
const admin = { email: 'master@example.org', masterAdmin: true };
const scope = { slug: 'halifax', edition: 'initial' };
const other = { slug: 'moncton', edition: 'initial' };
const from = 'pat@example.org';
const address = 'halifax@awsday.org';
const expected = status => error => error.status === status;
const action = (item, verb, fields = {}) => ({ ...scope, action: verb, version: item.version, id: item.id, ...fields });
const letter = fields => ({
  ...scope, action: 'send', requestId: randomUUID(), to: [from], subject: 'Meetup', body: 'Please check in at 8.', ...fields,
});
const incoming = fields => ({
  ...scope, from, subject: 'Question', body: 'Where should I check in?', messageId: 'abc@sender.example', ...fields,
});

async function setup() {
  const store = createMemoryStore();
  let clock = Date.parse('2027-01-15T12:00:00.000Z');
  const now = () => new Date(clock);
  const advance = ms => { clock += ms; };
  const sent = [];
  const mailer = { async send(message) {
    if (message.to === 'fail@example.org') throw new Error('Test provider error');
    sent.push(message);
    return { messageId: 'ses-id-' + sent.length + '@ca-central-1.amazonses.com' };
  } };
  const { mailbox, mailFiles, handle } = createService({
    store, mailer, now, masterAdminEmail: admin.email, loginSecret: 'mailbox-test-secret-more-than-32-characters',
  });
  async function city(slug, edition = 'initial') {
    await store.write({ pk: 'CITIES', sk: slug, item: {
      slug, email: owner.email, ownerEmail: owner.email, status: 'approved', edition, name: slug, version: randomUUID(),
    } });
  }
  async function member({ email }, permissions) {
    await store.write({ pk: 'CITY#halifax', sk: 'TEAM#' + hash(email), item: {
      email, role: 'organizer', permissions, version: randomUUID(),
    } });
  }
  async function application(email, role, fields = {}) {
    const row = { id: randomUUID(), version: randomUUID(), status: 'approved', name: 'Pat', email, role, ...fields };
    await store.write({ pk: 'CITY#halifax', sk: 'APPLICATION#' + row.id, item: row });
    return row;
  }
  await city(scope.slug);
  await city(other.slug);
  await member(lead, ['communications']);
  await member(writer, ['communications', 'speaker']);
  await member(speaker, ['speaker']);
  return { store, mailbox, city, sent, advance, member, application, mailer, mailFiles, handle };
}

test('only an approved city and the right responsibility can use a shared mailbox', async () => {
  const { mailbox, city, sent } = await setup();
  assert.equal((await mailbox.view(owner, scope)).address, address);
  assert.equal((await mailbox.view(admin, scope)).address, address);
  assert.deepEqual((await mailbox.view(lead, scope)).team.sort(), [lead.email, owner.email, writer.email].sort());
  await assert.rejects(mailbox.view(lead, other), expected(403));
  await assert.rejects(mailbox.view(speaker, scope), expected(403));
  await assert.rejects(mailbox.view(owner, { slug: scope.slug }), expected(409));
  await assert.rejects(mailbox.act(speaker, letter()), expected(403));
  await assert.rejects(mailbox.act(lead, letter({ edition: '2028' })), expected(409));
  await assert.rejects(mailbox.act(owner, letter({ to: [address] })), expected(400));
  await assert.rejects(mailbox.act(owner, letter({ subject: 'Update\r\nCc: test@example.org' })), expected(400));
  for (const slug of ['support', 'admin', 'events', 'abuse', 'postmaster']) {
    await city(slug);
    assert.equal(await mailbox.incomingEdition(incoming({ slug })), null);
    await assert.rejects(mailbox.act(owner, letter({ slug })), /reserved|address|access/);
  }
  assert.equal(await mailbox.incomingEdition(incoming({ slug: 'unknown-city' })), null);
  assert.equal(sent.length, 0);
});

test('inbound delivery deduplicates and routes replies by sender, Message-ID and city', async () => {
  const { mailbox, sent } = await setup();
  const { id } = await mailbox.receive(incoming());
  assert.deepEqual(await mailbox.receive(incoming()), { id, duplicate: true });
  const original = (await mailbox.view(owner, { ...scope, id })).item;
  assert.equal(original.status, 'awaiting');
  assert.equal(original.inbox, true);
  assert.equal(original.count, 1);
  await assert.rejects(mailbox.view(owner, { ...other, id }), expected(404));
  await assert.rejects(mailbox.act(owner, letter({ replyTo: id, to: ['another@example.org'] })), expected(400));
  const payload = letter({ replyTo: id, from: 'support@awsday.org', subject: 'Re: Question' });
  const reply = await mailbox.act(lead, payload);
  assert.equal(reply.status, 'sent');
  assert.equal(sent[0].from, address);
  assert.equal(sent[0].to, from);
  assert.equal(sent[0].inReplyTo, incoming().messageId);
  assert.deepEqual(sent[0].references, [incoming().messageId]);
  const thread = (await mailbox.view(owner, { ...scope, id })).item;
  assert.equal(thread.status, 'replied');
  assert.equal(thread.count, 2);
  assert.equal((await mailbox.view(owner, { ...scope, folder: 'sent' })).items[0].id, id);
  await mailbox.act(lead, action(thread, 'archive'));
  const response = incoming({ messageId: 'next@client.example', references: ['<ses-id-1@amazonses.com>'] });
  assert.equal((await mailbox.receive(response)).id, id);
  const messages = await mailbox.view(owner, { ...scope, id });
  assert.equal(messages.item.status, 'awaiting');
  assert.equal(messages.item.folder, 'inbox');
  assert.deepEqual(messages.messages.map(m => m.direction), ['in', 'out', 'in']);
  assert.equal(messages.messages[1].author, lead.email);
  assert.notEqual((await mailbox.receive({ ...response, from: 'someone@example.org' })).id, id);
  assert.notEqual((await mailbox.receive({ ...response, ...other })).id, id);
  assert.notEqual((await mailbox.receive(incoming({ messageId: 'same-subject@example.org' }))).id, id);
  assert.equal((await mailbox.view(owner, { ...scope, filter: 'awaiting' })).items.length, 3);
});

test('read receipts are personal, assignments and folders are shared, stale edits are rejected', async () => {
  const { mailbox } = await setup();
  const { id } = await mailbox.receive(incoming());
  const { item } = await mailbox.view(owner, { ...scope, id });
  await mailbox.act(owner, action(item, 'read'));
  assert.equal(await mailbox.unread(owner, scope), 0);
  assert.equal(await mailbox.unread(lead, scope), 1);
  await mailbox.act(owner, action(item, 'unread'));
  assert.equal(await mailbox.unread(owner, scope), 1);
  await assert.rejects(mailbox.act(owner, action(item, 'assign', { assignedTo: speaker.email })), expected(400));
  const assigned = await mailbox.act(owner, action(item, 'assign', { assignedTo: lead.email }));
  await assert.rejects(mailbox.act(lead, action(item, 'trash')), expected(409));
  const filtered = await mailbox.view(lead, { ...scope, filter: 'assigned', q: 'question' });
  assert.equal(filtered.items[0].id, id);
  assert.equal((await mailbox.view(owner, { ...scope, filter: 'assigned' })).items.length, 0);
  const trashed = await mailbox.act(lead, action(assigned, 'trash'));
  assert.equal(trashed.folder, 'trash');
  assert.equal(await mailbox.unread(owner, scope), 0);
  const restored = await mailbox.act(owner, action(trashed, 'restore'));
  assert.equal(restored.folder, 'inbox');
  assert.equal(restored.assignedTo, lead.email);
});

test('a reply cannot silently answer later mail or race another committee reply', async () => {
  const { mailbox, sent, advance } = await setup();
  const { id } = await mailbox.receive(incoming());
  const { item } = await mailbox.view(lead, { ...scope, id });
  const opts = { replyTo: id, replyVersion: item.version };
  const queued = await mailbox.act(owner, letter({
    ...opts, action: 'schedule', scheduledAt: '2027-01-15T13:00:00.000Z',
  }));
  await mailbox.receive(incoming({ messageId: 'updated@example.org', inReplyTo: incoming().messageId }));
  await assert.rejects(mailbox.act(lead, letter(opts)), expected(409));
  advance(3600_000);
  await mailbox.tick();
  assert.equal((await mailbox.view(lead, { ...scope, id: queued.id })).item.status, 'failed');
  assert.equal(sent.length, 0);
  const latest = (await mailbox.view(lead, { ...scope, id })).item;
  const request = () => letter({ ...opts, replyVersion: latest.version });
  await Promise.allSettled([mailbox.act(owner, request()), mailbox.act(lead, request())]);
  await mailbox.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].inReplyTo, 'updated@example.org');
});

test('drafts, settings, attachments and templates stay within city and edition boundaries', async () => {
  const { mailbox, sent, mailFiles } = await setup();
  const settings = { ...scope, action: 'settings', version: null, signature: 'Halifax team',
    templates: [{ name: 'Briefing', subject: 'Briefing', body: 'Morning!' }] };
  await mailbox.act(lead, settings);
  await assert.rejects(mailbox.act(owner, settings), WriteConflict);
  assert.equal((await mailbox.view(owner, scope)).templates[0].name, 'Briefing');
  assert.equal((await mailbox.view(owner, other)).templates.length, 0);
  const file = await mailFiles.handle(mailbox, lead, { ...scope, name: 'note.txt', data: Buffer.from('hello').toString('base64') }, true);
  const attachments = [{ ...file, name: 'forged.csv', size: 1, bytes: 'fake' }];
  await assert.rejects(mailbox.act(owner, letter({ ...other, attachments })), expected(404));
  await assert.rejects(mailFiles.handle(mailbox, speaker, { ...scope, id: file.id }, false), expected(403));
  await assert.rejects(mailFiles.handle(mailbox, owner, { ...scope, id: file.id, edition: '2028' }, false), expected(409));
  const draft = await mailbox.act(lead, letter({ action: 'draft', attachments, subject: '' }));
  assert.equal(draft.folder, 'drafts');
  const details = await mailbox.view(owner, { ...scope, id: draft.id });
  assert.deepEqual(details.draft.attachments, [file]);
  const edited = await mailbox.act(owner, letter({ ...action(draft, 'draft'), attachments }));
  await assert.rejects(mailbox.act(lead, letter(action(draft, 'send'))), expected(409));
  assert.equal(sent.length, 0);
  const response = await mailbox.act(owner, letter({ ...action(edited, 'send'), attachments }));
  assert.equal(response.status, 'sent');
  assert.equal(sent[0].body, 'Please check in at 8.\n\nHalifax team');
  assert.equal(sent[0].attachments[0].bytes.toString(), 'hello');
  assert.equal((await mailbox.view(owner, scope)).counts.drafts, 0);
  assert.equal((await mailbox.view(owner, { ...scope, folder: 'sent' })).items[0].hasAttachments, true);
});

test('role mail is individual, includes approved co-speakers, deduplicates, and respects contact and portal permissions', async () => {
  const { mailbox, sent, store, application } = await setup();
  const approved = await application(from, 'speaker', { coSpeakers: [
    { email: 'other@example.org', acceptedAt: '2027-01-01' }, { email: 'unconfirmed@example.org' },
  ] });
  await application(from, 'sponsor');
  await application('volunteer@example.org', 'volunteer');
  await application('not-yet@example.org', 'speaker', { status: 'submitted' });
  await application('withdrawn@example.org', 'sponsor', { withdrawnAt: '2027-01-10' });
  await application('spam@example.org', 'sponsor', { spam: true });
  await application('demo@example.org', 'speaker', { demo: true });
  await application('sample@example.org', 'volunteer', { sample: true });
  await application('synthetic@example.org', 'speaker', { synthetic: true });
  await store.write({ pk: 'CITY#halifax', sk: 'THREAD#' + approved.id, item: { from: 'applicant', at: '2027-01-01', count: 1 } });
  const onlyMail = await mailbox.view(lead, { ...scope, folder: 'portal' });
  assert.equal(onlyMail.items.length, 0);
  assert.equal(onlyMail.contacts.length, 0);
  const speakerLead = await mailbox.view(writer, { ...scope, folder: 'portal' });
  assert.equal(speakerLead.items[0].id, approved.id);
  assert.equal(speakerLead.items[0].status, 'awaiting');
  assert.deepEqual(speakerLead.contacts.map(c => c.email).sort(), [from, 'other@example.org', 'not-yet@example.org'].sort());
  const result = await mailbox.act(lead, letter({ roles: ['speaker', 'sponsor', 'volunteer'] }));
  assert.equal(result.delivery.sent, 3);
  assert.deepEqual(sent.map(m => m.to).sort(), [from, 'other@example.org', 'volunteer@example.org'].sort());
  assert.equal((await mailbox.view(lead, { ...scope, folder: 'sent' })).items.length, 3);
});

test('delivery is retriable without repeat email, including overlapping workers for a large send', async () => {
  const { mailbox, sent } = await setup();
  const recipients = [...Array.from({ length: 28 }, (_, index) => 'member' + index + '@example.org'), 'fail@example.org'];
  const payload = letter({ to: recipients });
  const first = await mailbox.act(lead, payload);
  assert.equal(first.status, 'sending');
  assert.equal(first.delivery.pending, 24);
  assert.equal((await mailbox.act(lead, payload)).id, first.id);
  await assert.rejects(mailbox.act(lead, { ...payload, body: 'Different' }), expected(409));
  await Promise.all([mailbox.tick(), mailbox.tick(), mailbox.tick()]);
  const result = await mailbox.act(lead, payload);
  assert.equal(result.status, 'partial');
  assert.equal(result.delivery.total, recipients.length);
  assert.equal(result.delivery.failed, 1);
  assert.equal(result.delivery.sent, recipients.length - 1);
  assert.equal(sent.length, recipients.length - 1);
  assert.equal(new Set(sent.map(m => m.to)).size, sent.length);
  assert.equal((await mailbox.view(owner, { ...scope, folder: 'outbox' })).items.length, 1);
});

test('scheduled emails respect cancellation, sender revocation and eligibility at the time of delivery', async () => {
  const { mailbox, advance, sent, member, application } = await setup();
  const schedule = fields => letter({ action: 'schedule', scheduledAt: '2027-01-15T13:00:00.000Z', ...fields });
  const pending = await mailbox.act(lead, schedule());
  const cancelled = await mailbox.act(lead, action(pending, 'cancel'));
  assert.equal(cancelled.status, 'draft');
  const revoked = await mailbox.act(writer, schedule());
  await member(writer, ['speaker']);
  const eligible = await mailbox.act(lead, schedule({ to: [], roles: ['volunteer'] }));
  await application('new@example.org', 'volunteer');
  await mailbox.tick();
  assert.equal(sent.length, 0);
  advance(3600_000);
  await mailbox.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'new@example.org');
  assert.equal((await mailbox.view(owner, { ...scope, id: revoked.id })).item.status, 'failed');
  assert.equal((await mailbox.view(owner, { ...scope, id: eligible.id })).item.status, 'sent');
});

test('a new event year isolates email, cancels old schedules and keeps old replies with their thread', async () => {
  const { mailbox, advance, sent, city, store } = await setup();
  const initial = await mailbox.receive(incoming());
  await mailbox.act(lead, letter({ action: 'schedule', scheduledAt: '2027-01-15T13:00:00.000Z' }));
  await city('halifax', '2028');
  await store.write({ pk: 'CITY#halifax', sk: 'ARCHIVE#2027', item: { edition: 'initial', year: '2027' } });
  advance(3600_000);
  await mailbox.tick();
  assert.equal(sent.length, 0);
  const response = incoming({ messageId: 'late@sender.example', inReplyTo: '<abc@sender.example>' });
  assert.equal(await mailbox.incomingEdition(response), 'initial');
  assert.equal((await mailbox.receive(response)).id, initial.id);
  const current = { ...scope, edition: '2028' };
  const past = { ...scope, year: '2027' };
  assert.equal((await mailbox.view(owner, current)).counts.inbox, 0);
  await assert.rejects(mailbox.view(lead, past), expected(403));
  await assert.rejects(mailbox.view(owner, scope), expected(409));
  const prior = await mailbox.view(owner, { ...past, id: initial.id });
  assert.equal(prior.messages.length, 2);
  await assert.rejects(mailbox.act(owner, { ...action(prior.item, 'trash'), ...past }), expected(409));
  await assert.rejects(mailbox.act(owner, letter({ ...current, replyTo: initial.id })), expected(404));
  await assert.rejects(mailbox.receive(incoming({ messageId: 'fresh@sender.example' })), expected(409));
});

test('conversation and folder pagination preserve order and exclude other city data', async () => {
  const { mailbox, advance } = await setup();
  const { id } = await mailbox.receive(incoming());
  for (let index = 1; index <= 32; index++) {
    advance(100);
    await mailbox.receive(incoming({ body: 'Part ' + index, messageId: index + '@example.org', inReplyTo: incoming().messageId }));
    await mailbox.receive(incoming({ from: 'person' + index + '@example.org', messageId: 'other-' + index + '@example.org' }));
  }
  const last = await mailbox.view(lead, { ...scope, id });
  assert.equal(last.messages.length, 30);
  assert.equal(last.messages[0].body, 'Part 3');
  assert.equal(last.messages.at(-1).body, 'Part 32');
  const earlier = await mailbox.view(lead, { ...scope, id, before: last.before });
  assert.equal(earlier.messages.length, 3);
  assert.equal(earlier.before, null);
  const inbox = await mailbox.view(owner, scope);
  assert.equal(inbox.pages, 2);
  assert.equal(inbox.items.length, 30);
  const next = await mailbox.view(owner, { ...scope, page: 2 });
  assert.equal(next.items.length, 3);
  assert.equal(new Set([...inbox.items, ...next.items].map(item => item.id)).size, 33);
  assert.equal((await mailbox.view(owner, other)).counts.unread, 0);
});

test('interrupted send is marked unconfirmed and recovered workers never resend it', async () => {
  const { mailbox, sent, store, advance } = await setup();
  const saved = store.write;
  let simulateFailure = true;
  store.write = async (...ops) => {
    if (simulateFailure && ops.some(op => op.pk === 'MAILBOX_QUEUE' && !op.item && !op.check)) {
      simulateFailure = false;
      throw new WriteConflict();
    }
    await saved(...ops);
  };
  const submitted = await mailbox.act(owner, letter());
  assert.equal(sent.length, 1);
  assert.equal(submitted.status, 'sending');
  advance(130000);
  await mailbox.tick();
  assert.equal(sent.length, 1);
  const outbox = await mailbox.view(owner, { ...scope, id: submitted.id });
  assert.equal(outbox.delivery.unknown, 1);
  assert.equal(outbox.delivery.sent, 0);
});
