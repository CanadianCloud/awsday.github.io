import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Problem, emailAddress } from './event.mjs';
import { WriteConflict } from './storage.mjs';

const signInLifetime = 12 * 60;
const sessionLifetime = 12 * 60 * 60;
const codeCooldown = 45;

export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const seconds = () => Math.floor(Date.now() / 1000);

export function createAuth({ store, mailer, admins, masterAdminEmail, loginSecret, secureCookies }) {
  if (typeof loginSecret !== 'string' || Buffer.byteLength(loginSecret) < 32) {
    throw new Error('PLATFORM_LOGIN_SECRET must contain at least 32 bytes.');
  }
  const adminAddresses = new Set(admins.map(emailAddress));
  const masterAddress = masterAdminEmail ? emailAddress(masterAdminEmail) : null;
  function identity(email) {
    const masterAdmin = email === masterAddress;
    return { email, masterAdmin, admin: masterAdmin || adminAddresses.has(email) };
  }
  const cookieName = secureCookies ? '__Host-awsday' : 'awsday_session';
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${secureCookies ? '; Secure' : ''}`;
  const tokenFor = (request) => request.headers.get('cookie')?.split(';').map((value) => value.trim())
    .find((value) => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);

  function otpDigest(email, code, challenge) {
    return createHmac('sha256', loginSecret).update(`${email}\n${challenge}\n${code}`).digest('hex');
  }

  async function takeLimit(name, identifier, maximum, window = 3600) {
    const cutoff = (Math.floor(seconds() / window) + 1) * window;
    const pk = 'LIMIT';
    const sk = `${name}#${hash(identifier)}#${cutoff}`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await store.get(pk, sk);
      if (existing?.count >= maximum) throw new Problem(429, 'Too many requests. Please try again later.');
      try {
        await store.write({ pk, sk, version: existing?.version ?? null, item: {
          count: (existing?.count ?? 0) + 1,
          expiresAt: cutoff + 60,
          version: randomUUID(),
        } });
        return;
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
      }
    }
    throw new Problem(429, 'Too many requests. Please try again later.');
  }

  async function login({ email: suppliedEmail }, clientIp) {
    const email = emailAddress(suppliedEmail);
    if (clientIp) await takeLimit('login-ip', clientIp, 50);
    const pk = 'SIGNIN';
    const sk = hash(email);
    const existing = await store.get(pk, sk);
    const now = seconds();
    if (existing?.createdAt + codeCooldown > now) {
      throw new Problem(429, 'Wait 45 seconds before requesting another code.');
    }
    await takeLimit('login-address', email, 6);
    const version = randomUUID();
    const challenge = randomBytes(24).toString('hex');
    const code = randomInt(0, 100_000_000).toString().padStart(8, '0');
    await store.write({ pk, sk, version: existing?.version ?? null, item: {
      createdAt: now,
      expiresAt: now + signInLifetime,
      attempts: 0,
      challenge,
      proof: otpDigest(email, code, challenge),
      version,
    } });
    try {
      await mailer.send({
        to: email,
        subject: 'Your AWS Day sign-in code',
        body: `Your AWS Day sign-in code is ${code}. It works once and expires in 12 minutes.\n\nIf you did not request this code, you can ignore this email.`,
      });
    } catch {
      try {
        await store.write({ pk, sk, version });
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
      }
      throw new Problem(503, 'The sign-in email could not be sent. Try again shortly.');
    }
    return { requested: true, expiresIn: signInLifetime };
  }

  async function verify({ email: suppliedEmail, code }, clientIp) {
    const email = emailAddress(suppliedEmail);
    const invalidCode = () => new Problem(401, 'This code is invalid or expired. Request a new code and try again.');
    if (clientIp) await takeLimit('verify-ip', clientIp, 150);
    if (typeof code !== 'string' || !/^\d{8}$/.test(code.trim())) throw invalidCode();
    const pk = 'SIGNIN';
    const sk = hash(email);
    const record = await store.get(pk, sk);
    if (!record || record.expiresAt <= seconds() || record.attempts >= 6) throw invalidCode();
    const actual = otpDigest(email, code.trim(), record.challenge);
    const matches = timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(record.proof, 'hex'));
    try {
      if (!matches) {
        await store.write({ pk, sk, version: record.version, item: {
          ...record,
          attempts: record.attempts + 1,
          version: randomUUID(),
        } });
      } else {
        const token = randomBytes(32).toString('base64url');
        await store.write(
          { pk, sk, version: record.version },
          { pk: 'SESSION', sk: hash(token), version: null, item: { email, expiresAt: seconds() + sessionLifetime } },
        );
        return { user: identity(email), cookie: cookie(token, sessionLifetime) };
      }
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
    throw invalidCode();
  }

  async function session(request) {
    const token = tokenFor(request);
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
    const record = await store.get('SESSION', hash(token));
    return (record && record.expiresAt > seconds())
      ? identity(record.email)
      : null;
  }

  async function logout(request) {
    const token = tokenFor(request);
    if (token && /^[a-zA-Z0-9_-]{43}$/.test(token)) await store.write({ pk: 'SESSION', sk: hash(token) });
    return cookie('', 0);
  }

  return { login, verify, session, logout, takeLimit };
}
