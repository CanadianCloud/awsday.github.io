import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { hash } from './auth.mjs';
import { Problem, emailAddress, roles } from './event.mjs';
import { WriteConflict } from './storage.mjs';
import { validateLocations } from './alert-places.mjs';

const subscribers = 'ALERT_SUBSCRIBERS';
const unsubscribeKeys = 'ALERT_UNSUBSCRIBE';
const secret = () => randomBytes(32).toString('base64url');
const invalidCode = () => new Problem(401, 'This alert code is invalid or expired. Request a new code.');
const expired = () => new Problem(401, 'Verify your email again to change your alerts.');
const changed = () => new Problem(409, 'Your alerts changed. Verify your email again to see your latest settings.');
const remove = ({ pk, sk, version }) => ({ pk, sk, version });

function preferences(input) {
  const selected = input?.roles;
  if (!selected || typeof selected !== 'object' || Array.isArray(selected) || !Object.keys(selected).length ||
    Object.keys(selected).some(role => !roles.includes(role))) {
    throw new Problem(400, 'Choose at least one role for your alerts.');
  }
  const triggers = input.triggers;
  if (!Array.isArray(triggers) || !triggers.length || triggers.length > 3 ||
    triggers.some(value => !['city', 'open', 'reminder'].includes(value))) {
    throw new Problem(400, 'Choose when you want to receive alerts.');
  }
  return {
    roles: Object.fromEntries(Object.entries(selected).map(([role, places]) => [role, validateLocations(places)])),
    triggers: [...new Set(triggers)],
  };
}

// Separate from portal sign-in. Even an administrator's code can grant only
// one change to that address's own alert preferences.
export function createSubscriptions({ store, mailer, auth, loginSecret, now = () => new Date() }) {
  const seconds = () => Math.floor(now().getTime() / 1000);
  const digest = value => createHmac('sha256', loginSecret).update('awsday-alerts\n' + value).digest('base64url');

  async function request(email, ip) {
    if (ip) await auth.takeLimit('alert-request-ip', ip, 50);
    const pk = 'ALERT_CODE';
    const sk = hash(email);
    const previous = await store.get(pk, sk);
    const at = seconds();
    if (previous?.at + 45 > at) throw new Problem(429, 'Wait 45 seconds before requesting another code.');
    await auth.takeLimit('alert-request-address', email, 6);
    const code = randomInt(100_000_000).toString().padStart(8, '0');
    const challenge = randomUUID();
    const proof = digest([email, challenge, code].join('\n'));
    await store.write({ pk, sk, version: previous?.version ?? null, item: {
      version: challenge, challenge, at, expiresAt: at + 720, attempts: 0, proof,
    } });
    try {
      await mailer.send({
        to: email, subject: 'Your AWS Day opportunity alerts code',
        body: 'Your AWS Day alerts code is ' + code + '. It expires in 12 minutes.\n\n' +
          'Enter this code to manage your opportunity alerts. If you didn’t request it, ignore this email. Your settings won’t change.',
      });
    } catch {
      try {
        await store.write({ pk, sk, version: challenge });
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
      }
      throw new Problem(503, 'We couldn’t send the verification email. Try again shortly.');
    }
    return { requested: true };
  }

  async function verify(email, code, ip) {
    if (ip) await auth.takeLimit('alert-verify-ip', ip, 150);
    if (typeof code !== 'string' || !/^\d{8}$/.test(code.trim())) throw invalidCode();
    const sk = hash(email);
    const row = await store.get('ALERT_CODE', sk);
    if (!row?.proof || row.expiresAt <= seconds() || row.attempts >= 6) throw invalidCode();
    const actual = digest([email, row.challenge, code.trim()].join('\n'));
    try {
      if (!timingSafeEqual(Buffer.from(actual), Buffer.from(row.proof))) {
        await store.write({ ...remove(row), item: { ...row, attempts: row.attempts + 1, version: randomUUID() } });
        throw invalidCode();
      }
      const current = await store.get(subscribers, sk);
      // One edit session per address prevents an earlier signup tab from
      // re-enrolling someone after they subscribe and then unsubscribe.
      const selector = digest('edit\n' + email);
      const token = selector + secret();
      await store.write(
        { ...remove(row), item: { version: randomUUID(), at: row.at, expiresAt: row.expiresAt } },
        { pk: 'ALERT_EDIT', sk: selector, item: {
          version: hash(token), email, revision: current?.version ?? null, expiresAt: seconds() + 1200,
        } },
      );
      return { token, preferences: current?.preferences ?? null };
    } catch (error) {
      if (error instanceof WriteConflict) throw invalidCode();
      throw error;
    }
  }

  async function edit({ token, action, consent, preferences: input }) {
    if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{86}$/.test(token)) throw expired();
    const session = await store.get('ALERT_EDIT', token.slice(0, 43));
    if (!session || session.expiresAt <= seconds() ||
      !timingSafeEqual(Buffer.from(hash(token)), Buffer.from(session.version))) throw expired();
    const sk = hash(session.email);
    const current = await store.get(subscribers, sk);
    if ((current?.version ?? null) !== session.revision) throw changed();
    if (action === 'remove') {
      if (!current) throw changed();
      await store.write(remove(session), remove(current), { pk: unsubscribeKeys, sk: hash(current.unsubscribeKey) });
      return { removed: true };
    }
    if (consent !== true) throw new Problem(400, 'Confirm that you want to receive email alerts.');
    const timestamp = now().toISOString();
    const item = {
      email: session.email, preferences: preferences(input), version: randomUUID(),
      createdAt: current?.createdAt ?? timestamp, consentAt: timestamp,
      unsubscribeKey: current?.unsubscribeKey ?? secret(),
    };
    await store.write(remove(session), { pk: subscribers, sk, version: session.revision, item },
      ...(!current ? [{ pk: unsubscribeKeys, sk: hash(item.unsubscribeKey), version: null,
        item: { target: sk, version: randomUUID() } }] : []));
    return { saved: true };
  }

  async function unsubscribe(key) {
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(key)) throw new Problem(400, 'Invalid unsubscribe link.');
    const link = await store.get(unsubscribeKeys, hash(key));
    if (link) {
      const current = await store.get(subscribers, link.target);
      if (current?.unsubscribeKey === key) await store.write(remove(link), remove(current));
    }
    // A repeated opt-out (including a link from a previous subscription)
    // discloses nothing and never affects a later enrollment.
    return { removed: true };
  }

  async function act(body, clientIp) {
    switch (body.action) {
      case 'request': return request(emailAddress(body.email), clientIp);
      case 'verify': return verify(emailAddress(body.email), body.code, clientIp);
      case 'save':
      case 'remove': return edit(body);
      case 'unsubscribe': return unsubscribe(body.key);
      default: throw new Problem(400, 'Choose an alert action.');
    }
  }

  return { act };
}
