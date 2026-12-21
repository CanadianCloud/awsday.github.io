import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuth, hash } from '../platform/auth.mjs';
import { createMemoryStore } from '../platform/storage.mjs';

const email = 'speaker@example.org';
const password = 'Correct storm cloud 🌤 cabin   ';
const admin = 'admin@example.org';
const master = 'super@example.org';
const ip = '127.0.0.1';
const status = number => error => error.status === number;
const makeRequest = ({ cookie }) => new Request('https://awsday.org/api/password', { headers: { cookie: cookie.split(';')[0] } });

async function setup() {
  const store = createMemoryStore();
  const mailbox = [];
  const options = {
    store, admins: [admin], masterAdminEmail: master, secureCookies: true, loginSecret: 'long-code-secret-for-verified-session-tests',
    mailer: { async send(message) { mailbox.push(message); } },
  };
  const auth = createAuth(options);
  async function verify(address) {
    await auth.login({ email: address }, ip);
    const code = mailbox.at(-1).body.match(/\b\d{8}\b/)[0];
    return makeRequest(await auth.verify({ email: address, code }, ip));
  }
  const req = await verify(email);
  const user = await auth.session(req);
  return { auth, store, verify, req, user, options };
}

test('password setup requires recent email verification and stores only a salted verifier', async () => {
  const { auth, req, user, store } = await setup();
  assert.deepEqual(await auth.passwordStatus(user), { allowed: true, enabled: false, verified: true, version: null });
  for (const weak of ['short', '000000000000000', email, 'password123456789', '🌩'.repeat(14), '💧'.repeat(257)]) {
    await assert.rejects(auth.passwordChange(req, user, { action: 'set', password: weak }), status(400));
  }
  await auth.passwordChange(req, user, { action: 'set', password });
  const record = await store.get('PASSWORD', hash(email));
  assert.ok(record.salt && record.digest);
  assert.ok(!JSON.stringify(record).includes(password));
  const previous = await auth.passwordStatus(user);
  assert.equal(previous.enabled, true);
  assert.ok(!JSON.stringify(previous).includes(record.digest));
  await assert.rejects(auth.passwordLogin({ email, password: password.trim() }, ip), status(401));
  const login = await auth.passwordLogin({ email, password }, ip);
  assert.match(login.cookie, /HttpOnly; SameSite=Lax; Secure/);
  const signin = makeRequest(login);
  const person = await auth.session(signin);
  assert.equal(person.email, email);
  assert.equal((await auth.passwordStatus(person)).verified, false);
  await assert.rejects(auth.passwordChange(signin, person, { action: 'remove', version: previous.version }), status(403));
  await auth.passwordChange(req, user, { action: 'set', password, version: previous.version });
  const next = await store.get('PASSWORD', hash(email));
  assert.notEqual(next.salt, record.salt);
  assert.notEqual(next.digest, record.digest);
  assert.equal(await auth.session(signin), null);
  assert.equal((await auth.session(req)).email, email);
  await assert.rejects(auth.passwordChange(req, user, { action: 'remove', version: previous.version }), status(409));
  const active = makeRequest(await auth.passwordLogin({ email, password }, ip));
  await auth.passwordChange(req, user, { action: 'remove', version: next.version });
  assert.equal(await auth.session(active), null);
  assert.equal(await store.get('PASSWORD', hash(email)), null);
  await assert.rejects(auth.passwordLogin({ email, password }, ip), status(401));
});

test('administrators always need email codes, including after account promotion', async () => {
  const { auth, req, user, verify, options } = await setup();
  for (const address of [admin, master]) {
    const session = await verify(address);
    const account = await auth.session(session);
    assert.deepEqual(await auth.passwordStatus(account), { allowed: false });
    await assert.rejects(auth.passwordChange(session, account, { action: 'set', password }), status(403));
  }
  await auth.passwordChange(req, user, { action: 'set', password });
  const active = makeRequest(await auth.passwordLogin({ email, password }, ip));
  const promoted = createAuth({ ...options, admins: [email] });
  assert.equal(await promoted.session(active), null);
  await assert.rejects(promoted.passwordLogin({ email, password }, ip), status(401));
});

test('stale or logged-out code sessions cannot change credentials and login limits apply by address and IP', async () => {
  const { auth, store, req, user } = await setup();
  const [active] = await store.list('SESSION');
  await store.write({ pk: active.pk, sk: active.sk, item: { ...active, verifiedAt: active.verifiedAt - 901 } });
  await assert.rejects(auth.passwordChange(req, user, { action: 'set', password }), status(403));
  await auth.logout(req);
  await assert.rejects(auth.passwordChange(req, user, { action: 'set', password }), status(403));
  for (let i = 0; i < 10; i++) await assert.rejects(auth.passwordLogin({ email }, ip), status(401));
  await assert.rejects(auth.passwordLogin({ email }, '127.0.0.2'), status(429));
  for (let i = 0; i < 40; i++) await assert.rejects(auth.passwordLogin({ email: i + '@example.org' }, ip), status(401));
  await assert.rejects(auth.passwordLogin({ email: 'next@example.org' }, ip), status(429));
});
