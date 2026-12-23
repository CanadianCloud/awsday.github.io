import { randomBytes } from 'node:crypto';
import PostalMime from 'postal-mime';
import { convert } from 'html-to-text';
import { createAwsService } from './service.mjs';
import { createMailBucket } from './mail-files.mjs';
import { mailCity } from './mail-address.mjs';
import { Problem, emailAddress } from './event.mjs';

// This Lambda has no HTTP trigger, user sessions, OAuth credentials or public URL.
// Only SES supplies the SMTP envelope. Do not use To/Cc, X-Original-To or a subject
// to choose an event, even when the message arrived through Workspace split delivery.
function messageIds(raw) {
  return (String(raw || '').match(/<[^<>\s]{1,300}>/g) || []).slice(-12).map(id => id.slice(1, -1));
}

export async function deliverReceipt(ses, { bucket, mailbox, mailFiles }) {
  const { mail, receipt } = ses;
  const key = mail.messageId;
  if (!/^[a-zA-Z0-9_-]{1,150}$/.test(key)) throw new Error('Missing SES object id.');
  const targets = new Set(receipt.recipients.map(mailCity).filter(Boolean));
  if (!targets.size) return { ignored: 'not-city' };
  if (receipt.virusVerdict?.status !== 'PASS' || receipt.spamVerdict?.status === 'FAIL') {
    return { ignored: 'filtered' };
  }

  const raw = await bucket.raw(key);
  let parsed;
  if (raw) {
    parsed = await PostalMime.parse(raw, { maxHeadersSize: 256 * 1024, maxNestingDepth: 24, maxPartCount: 150,
      forceRfc822Attachments: true, maxRfc822NestingDepth: 2 });
  } else {
    parsed = { from: { address: mail.source }, subject: mail.commonHeaders?.subject,
      text: '[This message exceeds the 12 MB inbound limit. Ask the sender for a smaller copy.]' };
  }
  let from;
  try {
    from = emailAddress(parsed.from?.address || mail.source);
  } catch (error) {
    if (error instanceof Problem) return { ignored: 'invalid-sender' };
    throw error;
  }
  const metadata = {
    from, subject: parsed.subject, receivedAt: mail.timestamp,
    messageId: messageIds(parsed.messageId)[0] || key + '@inbound.awsday.org',
    references: messageIds(parsed.references), inReplyTo: messageIds(parsed.inReplyTo).at(-1),
  };
  const text = String(parsed.text?.trim() || (parsed.html && convert(parsed.html, {
    wordwrap: false, limits: { maxInputLength: 1_000_000, maxDepth: 40, maxChildNodes: 4000 },
    selectors: [{ selector: 'img', format: 'skip' }, { selector: 'a', options: { hideLinkHrefIfSameAsText: true } }],
  })) || '').replaceAll('\0', '').trim();
  const summary = { delivered: 0, duplicates: 0, unmatched: 0 };
  for (const slug of targets) {
    const edition = await mailbox.incomingEdition({ slug, ...metadata });
    if (edition === null) { summary.unmatched++; continue; }
    const { attachments, omitted } = await mailFiles.incoming(slug, edition, parsed.attachments ?? []);
    const warnings = [
      ...(receipt.dmarcVerdict?.status === 'FAIL' ? ['Sender authentication failed. Verify the sender independently.'] : []),
      ...(omitted ? [omitted + ' unsupported or oversized attachment(s) omitted.'] : []),
      ...(text.length > 59000 ? ['Only the first 59,000 characters are shown.'] : []),
    ];
    const body = [...warnings.map(note => '[' + note + ']'), text.slice(0, 59000) || '(No message text)'].join('\n\n');
    const result = await mailbox.receive({ slug, edition, ...metadata, attachments, body });
    summary[result.duplicate ? 'duplicates' : 'delivered']++;
  }
  return summary;
}

let pending;
async function load() {
  // The background worker never accepts web logins. It has no access to the web
  // signing key. Its isolated ephemeral key cannot sign a production session.
  const service = await createAwsService({ ...process.env, PLATFORM_LOGIN_SECRET: randomBytes(32).toString('hex') });
  const bucket = await createMailBucket(process.env.PLATFORM_MAIL_BUCKET);
  return { ...service, bucket };
}

export async function runWorker(event, services, remaining = () => 105000) {
  if (event?.source === 'aws.events' && event['detail-type'] === 'Scheduled Event') {
    const mailbox = await services.mailbox.tick({ deadline: Date.now() + Math.min(38000, remaining() - 10000) });
    const digest = await services.digest.flush({ limit: 100, deadline: Date.now() + remaining() - 25000 });
    const alerts = await services.alerts.flush({ deadline: Date.now() + remaining() - 5000 });
    return { mailbox, digest, alerts };
  }
  if (!Array.isArray(event?.Records) || !event.Records.length || !event.Records.every(r => r.eventSource === 'aws:ses' && r.ses?.receipt)) {
    throw new Error('Unsupported mail worker invocation.');
  }
  const results = [];
  for (const record of event.Records) results.push(await deliverReceipt(record.ses, services));
  return { receipts: results };
}

export async function handler(event, context) {
  try {
    pending ??= load().catch(error => { pending = null; throw error; });
    const result = await runWorker(event, await pending, () => context.getRemainingTimeInMillis());
    console.info('AWS Day mail worker', JSON.stringify(result));
    return result;
  } catch (error) {
    // Do not log private sender, recipient or message contents.
    console.error('AWS Day mail processing failed', error?.name);
    throw new Error('Mail worker failed. See the private failure queue.');
  }
}
