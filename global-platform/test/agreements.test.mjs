import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash } from '../platform/auth.mjs';
import { createService, createMemoryStore } from '../platform/service.mjs';

const slug = 'halifax';
const origin = 'https://awsday.org';
const workspace = 'workspace?slug=' + slug;
const clock = '2027-01-10T12:00:00.000Z';
const payment = { action: 'sponsorship', amount: '2000.5', currency: 'CAD', tier: 'Gold', dueDate: '2027-03-12' };
const profile = {
  action: 'sponsorProfile', name: 'Open Cloud', billingName: 'Open Cloud Ltd', billingEmail: 'accounts@example.com',
  billingAddress: '123 Private Rd', url: 'https://example.com/', logoUrl: 'https://example.com/logo.jpg', consent: true,
};
const shift = {
  action: 'assignment', start: '2027-05-05T07:00', end: '2027-05-05T12:00', duty: 'Check-in',
  location: 'Atrium', instructions: 'Bring badges', lead: 'owner@example.com',
};
const draft = { action: 'prepareAgreement', terms: 'Private agreement terms' };
const issue = { action: 'issueAgreement', signature: 'City Lead', consent: true };
const sign = { action: 'signAgreement', signature: 'Alex Chen', consent: true };

async function setup(role) {
  const mail = [];
  const store = createMemoryStore();
  const service = createService({
    store, mailer: { async send(item) { mail.push(item); } },
    masterAdminEmail: 'owner@example.com', loginSecret: 'agreement-test-local-placeholder-value',
    now: () => new Date(clock),
  });
  async function login(email) {
    let cookie;
    async function request(path, body, expected = 200) {
      const response = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, expected, path + ' ' + (body?.action ?? '') + ' ' + (error ?? 'succeeded'));
      return data;
    }
    await request('login', { email });
    await request('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return request;
  }
  const owner = await login('owner@example.com');
  const applicant = await login('applicant@example.com');
  const other = await login('other@example.com');
  await owner('city-request', { slug, name: 'Halifax', country: 'Canada', groupUrl: 'https://example.com/group', leadershipNotes: 'Group lead' });
  await owner('approve-city', { slug });
  await owner('event', { slug, event: {
    title: 'Halifax 2027', startDate: '2027-05-05', timezone: 'America/Halifax', applicationOpen: { [role]: true }, published: true,
  } });
  await owner('team', { slug, email: 'other@example.com', action: 'add', permissions: [role === 'volunteer' ? 'sponsor' : 'volunteer'] });
  let latest = await applicant('apply', { slug, role, name: 'Alex Chen', title: 'Open Cloud' });
  const id = latest.id;
  async function review(status) {
    latest = await owner('review', { slug, id, status, notes: 'Private review' });
  }
  async function save(as, body, status) {
    const result = await as('participant', { slug, id, version: latest.version, ...body }, status);
    if (result) latest = result;
    return result;
  }
  const publicEvent = async () => (await service.getPublicEvent(slug)).event;
  return { owner, applicant, other, save, review, mail, publicEvent, store };
}

test('sponsor listing requires two approvals and never exposes billing or payment data', async () => {
  const { owner, applicant, other, save, review, publicEvent } = await setup('sponsor');
  await save(applicant, profile, 409);
  await review('approved');
  await save(other, payment, 403);
  await save(owner, profile, 403);
  await save(applicant, payment, 403);
  await save(owner, { ...payment, listed: true }, 409);
  await save(applicant, { ...profile, url: 'javascript:invalid' }, 400);
  await save(applicant, profile);
  assert.deepEqual((await publicEvent()).sponsors, []);
  const current = await save(owner, { ...payment, listed: true, paid: true });
  assert.equal(current.sponsorship.paidAt, clock);
  assert.equal(current.sponsorship.amount, '2000.50');
  assert.deepEqual((await publicEvent()).sponsors, [{ name: profile.name, tier: payment.tier, url: profile.url, logoUrl: profile.logoUrl }]);
  assert.doesNotMatch(JSON.stringify(await publicEvent()), /Private|accounts@|2000|paid/);
  assert.doesNotMatch(JSON.stringify(await other(workspace)), /Private|accounts@|2000|paid/);
  await save(applicant, { ...profile, billingAddress: 'Moved' });
  assert.equal((await publicEvent()).sponsors.length, 1);
  await save(applicant, { ...profile, logoUrl: 'https://example.com/different.jpg' });
  assert.deepEqual((await publicEvent()).sponsors, []);
  await save(owner, { ...payment, listed: true });
  await save(applicant, { ...profile, consent: false });
  assert.deepEqual((await publicEvent()).sponsors, []);
});

test('payment validation preserves currency precision and rejects invalid dates, amounts and codes', async () => {
  const { owner, save, review } = await setup('sponsor');
  await review('approved');
  for (const invalid of [{ dueDate: '2027-02-29' }, { amount: '1e3' }, { amount: '-1' }, { currency: 'ABC' },
    { amount: '1.234' }, { amount: '1.0', currency: 'JPY' }]) await save(owner, { ...payment, ...invalid }, 400);
  const current = await save(owner, { ...payment, amount: '0000.123', currency: 'kwd' });
  assert.equal(current.sponsorship.amount, '0.123');
  assert.equal(current.sponsorship.currency, 'KWD');
});

test('sponsorship contracts preserve issued text, authenticated signatures and private payment records across rollover', async () => {
  const { owner, applicant, other, save, review, mail, publicEvent, store } = await setup('sponsor');
  await review('approved');
  await save(owner, draft, 409);
  await save(owner, payment);
  const first = await save(owner, draft);
  await save(applicant, profile);
  await save(owner, { ...issue, digest: first.agreementDraft.digest }, 409);
  const { agreementDraft: copy } = await save(owner, draft);
  assert.doesNotMatch(JSON.stringify(await applicant(workspace)), /Private agreement|Private review/);
  const { digest } = copy;
  assert.equal(digest, hash(copy.document));
  assert.match(copy.document, /Open Cloud Ltd.*Gold.*CAD 2000.50.*2027-03-12/s);
  await save(applicant, { ...issue, digest }, 403);
  await save(owner, { ...issue, digest, consent: false }, 400);
  const before = mail.length;
  const count = (await store.list('PORTAL_DIGEST_PENDING')).length;
  const issued = await save(owner, { ...issue, digest, notify: true });
  assert.equal(mail.length, before);
  const pending = await store.list('PORTAL_DIGEST_PENDING');
  assert.equal(pending.length, count, 'Issuing an agreement alone does not trigger a chat summary');
  assert.doesNotMatch(JSON.stringify(pending), /Private|2000\.50|applicant@example/);
  await save(owner, { ...payment, amount: '2500' }, 409);
  await save(owner, { ...payment, paid: true });
  await save(applicant, { ...sign, digest, version: issued.version }, 409);
  await save(applicant, { ...sign, digest: 'stale' }, 409);
  await save(applicant, { ...sign, digest, consent: false }, 400);
  await save(owner, { ...sign, digest }, 403);
  await save(other, { ...sign, digest }, 403);
  const result = await save(applicant, { ...sign, digest, email: 'other@example.com', document: 'tampered' });
  const signed = result.agreements[0];
  assert.equal(signed.issuedBy.email, 'owner@example.com');
  assert.equal(signed.signedBy.email, 'applicant@example.com');
  assert.equal(signed.signedBy.at, clock);
  assert.equal(signed.signedBy.digest, digest);
  assert.equal(signed.document, copy.document);
  assert.equal(result.notes, undefined);
  await save(applicant, { ...sign, digest }, 409);
  await save(owner, { action: 'withdrawAgreement', digest }, 409);
  await save(owner, { ...payment, amount: '2500' });
  assert.deepEqual((await applicant(workspace)).applications[0].agreements[0], signed);
  assert.doesNotMatch(JSON.stringify(await publicEvent()), /Private|accounts@|2000|2500/);
  const { edition, revision } = await owner(workspace);
  await owner('edition', { slug, revision, edition, year: '2027', nextYear: '2028' });
  assert.deepEqual((await owner(workspace)).applications, []);
  assert.deepEqual((await owner(workspace + '&year=2027')).applications[0].agreements[0], signed);
  await applicant(workspace + '&year=2027', undefined, 403);
  await save(owner, payment, 409);
});

test('volunteer shifts enforce local times, current committee leads and private assignment access', async () => {
  const { owner, applicant, other, save, review, publicEvent } = await setup('volunteer');
  await review('approved');
  await save(applicant, shift, 403);
  await save(other, shift, 403);
  await save(owner, payment, 403);
  await save(owner, { ...shift, lead: 'stranger@example.com' }, 400);
  await save(owner, { ...shift, end: shift.start }, 400);
  await save(owner, { ...shift, start: '2027-03-14T02:30' }, 400);
  const result = await save(owner, shift);
  assert.equal(result.assignment.startAt, '2027-05-05T10:00:00.000Z');
  assert.deepEqual((await applicant(workspace)).applications[0].assignment, result.assignment);
  assert.doesNotMatch(JSON.stringify(await other(workspace)), /Bring badges|Check-in/);
  assert.doesNotMatch(JSON.stringify(await publicEvent()), /Bring badges|Check-in/);
  await review('declined');
  assert.equal((await applicant(workspace)).applications[0].assignment, undefined);
  await review('approved');
  await save(owner, { action: 'clearAssignment' });
  assert.equal((await applicant(workspace)).applications[0].assignment, undefined);
});

test('volunteer agreements state unpaid terms and preserve withdrawn versions without accepting stale signatures', async () => {
  const { owner, applicant, save, review } = await setup('volunteer');
  await review('approved');
  const { agreementDraft: first } = await save(owner, draft);
  assert.match(first.document, /volunteer.*unpaid/s);
  await save(owner, { ...issue, digest: first.digest });
  await save(owner, draft, 409);
  await save(owner, { action: 'withdrawAgreement', digest: first.digest });
  await save(applicant, { ...sign, digest: first.digest }, 409);
  const { agreementDraft: next } = await save(owner, draft);
  assert.notEqual(first.digest, next.digest);
  await save(owner, { ...issue, digest: next.digest });
  await save(applicant, { ...sign, digest: first.digest }, 409);
  const result = await save(applicant, { ...sign, digest: next.digest });
  assert.equal(result.agreements[0].withdrawnBy.email, 'owner@example.com');
  assert.equal(result.agreements[1].signedBy.email, 'applicant@example.com');
});
