import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpHandler } from '../platform/http.mjs';

const route = createHttpHandler({ service: {} });
const visit = (path, method = 'GET') => route(new Request('https://awsday.org' + path, { method }));

test('privacy policy is public and linked from both public footers', async () => {
  for (const path of ['/', '/organize/']) {
    const page = await visit(path);
    assert.equal(page.status, 200);
    const footer = (await page.text()).match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1];
    assert.match(footer, /<a href="\/privacy\/">Privacy policy<\/a>/);
  }
  const policy = await visit('/privacy/');
  assert.equal(policy.status, 200);
  assert.match(policy.headers.get('content-type'), /^text\/html/);
  assert.equal(policy.headers.has('set-cookie'), false);
  const body = await policy.text();
  assert.match(body, /rel="canonical" href="https:\/\/awsday.org\/privacy\/"/);
  assert.match(body, /openid email/);
  assert.match(body, /Disconnect Google/);
  assert.match(body, /Disconnect Microsoft/);
  assert.match(body, /mailto:info@awsday.ca/);
  assert.doesNotMatch(body, /<script|<iframe|src="https?:/);
  for (const [, id] of body.matchAll(/href="#([^"]+)"/g)) assert.ok(body.includes('id="' + id + '"'));
  const head = await visit('/privacy/', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(body)));
  assert.equal(await (await visit('/privacy')).text(), body);
});

test('privacy route supports domain redirects without exposing other files', async () => {
  const alias = await route(new Request('https://www.awsday.org/privacy/'));
  assert.equal(alias.status, 301);
  assert.equal(alias.headers.get('location'), 'https://awsday.org/privacy/');
  assert.equal((await visit('/privacy/', 'POST')).status, 405);
  assert.equal((await visit('/privacy/index.html')).status, 404);
});
