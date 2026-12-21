import { createHash, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Problem, emailAddress } from './event.mjs';
import { WriteConflict } from './storage.mjs';

const signInLifetime = 12 * 60;
const sessionLifetime = 12 * 60 * 60;
const codeCooldown = 45;
const derive = promisify(scrypt);
const passwordSettings = { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const passwordVersion = 'scrypt-v1';
const codeRecent = record => !!record?.verifiedAt && record.verifiedAt + 900 > seconds() && record.method === 'code';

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
          { pk: 'SESSION', sk: hash(token), version: null, item: {
            email, expiresAt: seconds() + sessionLifetime, method: 'code', verifiedAt: seconds(), version: randomUUID(),
          } },
        );
        return { user: identity(email), cookie: cookie(token, sessionLifetime) };
      }
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
    throw invalidCode();
  }

  async function passwordLogin(body, clientIp) {
    const email = emailAddress(body.email);
    const user = identity(email);
    const invalid = () => new Problem(401, 'Unable to sign in with these details. You can always use an email code.');
    if (clientIp) await takeLimit('password-ip', clientIp, 50);
    await takeLimit('password-address', email, 10);
    if (typeof body.password !== 'string' || body.password.length > 512) throw invalid();
    const sk = hash(email);
    const record = await store.get('PASSWORD', sk);
    // Spend the same work on unregistered accounts and code-only administrators.
    const salt = record?.salt ?? randomBytes(16).toString('hex');
    const candidate = await derive(body.password.normalize('NFC'), salt, 32, passwordSettings);
    const expected = record ? Buffer.from(record.digest, 'hex') : Buffer.alloc(32);
    if (!timingSafeEqual(candidate, expected) || record?.algorithm !== passwordVersion || user.admin) throw invalid();
    const token = randomBytes(32).toString('base64url');
    try {
      await store.write(
        { pk: 'PASSWORD', sk, check: true, version: record.version },
        { pk: 'SESSION', sk: hash(token), version: null, item: {
          email, method: 'password', passwordVersion: record.version, expiresAt: seconds() + sessionLifetime, version: randomUUID(),
        } },
      );
    } catch (error) {
      if (error instanceof WriteConflict) throw invalid();
      throw error;
    }
    return { user, cookie: cookie(token, sessionLifetime) };
  }

  async function passwordStatus(user) {
    if (user.admin) return { allowed: false };
    const current = await store.get('PASSWORD', hash(user.email));
    return { allowed: true, verified: !!user.recentCode, enabled: !!current, version: current?.version ?? null };
  }

  async function passwordChange(request, user, body) {
    if (user.admin) throw new Problem(403, 'Administrators sign in with email codes.');
    const token = tokenFor(request);
    const verified = token && await store.get('SESSION', hash(token));
    if (!codeRecent(verified) || verified.email !== user.email || verified.expiresAt <= seconds()) {
      throw new Problem(403, 'Sign out and sign in with a new email code before managing a password.');
    }
    const sk = hash(user.email);
    const current = await store.get('PASSWORD', sk);
    if ((current?.version ?? null) !== (body.version ?? null)) {
      throw new Problem(409, 'Your password settings changed. Refresh and try again.');
    }
    const write = { pk: 'PASSWORD', sk, version: current?.version ?? null };
    if (body.action === 'set') {
      const password = typeof body.password === 'string' ? body.password.normalize('NFC') : '';
      const length = [...password].length;
      if (length < 15 || length > 256 || !password.isWellFormed()) {
        throw new Problem(400, 'Choose a password with 15 to 256 characters.');
      }
      const simple = password.normalize('NFKC').trim().toLowerCase();
      if (simple === user.email || simple === user.email.split('@')[0] ||
        /^(?:awsday|password|qwerty|letmein|abc|communityday)+[\d!@#$%* ]*$|^(.)\1*$/u.test(simple) ||
        '1234567890'.repeat(27).includes(simple)) {
        throw new Problem(400, 'Choose a less predictable password or a unique passphrase.');
      }
      await takeLimit('password-change', user.email, 10);
      const salt = randomBytes(16).toString('hex');
      const digest = await derive(password, salt, 32, passwordSettings);
      write.item = { version: randomUUID(), algorithm: passwordVersion, salt, digest: digest.toString('hex') };
    } else if (body.action !== 'remove' || !current) {
      throw new Problem(400, 'Choose a password setting.');
    }
    await store.write(write, { pk: 'SESSION', sk: hash(token), check: true, version: verified.version });
    return { enabled: !!write.item };
  }

  // Only the verified provider subject can select an existing link. A provider
  // email claim never participates in lookup or administrator authorization.
  async function federatedSession(subjectKey) {
    const link = await store.get('FEDERATED', subjectKey);
    if (!link?.version || !link.email || identity(link.email).admin) {
      throw new Problem(403, 'Use an email code to sign in.');
    }
    const token = randomBytes(32).toString('base64url');
    await store.write(
      { pk: 'FEDERATED', sk: subjectKey, version: link.version, check: true },
      { pk: 'SESSION', sk: hash(token), version: null, item: {
        email: link.email, method: 'federation', subjectKey, linkVersion: link.version,
        expiresAt: seconds() + sessionLifetime, version: randomUUID(),
      } },
    );
    return cookie(token, sessionLifetime);
  }

  async function session(request) {
    const token = tokenFor(request);
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
    const record = await store.get('SESSION', hash(token));
    if (!record || record.expiresAt <= seconds()) return null;
    const user = identity(record.email);
    if (record.method === 'password') {
      if (user.admin || !record.passwordVersion) return null;
      const credential = await store.get('PASSWORD', hash(record.email));
      if (credential?.version !== record.passwordVersion) return null;
    }
    if (record.method === 'federation') {
      if (user.admin || !record.subjectKey || !record.linkVersion) return null;
      const link = await store.get('FEDERATED', record.subjectKey);
      if (link?.version !== record.linkVersion || link.email !== record.email) return null;
    }
    Object.defineProperty(user, 'recentCode', { value: codeRecent(record) });
    if (user.recentCode) {
      Object.defineProperty(user, 'codeSession', {
        value: { pk: 'SESSION', sk: hash(token), version: record.version, check: true },
      });
    }
    return user;
  }

  async function logout(request) {
    const token = tokenFor(request);
    if (token && /^[a-zA-Z0-9_-]{43}$/.test(token)) await store.write({ pk: 'SESSION', sk: hash(token) });
    return cookie('', 0);
  }

  return { login, verify, session, logout, takeLimit, passwordLogin, passwordStatus, passwordChange, federatedSession };
}
