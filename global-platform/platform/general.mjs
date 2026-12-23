import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { Problem, applicationRole, emailAddress, roles, text } from './event.mjs';
import { must } from './editions.mjs';
import { validateLocations } from './alert-places.mjs';
import { WriteConflict } from './storage.mjs';

const token = () => randomBytes(32).toString('base64url');
const subscriberKey = email => ({ pk: 'ALERT_SUBSCRIBERS', sk: hash(email) });
const indexKey = (email, role) => ({ pk: 'USER#' + hash(email), sk: 'GENERAL#' + role });
const challengeKey = (email, role) => ({ pk: 'GENERAL_CHALLENGE', sk: hash(email) + '#' + role });
const erase = ({ pk, sk, version }) => ({ pk, sk, version });
const stale = 'This application changed. Sign in to view your current application.';
const expired = 'This confirmation link has expired or was already used.';

function fields(raw) {
  const role = applicationRole(raw.role);
  const email = emailAddress(raw.email);
  const name = text(raw.name, 'name', 160, true);
  const title = role === 'volunteer' ? '' : text(raw.title, role === 'sponsor' ? 'company name' : 'talk title', 180, true);
  const track = role === 'speaker' ? text(raw.track, 'track', 80) : '';
  must(!/[\p{Cc}\u2028\u2029]/u.test(name + title + track), 400, 'Use one line for names, titles and tracks.');
  const details = text(raw.details, role === 'speaker' ? 'abstract' : 'details', 3500, role === 'speaker');
  const locations = validateLocations(raw.locations);
  must(raw.consent === true, 400, 'Confirm that matching organizers can review this application and invite you.');
  return { email, role, name, title, details, track, locations, alertsEnabled: raw.alertsEnabled === true };
}

// A directory record is per role. Email notifications use one private delivery
// record per account, so a general application never replaces another role.
export function createGeneral({ store, auth, mailer, now, publicDomain }) {
  const read = ({ pk, sk }) => store.get(pk, sk);
  const seconds = () => Math.floor(now().getTime() / 1000);

  async function lookup(email, role) {
    const ref = await read(indexKey(email, role));
    if (!ref) return null;
    const row = await store.get('GENERAL#' + role, ref.id);
    return row?.email === email && row.role === role ? row : null;
  }

  function own(row, subscription) {
    if (!row) return null;
    const { id, role, name, title, details, track, locations, version, updatedAt } = row;
    return { id, role, name, title, details, track, locations, version, updatedAt,
      alertsEnabled: !!subscription?.preferences.roles[role] };
  }

  async function mine(user) {
    const [subscription, ...rows] = await Promise.all([
      read(subscriberKey(user.email)), ...roles.map(role => lookup(user.email, role)),
    ]);
    return rows.filter(Boolean).map(row => own(row, subscription));
  }

  async function view(user, role) {
    applicationRole(role);
    if (!user) return { email: '', application: null };
    const [row, subscription] = await Promise.all([lookup(user.email, role), read(subscriberKey(user.email))]);
    return { email: user.email, application: own(row, subscription) };
  }

  async function alertWrites({ email, role, locations, alertsEnabled }, timestamp) {
    const key = subscriberKey(email);
    const old = await read(key);
    const selected = { ...old?.preferences.roles };
    if (alertsEnabled) selected[role] = locations;
    else if (selected[role]) delete selected[role];
    else return [];
    if (!Object.keys(selected).length) return [erase(old), { pk: 'ALERT_UNSUBSCRIBE', sk: hash(old.unsubscribeKey) }];
    const unsubscribeKey = old?.unsubscribeKey || token();
    return [
      { ...key, version: old?.version ?? null, item: {
        email, unsubscribeKey, createdAt: old?.createdAt || timestamp, version: randomUUID(),
        preferences: { roles: selected, triggers: ['city', 'date', 'open', 'reminder'] },
      } },
      ...(!old ? [{ pk: 'ALERT_UNSUBSCRIBE', sk: hash(unsubscribeKey), version: null,
        item: { target: key.sk, version: randomUUID() } }] : []),
    ];
  }

  async function unsubscribe(key) {
    must(typeof key === 'string' && /^[\w-]{43}$/.test(key), 400, 'Invalid unsubscribe link.');
    const link = await store.get('ALERT_UNSUBSCRIBE', hash(key));
    if (link) {
      const current = await store.get('ALERT_SUBSCRIBERS', link.target);
      if (current?.unsubscribeKey === key) await store.write(erase(link), erase(current));
    }
    return { removed: true };
  }

  async function commit(profile, revision, withdraw = false, proof) {
    const { email, role, alertsEnabled, ...data } = profile;
    const index = indexKey(email, role);
    const timestamp = now().toISOString();
    // Concurrent confirmations for different roles share only the delivery
    // record. Retry that merge without weakening the application version check.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await lookup(email, role);
      must((current?.version ?? null) === revision && (!withdraw || current), 409, stale);
      const id = current?.id || randomUUID();
      const version = randomUUID();
      const item = withdraw ? undefined : {
        ...data, id, role, email, version, createdAt: current?.createdAt || timestamp, updatedAt: timestamp, consentAt: timestamp,
      };
      const delivery = await alertWrites(profile, timestamp);
      try {
        await store.write(
          { ...index, version: revision, item: withdraw ? undefined : { id, version } },
          { pk: 'GENERAL#' + role, sk: id, version: revision, item },
          { ...challengeKey(email, role), version: proof?.version },
          ...(proof ? [erase(proof)] : []), ...delivery,
        );
        return withdraw ? { withdrawn: true } : { saved: true };
      } catch (error) {
        if (!(error instanceof WriteConflict) || attempt === 2) throw error;
      }
    }
  }

  async function request(profile, ip) {
    const { email, role } = profile;
    if (ip) await auth.takeLimit('general-ip', ip, 40);
    await auth.takeLimit('general-email', email, 8);
    const secret = token();
    const version = randomUUID();
    const expiresAt = seconds() + 1800;
    const pending = { pk: 'GENERAL_PENDING', sk: hash(secret) };
    const challenge = challengeKey(email, role);
    await store.write(
      { ...pending, version: null, item: { profile, version, expiresAt } },
      { ...challenge, item: { version, expiresAt } },
    );
    try {
      await mailer.send({ to: email, subject: 'Confirm your AWS Day ' + role + ' application',
        body: 'Review your general ' + role + ' application and the locations you selected. Confirm only if you submitted it.\n\n' +
          'https://' + publicDomain + '/#confirm/' + secret + '\n\nThis link expires in 30 minutes. It cannot sign you in or replace an existing application. If you didn’t apply, ignore this message.' });
    } catch {
      await store.write({ ...pending, version });
      throw new Problem(503, 'We could not send the confirmation email. Please try again.');
    }
    return { verificationRequired: true };
  }

  async function act(user, body, ip) {
    if (body.action === 'preview' || body.action === 'confirm') {
      must(typeof body.token === 'string' && /^[\w-]{43}$/.test(body.token), 400, expired);
      const proof = await store.get('GENERAL_PENDING', hash(body.token));
      must(proof?.expiresAt > seconds(), 410, expired);
      const { profile } = proof;
      const challenge = await read(challengeKey(profile.email, profile.role));
      must(challenge?.version === proof.version, 410, expired);
      must(!user || user.email === profile.email, 403, 'Sign out of the other account before confirming.');
      if (body.action === 'preview') return profile;
      return commit(profile, null, false, proof);
    }
    if (body.action === 'withdraw') {
      must(user, 401, 'Sign in to withdraw your application.');
      return commit({ email: user.email, role: applicationRole(body.role) }, body.version, true);
    }
    must(body.action === 'save', 400, 'Choose an application action.');
    const profile = fields(body);
    if (!user) return request(profile, ip);
    must(user.email === profile.email, 403, 'Use your signed-in email address.');
    await auth.takeLimit('general-save', user.email, 60);
    return commit(profile, body.version ?? null);
  }

  return { mine, view, act, unsubscribe };
}
