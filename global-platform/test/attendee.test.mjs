import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createMemoryStore, createService } from '../platform/service.mjs';
import { createHttpHandler } from '../platform/http.mjs';
import { QRCode, QRErrorCorrectLevel } from '../public/organize/attendee-qr.js';

const slug = 'quebec';
const origin = 'https://quebec.awsday.org';
const session = { id: 'item-abc', title: 'Talk <script> & clouds', speaker: 'Ana', start: '09:00', end: '10:00',
  room: 'Harbour room', track: 'Architecture', recordingUrl: 'https://example.org/recording', color: '#5522aa',
  fields: [{ label: 'Level', value: 'Intro' }] };
const event = {
  title: 'Québec Community Day', published: true, startDate: '2027-05-04', timezone: 'America/Toronto',
  rooms: [{ name: 'Harbour room', streamUrl: 'https://example.org/stream' }],
  schedule: [session, { title: 'Lunch', start: '12:30' }], speakers: [{ name: 'Ana', bio: 'Community speaker' }],
  roleInfo: { speaker: { instructions: 'Private message' } },
};
const configure = { slug, action: 'configure', title: 'Québec on the go', color: '#226644', version: null, feedback: true };

async function setup() {
  const store = createMemoryStore();
  const mail = [];
  const service = createService({
    store, secureCookies: false, mailer: { async send(message) { mail.push(message); } },
    masterAdminEmail: 'master@example.com', loginSecret: 'attendee-portal-tests-long-login-secret-string',
    now: () => new Date('2027-05-04T13:10:00Z'),
  });
  const route = createHttpHandler({ service, preview: true });
  async function signIn(email) {
    let cookie;
    async function api(path, body, expected = 200) {
      const response = await service.handle(new Request('https://awsday.org/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin: 'https://awsday.org', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const { data, error } = await response.json();
      assert.equal(response.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    }
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    api.cookie = cookie;
    return api;
  }
  const owner = await signIn('owner@example.com');
  const lead = await signIn('lead@example.com');
  const guest = await signIn('guest@example.com');
  await service.registerApprovedCity({
    id: 'quebec-2027', citySlug: slug, cityName: 'Québec', email: 'owner@example.com', createdAt: new Date().toISOString(),
  });
  await owner('event', { slug, event });
  await owner('team', { slug, email: 'lead@example.com', action: 'add', permissions: ['speaker'] });
  async function get(path, status = 200, host = origin) {
    const response = await route(new Request(host + '/attend/' + path), { clientIp: '192.0.2.2' });
    assert.equal(response.status, status, path);
    return response;
  }
  async function rate(body, status = 200, source = origin) {
    const response = await route(new Request(origin + '/attend/feedback', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: source }, body: JSON.stringify(body),
    }), { clientIp: '192.0.2.2' });
    assert.equal(response.status, status, await response.text());
  }
  return { store, owner, lead, guest, get, rate, route };
}

test('attendee APIs, theme, embed and calendar expose only the visible public program', async () => {
  const { owner, get } = await setup();
  await owner('attendee', configure);
  const response = await get('agenda.json');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const data = await response.json();
  assert.equal(data.title, configure.title);
  assert.equal(data.sessions[0].streamUrl, event.rooms[0].streamUrl);
  assert.deepEqual(data.sessions[0].fields, session.fields);
  assert.equal(data.sessions[0].startAt, '2027-05-04T13:00:00.000Z');
  assert.equal(data.sessions[0].id, session.id);
  assert.match((await get('embed')).headers.get('content-security-policy'), /frame-ancestors https:/);
  assert.match((await get('')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.doesNotMatch(JSON.stringify(data), /Private message|@example|applicationOpen|roleInfo/);
  assert.match(await (await get('agenda.xml')).text(), /Talk &lt;script&gt; &amp; clouds/);
  assert.match(await (await get('agenda.txt')).text(), /Harbour room/);
  const ics = await (await get('agenda.ics')).text();
  assert.match(ics, /DTSTART:20270504T130000Z/);
  assert.match(ics, /DTEND:20270504T140000Z/);
  assert.ok(ics.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.equal((await (await get('manifest.webmanifest')).json()).theme_color, '#226644');
  const icon = Buffer.from(await (await get('icon.png')).arrayBuffer());
  assert.equal(icon.readUInt32BE(16), 512);
  await get('agenda.json', 404, 'https://other.awsday.org');
  await get('private.js', 404);
  const hide = { enabled: false };
  await owner('event', { slug, event: { ...event, sections: { speakers: hide, schedule: hide } } });
  for (const format of ['json', 'txt', 'xml', 'ics']) {
    assert.doesNotMatch(await (await get('agenda.' + format)).text(), /Lunch|Architecture|Community speaker|Harbour room|example.org/);
  }
  await owner('event', { slug, event: { ...event, published: false } });
  await get('agenda.json', 404);
});

test('only website editors can simulate private events, control publication and change the theme', async () => {
  const { owner, lead, guest, get } = await setup();
  await owner('event', { slug, event: { ...event, published: false, sections: { schedule: { from: '2027-05-04T09:00' } } } });
  const early = { action: 'preview', slug, at: '2027-05-04T08:55' };
  const live = { ...early, at: '2027-05-04T09:00' };
  assert.deepEqual((await owner('attendee', early)).sessions, []);
  const preview = await owner('attendee', live);
  assert.equal(preview.sessions.length, 2);
  assert.doesNotMatch(JSON.stringify(preview), /Private message/);
  await lead('attendee', live, 403);
  await lead('attendee', configure, 403);
  await guest('attendee', { action: 'results', slug }, 403);
  await owner('attendee', { ...configure, color: 'url(example)' }, 400);
  await owner('attendee', { ...configure, icon: 'not-a-png' }, 400);
  await owner('attendee', configure);
  await owner('attendee', configure, 409);
  await get('agenda.json', 404);
});

test('ratings are opt-in, anonymous, restricted to current sessions and replace previous browser responses', async () => {
  const { store, owner, lead, guest, get, rate } = await setup();
  const { key } = await (await get('agenda.json')).json();
  const body = { token: 'a'.repeat(32), key, session: session.id, rating: 4, reaction: 'inspired' };
  await rate(body, 409);
  await owner('attendee', configure);
  await rate(body, 403, 'https://other.awsday.org');
  await rate({ ...body, session: 'private' }, 404);
  await rate({ ...body, rating: 6 }, 400);
  await rate({ ...body, token: 'name@example.com' }, 400);
  await rate({ ...body, reaction: 'untrusted' }, 400);
  await rate({ ...body, private: 'email@example.com' });
  await rate({ ...body, rating: 5 });
  const action = { slug, action: 'results' };
  const { rows } = await lead('attendee', action);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rating, 5);
  assert.doesNotMatch(JSON.stringify(await store.list('CITY#quebec', 'FEEDBACK#')), /@|192\.0\.2\.2|aaaaaaaaaaaaaaaa/);
  await guest('attendee', action, 403);
  assert.doesNotMatch(await (await get('agenda.json')).text(), /person|inspired/);
  const { revision } = await owner('workspace?slug=quebec');
  await owner('edition', { slug, revision, year: '2027', nextYear: '2028' });
  await owner('event', { slug, revision: null, edition: '2028', event: { ...event, startDate: '2028-05-04' } });
  await owner('attendee', { ...configure, edition: '2028' });
  await rate(body, 409);
  assert.deepEqual((await owner('attendee', { ...action, edition: '2028' })).rows, []);
  assert.deepEqual((await owner('attendee', { ...action, year: '2027' })).rows, rows);
  await lead('attendee', { ...action, year: '2027' }, 403);
});

test('QR generator accepts city links for individual sessions and rooms', () => {
  for (const key of ['room', 'session']) {
    const code = new QRCode(-1, QRErrorCorrectLevel.M);
    code.addData(origin + '/attend/?' + key + '=item-9a65432-1234-1234-1234');
    code.make();
    assert.ok(code.getModuleCount() >= 29);
    assert.ok(code.isDark(0, 0));
    assert.ok(!code.isDark(1, 1));
  }
});

const playwrightPath = process.env.AWS_DAY_PLAYWRIGHT_MODULE;
test('mobile app supports favorites, browser ratings, private offline copies and live visibility changes', {
  skip: !playwrightPath && !process.env.AWS_DAY_BROWSER_TEST, timeout: 35000,
}, async t => {
  const { owner, route } = await setup();
  await owner('attendee', configure);
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const response = await route(new Request('http://' + incoming.headers.host + incoming.url, {
      method: incoming.method, headers: incoming.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 840 }, timezoneId: 'Europe/London' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  const url = 'http://127.0.0.1:' + server.address().port + '/city/quebec/attend/';
  await page.goto(url);
  await page.getByText(session.title, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  await page.getByLabel('Time zone').selectOption('local');
  await page.getByRole('button', { name: 'Save ' + session.title }).click();
  await page.getByRole('button', { name: 'My schedule (1)' }).click();
  assert.equal(await page.locator('article').count(), 1);
  await page.getByText('Rate session', { exact: true }).click();
  await page.getByLabel('Rating', { exact: true }).selectOption('5');
  await page.getByRole('button', { name: 'Save rating' }).click();
  await page.getByText(/Thanks/).waitFor();
  assert.equal((await owner('attendee', { slug, action: 'results' })).rows.length, 1);
  await page.getByLabel('Save schedule offline').check();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText(/Offline · Last updated/).waitFor();
  await page.getByText(session.title, { exact: true }).waitFor();
  await owner('event', { slug, event: { ...event, sections: { schedule: { enabled: false } } } });
  await page.context().setOffline(false);
  await page.reload();
  await page.getByText('The schedule has not been published yet.').waitFor();
  await owner('event', { slug, event });
  const host = new URL(url).origin;
  const [name, value] = owner.cookie.split('=');
  await page.context().addCookies([{ name, value, url: host + '/' }]);
  await page.goto(host + '/organize/?city=' + slug);
  await page.getByRole('button', { name: 'Attendee app', exact: true }).click();
  await page.getByText('Test app and simulate event time').click();
  await page.getByLabel(/Test time in/).fill('2027-05-04T09:05');
  await page.getByRole('button', { name: 'Run preview' }).click();
  await page.getByText(session.title, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'On now' }).click();
  assert.equal(await page.locator('.att-card').count(), 1);
  await page.getByText('Printable QR codes', { exact: true }).click();
  await page.getByRole('button', { name: 'Room codes' }).click();
  await page.locator('.att-code canvas').waitFor();
  if (process.env.AWS_DAY_JSQR_MODULE) {
    // Optional independent decoder. No attendee or organizer data is sent to
    // an external QR service, including in test mode.
    const { default: decode } = await import(pathToFileURL(process.env.AWS_DAY_JSQR_MODULE).href);
    async function scan() {
      const pixels = await page.locator('.att-code canvas').first().evaluate(canvas => {
        const { width, height } = canvas;
        return { width, height, data: Array.from(canvas.getContext('2d').getImageData(0, 0, width, height).data) };
      });
      const decoded = decode(Uint8ClampedArray.from(pixels.data), pixels.width, pixels.height);
      assert.equal(decoded?.data, await page.locator('.att-code a').first().getAttribute('href'));
      return decoded.data;
    }
    assert.match(await scan(), /^https:\/\/quebec\.awsday\.org\/attend\/\?room=[a-f0-9]{24}$/);
    await page.getByRole('button', { name: 'Session codes' }).click();
    await page.locator('.att-code canvas').last().waitFor();
    await page.locator('.att-code a[href*="?session="]').first().waitFor();
    assert.equal(await scan(), origin + '/attend/?session=' + session.id);
  }
  await page.getByText('Feedback results').click();
  await page.getByRole('button', { name: 'Load feedback' }).click();
  await page.getByText(/5\.0 \/ 5/).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  await page.getByRole('button', { name: 'Speaker tools', exact: true }).click();
  await page.getByText('Speaker data exports', { exact: true }).click();
  await page.getByLabel(/verified inbox is suitable/).check();
  await page.getByRole('button', { name: 'Enable automatic exports' }).click();
  await page.getByText('Automatic program emails enabled.').waitFor();
  assert.equal((await owner('workspace?slug=' + slug)).exports.enabled, true);
  assert.deepEqual(errors, []);
});
