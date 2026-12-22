import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createAuth, hash } from '../platform/auth.mjs';
import { createFederation } from '../platform/federation.mjs';
import { createService } from '../platform/service.mjs';
import { createMemoryStore } from '../platform/storage.mjs';

const email = 'speaker@example.org';
const admin = 'admin@example.org';
const tenant = '726c6542-bc36-4423-89ea-6bead9943290';
const authority = 'https://login.microsoftonline.com/';
const googleIssuer = 'https://accounts.google.com';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const baseKey = { ...publicKey.export({ format: 'jwk' }), kid: 'provider-key', use: 'sig' };
const cookie = value => value.split(';')[0];
const isStatus = status => error => error.status === status;

async function setup() {
  let time = Math.floor(Date.now() / 1000);
  let answer;
  let challenge;
  let code;
  const store = createMemoryStore();
  const authOptions = { store, secureCookies: true, admins: [admin], loginSecret: 'session-verification-test-secret-only',
    mailer: { async send(message) { code = message.body.match(/\b\d{8}\b/)[0]; } } };
  const auth = createAuth(authOptions);
  async function verify(email) {
    await auth.login({ email });
    const result = await auth.verify({ email, code });
    const session = cookie(result.cookie);
    const request = new Request('https://awsday.org/', { headers: { cookie: session } });
    return { user: await auth.session(request), session, request };
  }

  const config = {
    google: { clientId: 'google-client', clientSecret: 'private-google-secret' },
    microsoft: { clientId: 'microsoft-client', clientSecret: 'private-ms-secret' },
  };
  let requests = 0;
  async function fetchImpl(url, options) {
    requests++;
    assert.equal(options.redirect, 'error');
    const provider = new URL(challenge.get('redirect_uri')).pathname.split('/').at(-1);
    const microsoft = provider === 'microsoft';
    if (options.method === 'POST') {
      assert.equal(url, microsoft ? authority + 'common/oauth2/v2.0/token' : 'https://oauth2.googleapis.com/token');
      assert.equal(options.body.get('code'), 'test-code');
      assert.equal(options.body.get('client_id'), config[provider].clientId);
      assert.equal(options.body.get('client_secret'), config[provider].clientSecret);
      assert.equal(options.body.get('redirect_uri'), challenge.get('redirect_uri'));
      assert.equal(challenge.get('code_challenge_method'), 'S256');
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge.get('code_challenge'));
      const header = encode({ kid: baseKey.kid, alg: 'RS256', ...answer.header });
      const payload = encode({
        iss: microsoft ? authority + tenant + '/v2.0' : googleIssuer, tid: tenant,
        sub: 'provider-stable-subject', aud: config[provider].clientId, nonce: challenge.get('nonce'),
        iat: time, exp: time + 3600, email, email_verified: true, ...answer.claims,
      });
      const data = header + '.' + payload;
      const signature = sign('RSA-SHA256', Buffer.from(data), privateKey);
      if (answer.tampered) signature[0] ^= 1;
      return Response.json({ id_token: data + '.' + signature.toString('base64url') });
    }
    assert.equal(url, microsoft ? authority + 'common/discovery/v2.0/keys' : 'https://www.googleapis.com/oauth2/v3/certs');
    return Response.json({ keys: [{ ...baseKey, issuer: authority + '{tenantid}/v2.0', ...answer.key }] });
  }
  const options = { store, auth, publicDomain: 'awsday.org', config: { ...config, fetchImpl }, now: () => new Date(time * 1000) };
  const federation = createFederation(options);
  async function begin(account, provider = 'google', variant = {}) {
    answer = variant;
    const start = await federation.start(account?.user ?? null, { provider, action: account ? 'link' : 'login' }, '127.0.0.1');
    assert.match(start.cookie, /^__Host-awsday-oauth=.+; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/);
    assert.doesNotMatch(start.data.url, /private-|@example|code_verifier/);
    const url = new URL(start.data.url);
    assert.equal(url.origin, provider === 'google' ? googleIssuer : 'https://login.microsoftonline.com');
    challenge = url.searchParams;
    assert.equal(challenge.get('scope'), provider === 'google' ? 'openid email' : 'openid');
    if (provider === 'microsoft') assert.equal(url.pathname, '/common/oauth2/v2.0/authorize');
    assert.equal(challenge.get('response_type'), 'code');
    const target = new URL(challenge.get('redirect_uri'));
    assert.equal(target.href, 'https://awsday.org/api/federation/callback/' + provider);
    target.searchParams.set('state', challenge.get('state'));
    target.searchParams.set('code', 'test-code');
    return (session = account?.session, binding = cookie(start.cookie), address = target) =>
      federation.callback(new Request(address, { headers: { cookie: [session, binding].filter(Boolean).join('; ') } }));
  }
  return { verify, auth, authOptions, federation, store, options, begin,
    challengeFor(url) { answer = {}; challenge = new URL(url).searchParams; return challenge; },
    advance(seconds) { time += seconds; }, count() { return requests; } };
}

function failed(response) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/organize/?federation=failed');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(!response.headers.getSetCookie().some(value => value.startsWith('__Host-awsday=')));
}

test('disabled or incomplete providers are hidden and administrators cannot connect', async () => {
  const { options, verify, federation } = await setup();
  const partial = createFederation({ ...options, config: { google: { clientId: 'incomplete' } } });
  assert.deepEqual(await partial.status(null), { providers: [] });
  await assert.rejects(partial.start(null, { provider: 'google', action: 'login' }), isStatus(400));
  const account = await verify(admin);
  assert.deepEqual(await federation.status(account.user), { providers: [] });
  await assert.rejects(federation.start(account.user, { provider: 'google', action: 'link' }), isStatus(403));
  await assert.rejects(federation.start(null, { provider: 'google', action: 'link' }), isStatus(403));
  await assert.rejects(federation.start(null, { provider: '__proto__', action: 'login' }), isStatus(400));
  assert.doesNotMatch(JSON.stringify(await federation.status(null)), /private-|clientSecret|clientId/);
});

for (const provider of ['google', 'microsoft']) {
  test(provider + ' requires explicit linking and invalidates all existing sessions on disconnect', async () => {
    const { verify, auth, authOptions, federation, begin, store } = await setup();
    const account = await verify(email);
    failed(await (await begin(null, provider))()); // Even a verified email match proves no existing link.
    const link = await begin(account, provider);
    assert.equal((await link()).headers.get('location'), '/organize/?federation=linked');
    failed(await link());
    const status = await federation.status(account.user);
    const connected = status.providers.find(item => item.id === provider);
    assert.ok(connected.linked && connected.version);
    await assert.rejects(begin(account, provider), isStatus(409));
    failed(await (await begin(await verify('another@example.org'), provider))());
    failed(await (await begin(null, provider, { claims: { sub: 'attacker' } }))());
    const login = await (await begin(null, provider, { claims: { email: admin } }))();
    assert.equal(login.headers.get('location'), '/organize/');
    const value = login.headers.getSetCookie().find(value => value.startsWith('__Host-awsday='));
    assert.match(value, /HttpOnly; SameSite=Lax; Secure/);
    const request = new Request('https://awsday.org/', { headers: { cookie: cookie(value) } });
    const user = await auth.session(request);
    assert.equal(user.email, email);
    assert.equal(user.recentCode, false);
    assert.equal(await createAuth({ ...authOptions, admins: [email] }).session(request), null);
    const body = { provider, action: 'unlink', version: connected.version };
    await assert.rejects(federation.start(user, body), isStatus(403));
    await assert.rejects(federation.start(account.user, { ...body, version: null }), isStatus(409));
    await assert.rejects(federation.start(account.user, { provider, action: 'login' }), isStatus(403));
    assert.equal((await federation.start(account.user, body)).data.unlinked, true);
    assert.equal(await auth.session(request), null);
    assert.ok(await auth.session(account.request));
    assert.deepEqual(await store.list('FEDERATED'), []);
    failed(await (await begin(null, provider))());
  });
}

test('state is browser-bound, session-bound, time-limited and single use', async () => {
  const { verify, auth, store, begin, count, advance } = await setup();
  const account = await verify(email);
  const second = await verify('other@example.org');
  failed(await (await begin(account))(account.session, ''));
  failed(await (await begin(account))(second.session));
  failed(await (await begin(null))(account.session));
  const expired = await begin(account);
  advance(601);
  failed(await expired());
  const switched = await begin(account);
  await auth.logout(account.request);
  failed(await switched());
  assert.equal(count(), 0);
  const attempt = await begin(second);
  const results = await Promise.all([attempt(), attempt()]);
  assert.equal(count(), 2);
  assert.deepEqual(results.map(item => item.headers.get('location')).sort(),
    ['/organize/?federation=failed', '/organize/?federation=linked']);
  const row = await store.get('SESSION', hash(second.session.split('=')[1]));
  assert.equal(row.method, 'code');
});

test('invalid signatures, token claims and Microsoft tenant keys never create links', async () => {
  const { verify, begin, store } = await setup();
  const account = await verify(email);
  for (const variant of [
    { tampered: true }, { header: { alg: 'none' } }, { header: { kid: 'unknown' } },
    { claims: { aud: 'wrong' } }, { claims: { azp: 'wrong' } }, { claims: { sub: '' } },
    { claims: { exp: 12 } }, { claims: { iss: 'https://other.example.org' } },
    { claims: { nonce: 'wrong' } }, { claims: { nbf: 9999999999 } }, { claims: { iat: 10 } },
  ]) failed(await (await begin(account, 'google', variant))());
  for (const variant of [
    { key: { issuer: authority + 'another-tenant/v2.0' } }, { claims: { tid: 'wrong' } },
    { claims: { tid: '9188040d-6c67-4c5b-b112-36a304b66dad' } },
    { key: { issuer: authority + '9188040d-6c67-4c5b-b112-36a304b66dad/v2.0' } },
  ]) failed(await (await begin(account, 'microsoft', variant))());
  assert.deepEqual(await store.list('FEDERATED'), []);
});

test('personal Microsoft users can link and sign in, with subjects isolated by issuer', async () => {
  const { verify, begin, auth } = await setup();
  const account = await verify(email);
  const tid = '9188040d-6c67-4c5b-b112-36a304b66dad';
  const iss = authority + tid + '/v2.0';
  const personal = { claims: { tid, iss }, key: { issuer: iss } };
  assert.equal((await (await begin(account, 'microsoft', personal))()).headers.get('location'), '/organize/?federation=linked');
  failed(await (await begin(null, 'microsoft'))());
  const result = await (await begin(null, 'microsoft', personal))();
  const value = result.headers.getSetCookie().find(item => item.startsWith('__Host-awsday='));
  const session = await auth.session(new Request('https://awsday.org/', { headers: { cookie: cookie(value) } }));
  assert.equal(session.email, email);
});

test('callback path must match the pending provider and cannot be overridden', async () => {
  const { verify, begin, count, challengeFor, federation } = await setup();
  const account = await verify(email);
  const start = await federation.start(account.user, { action: 'link', provider: 'google' });
  const params = challengeFor(start.data.url);
  for (const path of ['microsoft', 'google?provider=microsoft', 'google/extra']) {
    const url = new URL('https://awsday.org/api/federation/callback/' + path);
    url.searchParams.set('state', params.get('state'));
    url.searchParams.set('code', 'test-code');
    failed(await federation.callback(new Request(url, { headers: { cookie: account.session + '; ' + cookie(start.cookie) } })));
  }
  assert.equal(count(), 0);
  assert.equal((await (await begin(account))()).headers.get('location'), '/organize/?federation=linked');
});

test('portal routes enforce origin, return cookies and authorize a linked user through /api/me', async () => {
  const { verify, options, authOptions, challengeFor, count } = await setup();
  const service = createService({ ...authOptions, federationConfig: options.config, now: options.now });
  const base = 'https://awsday.org';
  const account = await verify(email);
  const request = (path, cookies = '', body, origin = base) => service.handle(new Request(base + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { origin, cookie: cookies, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), { clientIp: '127.0.0.1' });
  const link = { provider: 'google', action: 'link' };
  assert.equal((await request('federation', account.session, link, 'https://example.org')).status, 403);
  assert.equal((await request('federation', '', link)).status, 403);
  assert.equal((await (await request('federation')).json()).data.providers.length, 2);
  async function start(session, action) {
    const response = await request('federation', session, { ...link, action });
    assert.equal(response.status, 200);
    const challenge = challengeFor((await response.json()).data.url);
    const url = new URL(challenge.get('redirect_uri'));
    url.searchParams.set('state', challenge.get('state'));
    url.searchParams.set('code', 'test-code');
    const header = [session, cookie(response.headers.get('set-cookie'))].filter(Boolean).join('; ');
    return () => service.handle(new Request(url, { headers: { cookie: header } }));
  }
  const complete = await start(account.session, 'link');
  assert.equal((await complete()).headers.get('location'), '/organize/?federation=linked');
  failed(await complete());
  const status = (await (await request('federation', account.session)).json()).data;
  const provider = status.providers.find(value => value.id === 'google');
  assert.ok(provider.linked && status.verified);
  const login = await (await start('', 'login'))();
  assert.equal(login.headers.get('location'), '/organize/');
  const cookies = login.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  const signedIn = cookie(cookies.find(value => value.startsWith('__Host-awsday=')));
  assert.equal((await (await request('me', signedIn)).json()).data.email, email);
  const unlink = { ...link, action: 'unlink', version: provider.version };
  assert.equal((await request('federation', signedIn, unlink)).status, 403);
  assert.equal((await request('federation', account.session, unlink)).status, 200);
  assert.equal((await (await request('me', signedIn)).json()).data, null);
  assert.equal(count(), 4);
});
