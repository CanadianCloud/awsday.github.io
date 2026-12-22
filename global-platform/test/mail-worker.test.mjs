import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, createService } from '../platform/service.mjs';
import { sesMessage } from '../platform/storage.mjs';
import { cityMailAddress, mailCity } from '../platform/mail-address.mjs';
import { runWorker } from '../platform/mail-worker.mjs';

function fixture() {
  const store = createMemoryStore();
  const out = [];
  const api = createService({
    store, loginSecret: 'temporary-test-secret-with-thirty-two-bytes',
    mailer: { async send(message) {
      out.push(message);
      return { messageId: 'ses-' + out.length + '@ca-central-1.amazonses.com' };
    } },
  });
  const owner = { email: 'owner@example.com' };
  const scope = { slug: 'ottawa', edition: 'initial' };
  async function seed() {
    for (const slug of ['ottawa', 'halifax']) {
      await store.write({ pk: 'CITIES', sk: slug, item: { status: 'approved', slug, name: slug,
        ownerEmail: owner.email, version: slug, email: owner.email } });
    }
  }
  function event(recipients, verdict = 'PASS') {
    return { Records: [{ eventSource: 'aws:ses', ses: {
      mail: { destination: ['support@awsday.org'], source: 'bounce@example.org',
        messageId: 'ses-object', timestamp: '2026-12-22T05:45:00.000Z' },
      receipt: { recipients, virusVerdict: { status: verdict }, spamVerdict: { status: 'PASS' } },
    } }] };
  }
  const bucket = { async raw(id) {
    assert.equal(id, 'ses-object');
    return Buffer.from([
      'From: Ada <ada@example.org>', 'To: halifax@awsday.org', 'X-Original-To: support@awsday.org',
      'Subject: =?UTF-8?Q?Meet_at_the_caf=C3=A9?=', 'Message-ID: <one@example.org>',
      'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=test', '',
      '--test', 'Content-Type: text/html; charset=utf-8', '',
      '<p>Meet at nine.</p><script>testBad()</script><img src="https://example.org/track">',
      '--test', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename=notes.txt',
      'Content-Transfer-Encoding: base64', '', 'V2VsY29tZQ==',
      '--test', 'Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=malware.exe',
      '', 'unsafe', '--test--', '',
    ].join('\r\n'));
  } };
  return { ...api, store, out, scope, owner, event, seed, bucket };
}

test('only a valid city slug can be a From address or SMTP destination', () => {
  for (const slug of ['support', 'SUPPORT', 'events', 'postmaster', 'unsafe@foo', 'abc@awsday.org\n', '../test', 'a+b', 'www']) {
    assert.equal(cityMailAddress(slug), null);
    assert.equal(mailCity(slug + '@awsday.org'), null);
  }
  assert.equal(mailCity('ottawa@awsday.org.evil.example'), null);
  assert.equal(mailCity('Ottawa@awsday.org'), 'ottawa');
  assert.throws(() => sesMessage('events@awsday.org', { from: 'support@awsday.org' }));
});

test('receipt uses the SES envelope, deduplicates mail, and isolates attachments and archives', async () => {
  const services = fixture();
  const { seed, event, owner, scope, mailbox, mailFiles } = services;
  await seed();
  const receipt = event(['OTTAWA@awsday.org', 'unknown@awsday.org', 'support@awsday.org']);
  assert.deepEqual((await runWorker(receipt, services)).receipts[0], { delivered: 1, duplicates: 0, unmatched: 1 });
  assert.equal((await runWorker(receipt, services)).receipts[0].duplicates, 1);
  assert.equal((await mailbox.view(owner, { ...scope, slug: 'halifax' })).counts.inbox, 0);
  const view = await mailbox.view(owner, scope);
  assert.equal(view.counts.inbox, 1);
  const { messages } = await mailbox.view(owner, { ...scope, id: view.items[0].id });
  const [message] = messages;
  assert.equal(message.from, 'ada@example.org');
  assert.equal(message.subject, 'Meet at the café');
  assert.match(message.body, /Meet at nine/);
  assert.match(message.body, /1 unsupported/);
  assert.doesNotMatch(message.body, /testBad|<script|track/);
  assert.equal(message.attachments.length, 1);
  const file = { ...scope, id: message.attachments[0].id };
  const download = query => mailFiles.handle(mailbox, owner, query, false);
  assert.equal((await download(file)).data, 'V2VsY29tZQ==');
  await assert.rejects(download({ ...file, slug: 'halifax' }), { status: 404 });
  await assert.rejects(download({ ...file, edition: '2029' }), { status: 409 });
  await assert.rejects(mailFiles.handle(mailbox, { email: 'ada@example.org' }, file, false), { status: 403 });
  await assert.rejects(mailFiles.handle(mailbox, owner, { ...scope, name: 'fake.pdf', data: 'ZmFrZQ==' }, true), { status: 400 });
  await assert.rejects(mailFiles.handle(mailbox, owner, { ...scope, name: 'big.txt', data: 'a'.repeat(3_000_000) }, true), { status: 413 });
});

test('filtered mail and invalid events cannot reach the mailbox, scheduler is separate from HTTP', async () => {
  const services = fixture();
  services.bucket.raw = () => { throw new Error('Must not read object'); };
  const { event } = services;
  assert.equal((await runWorker(event(['support@awsday.org']), services)).receipts[0].ignored, 'not-city');
  assert.equal((await runWorker(event(['ottawa@awsday.org'], 'FAIL'), services)).receipts[0].ignored, 'filtered');
  await assert.rejects(runWorker({ requestContext: {}, body: JSON.stringify(event(['ottawa@awsday.org'])) }, services));
  const res = await runWorker({ source: 'aws.events', 'detail-type': 'Scheduled Event' }, services);
  assert.equal(res.mailbox.batches, 0);
  assert.equal(res.digest.sent, 0);
  for (const path of ['/api/mailbox', '/api/mail-attachment']) {
    assert.equal((await services.handle(new Request('https://awsday.org' + path))).status, 401);
  }
});

test('outbound delivery isolates recipients, preserves reply IDs and uses the city sender', () => {
  const data = sesMessage('events@awsday.org', {
    from: 'ottawa@awsday.org', to: 'ada@example.org', subject: 'Re: Café', body: 'Thank you!',
    inReplyTo: 'one@example.org', references: ['earlier@example.org', 'bad\r\nTo: other@example.org'],
    attachments: [{ name: 'notes.txt', type: 'text/plain', bytes: Buffer.from('My notes') }],
  });
  assert.deepEqual(data.ReplyToAddresses, ['ottawa@awsday.org']);
  assert.equal(data.FromEmailAddress, 'ottawa@awsday.org');
  assert.deepEqual(data.Destination, { ToAddresses: ['ada@example.org'] });
  assert.deepEqual(data.Content.Simple.Headers, [
    { Name: 'In-Reply-To', Value: '<one@example.org>' },
    { Name: 'References', Value: '<earlier@example.org> <one@example.org>' },
  ]);
  assert.equal(data.Content.Simple.Attachments[0].RawContent.toString(), 'My notes');
});
