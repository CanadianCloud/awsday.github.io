import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { hash } from './auth.mjs';
import { must } from './editions.mjs';

// Confidential web clients only. Keep discovery endpoints fixed, independent
// of callback parameters and token headers. No provider profile scopes needed.
const providers = {
  google: {
    name: 'Google',
    scope: 'openid email',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    keys: 'https://www.googleapis.com/oauth2/v3/certs',
  },
  microsoft: {
    name: 'Microsoft',
    scope: 'openid',
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    keys: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
  },
};

const lifetime = 600;
const random = () => randomBytes(32).toString('base64url');
const cookieName = '__Host-awsday-oauth';
const cookie = (binding = '') => cookieName + '=' + binding + '; Path=/; Max-Age=' +
  (binding ? lifetime : 0) + '; Secure; HttpOnly; SameSite=Lax';
const userKey = email => 'LINKED#' + hash(email);
const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
const tokenPart = /^[A-Za-z0-9_-]+$/;
const opaque = /^[A-Za-z0-9_-]{43}$/;
const recent = user => !!(user?.recentCode && user.codeSession?.version && !user.admin);

function requireValid(value) {
  if (!value) throw new Error('Invalid sign-in response.');
}

function issuerFor(id, claims, key) {
  if (id === 'google') {
    requireValid(['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss));
    return 'https://accounts.google.com';
  }
  const tenant = claims.tid;
  requireValid(typeof tenant === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(tenant));
  // Consumer and organizational tenants both require an exact issuer match.
  // A key pinned to one tenant cannot authenticate users of any other tenant.
  const pattern = 'https://login.microsoftonline.com/{tenantid}/v2.0';
  const issuer = pattern.replace('{tenantid}', tenant);
  requireValid(claims.iss === issuer && [pattern, issuer].includes(key.issuer));
  return issuer;
}

async function verifiedSubject(client, token, state, json, clock) {
  requireValid(typeof token === 'string' && token.length <= 32768);
  const parts = token.split('.');
  requireValid(parts.length === 3 && parts.every(part => tokenPart.test(part)));
  const header = decode(parts[0]);
  requireValid(header.alg === 'RS256' && !Object.hasOwn(header, 'crit') &&
    typeof header.kid === 'string' && header.kid.length > 0 && header.kid.length <= 256);
  const jwks = await json(client.keys);
  const matches = jwks.keys.filter(key => key.kid === header.kid && key.use === 'sig' &&
    key.kty === 'RSA' && (!key.alg || key.alg === 'RS256'));
  requireValid(matches.length === 1);
  const key = matches[0];
  const publicKey = createPublicKey({ format: 'jwk', key });
  requireValid(verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), publicKey, Buffer.from(parts[2], 'base64url')));
  const claims = decode(parts[1]);
  const issuer = issuerFor(client.id, claims, key);
  const time = clock();
  requireValid(claims.aud === client.clientId && (claims.azp === undefined || claims.azp === client.clientId));
  requireValid(claims.nonce === state.nonce && typeof claims.sub === 'string' && /^[!-~]{1,255}$/.test(claims.sub));
  requireValid(Number.isSafeInteger(claims.exp) && claims.exp > time && state.expiresAt > time);
  requireValid(Number.isSafeInteger(claims.iat) && claims.iat <= time + 60 && claims.iat >= state.createdAt - 300);
  requireValid(claims.nbf === undefined || (Number.isSafeInteger(claims.nbf) && claims.nbf <= time + 60));
  return hash(JSON.stringify([client.id, issuer, claims.sub]));
}

function redirect(outcome, sessionCookie) {
  const headers = new Headers({
    location: '/organize/' + (outcome ? '?federation=' + outcome : ''),
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  });
  headers.append('set-cookie', cookie());
  if (sessionCookie) headers.append('set-cookie', sessionCookie);
  return new Response(null, { status: 303, headers });
}

export function createFederation({ store, auth, publicDomain, now = () => new Date(), config, fetchImpl = config?.fetchImpl ?? fetch }) {
  const clock = () => Math.floor(now().getTime() / 1000);
  const callbackBase = 'https://' + publicDomain + '/api/federation/callback/';
  const clients = new Map();
  for (const [id, info] of Object.entries(providers)) {
    const prefix = 'PLATFORM_' + id.toUpperCase();
    const clientId = config ? config[id]?.clientId : process.env[prefix + '_CLIENT_ID'];
    const clientSecret = config ? config[id]?.clientSecret : process.env[prefix + '_CLIENT_SECRET'];
    if (clientId?.trim() && clientSecret?.trim()) {
      clients.set(id, { ...info, id, clientId, clientSecret, redirectUri: callbackBase + id });
    }
  }

  async function status(user) {
    if (!clients.size || user?.admin) return { providers: [] };
    const links = user ? await store.list(userKey(user.email)) : [];
    return {
      verified: recent(user),
      providers: [...clients.values()].map(({ id, name }) => {
        const link = links.find(row => row.sk === id);
        return { id, name, linked: !!link, version: link?.version ?? null };
      }),
    };
  }

  async function start(user, body, clientIp) {
    const client = clients.get(body.provider);
    must(client && ['link', 'unlink', 'login'].includes(body.action), 400, 'Choose a configured sign-in option.');
    if (clientIp) await auth.takeLimit('federation-ip', clientIp, 60);
    const link = body.action !== 'login';
    if (link) {
      must(recent(user), 403, 'Sign in with a new email code to manage connected accounts.');
      const pk = userKey(user.email);
      const existing = await store.get(pk, client.id);
      if (body.action === 'unlink') {
        must(existing && existing.version === body.version, 409, 'Your connected accounts changed. Refresh to continue.');
        await store.write(user.codeSession,
          { pk, sk: client.id, version: existing.version },
          { pk: 'FEDERATED', sk: existing.subjectKey, version: existing.version });
        return { data: { unlinked: true } };
      }
      must(!existing, 409, 'This provider is already connected.');
    } else {
      must(!user, 403, 'Sign out before using another sign-in method.');
    }

    const state = random();
    const binding = random();
    const verifier = random();
    const nonce = random();
    const createdAt = clock();
    await store.write({
      pk: 'FEDERATION_STATE', sk: hash(state), version: null, item: {
        provider: client.id, nonce, verifier, binding: hash(binding), version: randomUUID(),
        createdAt, expiresAt: createdAt + lifetime, action: body.action,
        ...(link ? { session: user.codeSession.sk, email: user.email } : {}),
      },
    });
    const url = new URL(client.authorize);
    url.search = new URLSearchParams({
      response_type: 'code', scope: client.scope, client_id: client.clientId, prompt: 'select_account',
      redirect_uri: client.redirectUri, state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return { data: { url: url.href }, cookie: cookie(binding) };
  }

  async function json(url, options = {}) {
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(6000) });
    requireValid(response.ok);
    return await response.json();
  }

  async function callback(request) {
    try {
      const url = new URL(request.url);
      const client = clients.get(url.pathname.split('/').at(-1));
      requireValid(client && request.method === 'GET' && url.origin + url.pathname === client.redirectUri &&
        !url.searchParams.has('provider'));
      const param = name => {
        const values = url.searchParams.getAll(name);
        requireValid(values.length === 1);
        return values[0];
      };
      const state = param('state');
      requireValid(opaque.test(state));
      const bindings = (request.headers.get('cookie') || '').split(';').map(x => x.trim())
        .filter(x => x.startsWith(cookieName + '=')).map(x => x.slice(cookieName.length + 1));
      requireValid(bindings.length === 1 && opaque.test(bindings[0]));
      const attempt = await store.get('FEDERATION_STATE', hash(state));
      requireValid(attempt && attempt.provider === client.id && attempt.binding === hash(bindings[0]));
      // Consume exactly once before any token request. Concurrent callbacks fail closed.
      await store.write({ pk: attempt.pk, sk: attempt.sk, version: attempt.version });
      requireValid(attempt.expiresAt > clock() && !url.searchParams.has('error'));
      const code = param('code');
      requireValid(code.length && code.length <= 8192);
      const user = await auth.session(request);
      const linking = attempt.action === 'link';
      const sameSession = person => recent(person) && person.codeSession.sk === attempt.session && person.email === attempt.email;
      requireValid(linking ? sameSession(user) : attempt.action === 'login' && !user);

      const tokens = await json(client.token, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: client.clientId, client_secret: client.clientSecret,
          redirect_uri: client.redirectUri, code_verifier: attempt.verifier, code,
        }),
      });
      const subjectKey = await verifiedSubject(client, tokens.id_token, attempt, json, clock);
      if (!linking) return redirect('', await auth.federatedSession(subjectKey));

      // Repeat the fresh-code check after exchange and condition the link
      // transaction on that same session still being active.
      const current = await auth.session(request);
      requireValid(sameSession(current));
      const version = randomUUID();
      await store.write(current.codeSession,
        { pk: 'FEDERATED', sk: subjectKey, version: null, item: { email: current.email, version } },
        { pk: userKey(current.email), sk: client.id, version: null, item: { subjectKey, version } });
      return redirect('linked');
    } catch {
      // Keep authorization codes, token responses and account existence private.
      return redirect('failed');
    }
  }

  return { status, start, callback };
}
