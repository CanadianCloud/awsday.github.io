import { hash } from './auth.mjs';
import { emailAddress, localClock, text, validateEvent } from './event.mjs';
import { editionOf, must } from './editions.mjs';

const currencies = new Set(Intl.supportedValuesOf('currency'));

// A public listing requires consent and committee approval of these exact fields.
export function sponsorPublic(row) {
  const { profile, sponsorship } = row;
  if (row.role !== 'sponsor' || row.status !== 'approved' || !profile?.consent || !sponsorship?.listed) return null;
  const { name, url, logoUrl } = profile;
  return { name, url, logoUrl, tier: sponsorship.tier };
}

export function agreementView(row, manager, user) {
  if (manager) return row;
  const { agreementDraft, assignment, ...shared } = row;
  if (!user || row.email !== user.email) {
    const { profile, sponsorship, agreements, ...basic } = shared;
    return basic;
  }
  return row.status === 'approved' && assignment ? { ...shared, assignment } : shared;
}

function line(value, name, length, required = true) {
  const result = text(value, name, length, required);
  must(!/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/u.test(result), 400, 'Use one line for ' + name + '.');
  return result;
}

function profileUpdate(row, body) {
  const name = line(body.name, 'company name', 160);
  const [listing] = validateEvent({ title: 'Listing', sponsors: [{ name, url: body.url, logoUrl: body.logoUrl }] }).sponsors;
  const profile = {
    name, url: listing.url, logoUrl: listing.logoUrl, consent: body.consent === true,
    billingName: line(body.billingName, 'billing name', 180),
    billingAddress: text(body.billingAddress, 'billing address', 600, true),
    billingEmail: emailAddress(body.billingEmail),
  };
  const changed = !profile.consent || ['name', 'url', 'logoUrl'].some(key => row.profile?.[key] !== profile[key]);
  if (changed && row.sponsorship?.listed) return { ...row, profile, sponsorship: { ...row.sponsorship, listed: false } };
  return { ...row, profile };
}

function packageUpdate(row, body, now) {
  const currency = text(body.currency, 'currency code', 3, true).toUpperCase();
  must(currencies.has(currency), 400, 'Use a currency code such as CAD, USD or EUR.');
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  const raw = text(body.amount, 'sponsorship amount', 16, true);
  const [whole, fraction = ''] = raw.split('.');
  must(/^\d{1,12}(?:\.\d+)?$/.test(raw) && fraction.length <= digits,
    400, 'Use a non-negative amount with up to ' + digits + ' decimal places for ' + currency + '.');
  // Store decimal text to avoid floating point rounding in the signed contract.
  const amount = whole.replace(/^0+(?=\d)/, '') + (digits ? '.' + fraction.padEnd(digits, '0') : '');
  const dueDate = text(body.dueDate, 'payment due date', 10, true);
  const parsed = Date.parse(dueDate + 'T00:00:00Z');
  must(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(dueDate) && Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === dueDate, 400, 'Enter a valid payment due date.');
  const tier = line(body.tier, 'sponsorship tier', 80, false);
  const previous = row.sponsorship;
  const listed = body.listed === true;
  must(!listed || row.profile?.consent, 409, 'Wait for the sponsor to approve their public profile.');
  const paid = body.paid === true;
  const sameAmount = previous?.amount === amount && previous.currency === currency;
  const paidAt = paid ? (sameAmount && previous.paidAt) || now.toISOString() : '';
  if (pending(row)) {
    must(sameAmount && previous.tier === tier && previous.dueDate === dueDate, 409,
      'Withdraw the unsigned contract before changing the sponsorship terms.');
  }
  return { ...row, sponsorship: { tier, amount, currency, dueDate, listed, paid, paidAt } };
}

function shiftUpdate(row, body, event, team) {
  const timezone = must(event.timezone, 409, 'Set the event time zone before assigning a shift.');
  const instant = localClock(timezone);
  const start = text(body.start, 'shift start', 16, true);
  const end = text(body.end, 'shift end', 16, true);
  const startAt = new Date(instant(start, 'shift start')).toISOString();
  const endAt = new Date(instant(end, 'shift end')).toISOString();
  must(startAt < endAt, 400, 'The shift must finish after it starts.');
  const lead = emailAddress(body.lead);
  must(team.some(person => person.email === lead), 400, 'Select a current committee member as the lead.');
  const assignment = {
    duty: line(body.duty, 'volunteer duty', 160), lead, start, end, startAt, endAt, timezone,
    location: line(body.location, 'meeting point', 250, false),
    instructions: text(body.instructions, 'shift notes', 2000),
  };
  return { ...row, assignment };
}

function pending(row) {
  const latest = row.agreements?.at(-1);
  return latest && !latest.signedBy && !latest.withdrawnBy ? latest : null;
}

// The document contains the exact text shown to both parties. It is independent
// of future edits to the event, sponsor profile, payment tracker or shift.
function prepare(row, city, event, terms) {
  const sponsor = row.role === 'sponsor';
  const version = (row.agreements?.length ?? 0) + 1;
  const lines = [
    sponsor ? 'Sponsorship contract' : 'Volunteer agreement',
    'Version ' + version,
    'Event • ' + line(event.title, 'event title', 120),
    'City • ' + city.slug + '.awsday.org',
    'Edition • ' + (event.startDate || (editionOf(city) === 'initial' ? 'First edition' : editionOf(city))),
    'Participant • ' + line(row.name, 'participant name', 160) + ' (' + row.email + ')',
  ];
  if (sponsor) {
    const payment = must(row.sponsorship, 409, 'Save the amount and due date before preparing a contract.');
    lines.push('Organization • ' + (row.profile?.billingName || line(row.title, 'organization', 180)));
    if (payment.tier) lines.push('Tier • ' + payment.tier);
    lines.push('Amount • ' + payment.currency + ' ' + payment.amount, 'Due • ' + payment.dueDate);
  } else {
    lines.push('', 'I agree to help at this event as a volunteer. I understand that this role is unpaid.');
  }
  lines.push('', 'Terms', terms);
  const document = lines.join('\n');
  return { version, document, digest: hash(document) };
}

function signature(user, body, document, now) {
  must(body.digest === document.digest, 409, 'The document changed. Read the latest version before signing.');
  must(body.consent === true, 400, 'Confirm that you agree to the terms and intend to sign electronically.');
  return {
    name: line(body.signature, 'full name for your signature', 160),
    email: user.email, at: now.toISOString(), consent: true, digest: document.digest,
  };
}

function updateDocument({ row, user, body, manager, city, event, now }) {
  const current = pending(row);
  const agreements = row.agreements ?? [];
  const { agreementDraft, ...rest } = row;
  if (body.action === 'signAgreement') {
    must(user.email === row.email, 403, 'Only the applicant can sign this copy.');
    must(current && current.issuedBy.email !== user.email, 409, 'There is no document awaiting your signature.');
    const signedBy = signature(user, body, current, now);
    return { ...rest, agreements: [...agreements.slice(0, -1), { ...current, signedBy }] };
  }
  must(manager && user.email !== row.email, 403, 'A different committee member must manage this agreement.');
  if (body.action === 'withdrawAgreement') {
    must(current && body.digest === current.digest, 409, 'Only the current unsigned copy can be withdrawn.');
    const withdrawnBy = { email: user.email, at: now.toISOString() };
    return { ...rest, agreements: [...agreements.slice(0, -1), { ...current, withdrawnBy }] };
  }
  must(!current, 409, 'Withdraw the unsigned copy before preparing a replacement.');
  if (body.action === 'prepareAgreement') {
    const terms = text(body.terms, 'terms', 12000, true).replace(/\r\n?/g, '\n');
    return { ...rest, agreementDraft: { ...prepare(row, city, event, terms), terms } };
  }
  must(body.action === 'issueAgreement', 400, 'Choose an agreement action.');
  must(agreementDraft, 409, 'Prepare the document before signing.');
  const copy = prepare(row, city, event, agreementDraft.terms);
  must(copy.digest === agreementDraft.digest, 409, 'Event or sponsor details changed. Prepare a new copy for review.');
  const issuedBy = signature(user, body, copy, now);
  return { ...rest, agreements: [...agreements, { ...copy, issuedBy }] };
}

export async function agreementUpdate(context) {
  const { user, body, manager, event, row, team, now } = context;
  must(['sponsor', 'volunteer'].includes(row.role), 400, 'Choose a sponsor or volunteer application.');
  // A logo submitted during review is private. It never creates a listing,
  // changes billing details or implies permission to publish the image.
  if (body.action === 'sponsorLogo') {
    must(row.role === 'sponsor' && row.email === user.email && !row.withdrawnAt &&
      ['submitted', 'shortlisted'].includes(row.status), 403, 'Only the pending sponsor can save this logo.');
    const [entry] = validateEvent({ title: 'Logo', sponsors: [{ name: 'Company', logoUrl: body.logoUrl }] }).sponsors;
    return { ...row, pendingLogoUrl: entry.logoUrl };
  }
  must(row.status === 'approved', 409, 'Only approved participants can complete onboarding.');
  switch (body.action) {
    case 'sponsorProfile':
      must(row.role === 'sponsor' && row.email === user.email, 403, 'Only the sponsor can edit this profile.');
      return profileUpdate(row, body);
    case 'sponsorship':
      must(manager && row.role === 'sponsor' && row.email !== user.email, 403, 'A sponsor lead must manage this sponsorship.');
      return packageUpdate(row, body, now);
    case 'assignment':
    case 'clearAssignment':
      must(manager && row.role === 'volunteer', 403, 'Volunteer management access is required.');
      return body.action === 'clearAssignment' ? { ...row, assignment: null } : shiftUpdate(row, body, event, team);
    default: {
      const updated = updateDocument(context);
      // Leave headroom for countersigning and later profile or review edits.
      if (body.action === 'prepareAgreement') {
        must(Buffer.byteLength(JSON.stringify(updated)) < 250_000, 413, 'The agreement history is full. Shorten the new terms.');
      }
      return updated;
    }
  }
}
