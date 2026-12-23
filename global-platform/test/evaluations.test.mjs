import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHttpHandler } from '../platform/http.mjs';
import { createMemoryStore, createService } from '../platform/service.mjs';

const origin = 'https://awsday.org';
const slug = 'ottawa';
const event = { title: 'Ottawa', published: true, timezone: 'America/Toronto', startDate: '2028-08-03', applicationOpen: { speaker: true } };
const proposal = { slug, role: 'speaker', name: 'Miriam', title: 'Build a team', track: 'Community', details: 'Practical examples' };

async function fixture() {
  const store = createMemoryStore();
  const mail = [];
  const service = createService({ store, mailer: { async send(m) { mail.push(m); } },
    loginSecret: 'integration-test-key-with-thirty-two-characters',
    now: () => new Date('2028-03-02T10:00:00Z') });
  function client() {
    let cookie;
    return async function request(path, body, expected = 200) {
      const reply = await service.handle(new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      }), { clientIp: '127.0.0.1' });
      cookie = reply.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      if (reply.headers.get('content-type')?.includes('text/calendar')) {
        assert.equal(reply.status, expected);
        return reply.text();
      }
      const { data, error } = await reply.json();
      assert.equal(reply.status, expected, path + ' ' + (error || 'succeeded'));
      return data;
    };
  }
  async function login(email) {
    const api = client();
    await api('login', { email });
    await api('verify', { email, code: mail.at(-1).body.match(/\b\d{8}\b/)[0] });
    return api;
  }
  const owner = await login('owner@example.org');
  const speaker = await login('miriam@example.org');
  await service.registerApprovedCity({ id: 'ottawa-2028', cityName: event.title, citySlug: slug,
    email: 'owner@example.org', createdAt: new Date().toISOString() });
  await owner('event', { slug, event });
  return { store, owner, speaker, guest: client(), login, service, mail };
}

import { evaluationCsv, reviewItems } from '../public/organize/evaluations.js';

const reviewerEmail = 'evaluator@example.org';
const route = 'workspace?slug=' + slug;
const planData = { action: 'create', slug, title: 'First round', mode: 'stars', blind: true, track: false };
async function setup() {
  const base = await fixture();
  const { owner, speaker, login } = base;
  const evaluator = await login(reviewerEmail);
  await owner('team', { slug, email: reviewerEmail, action: 'add', permissions: ['evaluator'] });
  const app = await speaker('apply', proposal);
  async function open(changes = {}) {
    const { id } = await owner('evaluations', { ...planData, ...changes });
    const draft = (await owner(route)).evaluations.plans.find(p => p.id === id);
    await owner('evaluations', { slug, id, version: draft.version, action: 'toggle' });
    return (await evaluator(route)).evaluations.plans.find(p => p.id === id);
  }
  return { ...base, evaluator, app, open };
}

const cast = (plan, value, sessions = plan.mine.sessions) => ({
  slug, action: 'vote', id: plan.id, version: plan.version, value, ids: sessions.map(r => r.id),
  stamps: Object.fromEntries(sessions.map(r => [r.id, r.stamp])), note: 'Reviewer note',
});

test('blind reviewer receives opaque aliases, explicitly shared session fields and no author or committee data', async () => {
  const { owner, app, store, evaluator, open, speaker } = await setup();
  const pk = 'CITY#ottawa';
  const sk = 'APPLICATION#' + app.id;
  const row = await store.get(pk, sk);
  const fields = ['public', 'unlisted', 'travel', 'changed'].map(id => ({
    id, scope: id === 'travel' ? 'speaker' : 'session', type: 'text', label: 'Question ' + id, review: id !== 'unlisted',
  }));
  await store.write({ pk, sk: 'CFP_SETTINGS', item: { version: 'settings', fields } },
    { pk, sk, item: { ...row, notes: 'Secret manager notes', profile: { bio: 'Secret bio' },
      answers: { public: 'Agreed answer', unlisted: 'Restricted', travel: 'Secret travel', changed: 'Old answer' },
      evaluationFields: ['public'] } });
  await owner('evaluations', { ...planData, questions: ['travel'] }, 400);
  const plan = await open({ questions: ['public', 'changed'] });
  const view = await evaluator(route);
  assert.deepEqual(view.applications, []);
  assert.deepEqual(view.team, []);
  assert.ok(!JSON.stringify(view.evaluations).includes(app.id));
  assert.doesNotMatch(JSON.stringify(view.evaluations), /Miriam|@example|Secret|Old answer|Restricted|Community/);
  assert.deepEqual(plan.mine.sessions[0].answers, [{ label: 'Question public', answer: 'Agreed answer' }]);
  assert.equal(plan.results, undefined);
  await evaluator('evaluations', planData, 403);
  await evaluator('review', { slug, id: app.id, status: 'approved' }, 403);
  await speaker('evaluations', cast(plan, 4), 403);
  await owner('team', { action: 'permissions', slug, email: reviewerEmail, permissions: ['evaluator', 'website'] }, 400);
});

test('stars require current assignment and proposal, support recusal, vote editing, copying and closing', async () => {
  const { owner, evaluator, app, open } = await setup();
  const plan = await open({ sessions: [app.id], reviewers: ['owner@example.org'], bySession: { [app.id]: [reviewerEmail] } });
  const current = async () => (await owner(route)).evaluations.plans.find(p => p.id === plan.id);
  const vote = cast(plan, 4);
  await evaluator('evaluations', { ...vote, value: 6 }, 400);
  await evaluator('evaluations', { ...vote, stamps: {} }, 409);
  await evaluator('evaluations', vote);
  await evaluator('evaluations', vote, 409);
  const results = (await current()).results;
  assert.equal(results.ranking[0].mean, 4);
  assert.match(evaluationCsv(await current(), true), /Reviewer note/);
  await evaluator('evaluations', { ...vote, value: 2, voteVersion: results.ballots[0].version });
  assert.equal((await current()).results.ranking[0].mean, 2);
  await evaluator('evaluations', { ...vote, action: 'conflict', exclude: true });
  assert.equal((await current()).results.ranking[0].count, 0);
  await evaluator('evaluations', { ...vote, action: 'conflict', exclude: false });
  assert.equal((await current()).results.ranking[0].count, 1);
  const clone = await owner('evaluations', { ...vote, action: 'copy' });
  const draft = (await owner(route)).evaluations.plans.find(p => p.id === clone.id);
  assert.equal(draft.open, false);
  assert.equal(draft.results.ballots.length, 0);
  assert.equal((await evaluator(route)).evaluations.plans.length, 1);
  await owner('evaluations', { ...vote, action: 'toggle' });
  await evaluator('evaluations', { ...vote, version: (await current()).version }, 409);
});

test('yes/no and comparison ballots have separate tallies, one vote per unordered pair and conflict exclusions', async () => {
  const { owner, evaluator, speaker, open, app, store } = await setup();
  const second = await speaker('apply', { ...proposal, title: '=Consider this' });
  const pair = await open({ mode: 'comparison', blind: false });
  assert.equal(pair.mine.sessions[0].author, proposal.name);
  assert.equal(pair.mine.total, 1);
  const vote = cast(pair, 'tie');
  await evaluator('evaluations', vote);
  await evaluator('evaluations', { ...vote, ids: [...vote.ids].reverse() }, 409);
  const summary = (await owner(route)).evaluations.plans[0];
  assert.equal(summary.results.ranking[0].mean, 0.5);
  assert.match(evaluationCsv(summary), /"'=Consider this"/);
  const choice = await open({ mode: 'yesno', sessions: [second.id] });
  await evaluator('evaluations', cast(choice, false));
  const outcome = (await owner(route)).evaluations.plans.find(p => p.id === choice.id);
  assert.equal(outcome.results.ranking[0].mean, 0);
  const pk = 'CITY#ottawa';
  const sk = 'APPLICATION#' + app.id;
  const row = await store.get(pk, sk);
  for (const field of [{ coSpeakers: [{ email: reviewerEmail, acceptedAt: '2028-02-01' }] }, { agentEmail: reviewerEmail }, { email: reviewerEmail }, { spam: true }]) {
    await store.write({ pk, sk, item: { ...row, ...field } });
    await evaluator('evaluations', vote, 403);
    const restricted = (await evaluator(route)).evaluations.plans.find(p => p.id === pair.id);
    assert.equal(restricted.mine.sessions.length, 1);
  }
});

test('voting is isolated by year, with historical statistics available to the owner', async () => {
  const { owner, open, evaluator } = await setup();
  const plan = await open();
  await evaluator('evaluations', cast(plan, 5));
  const { revision } = await owner(route);
  await owner('edition', { slug, year: '2028', nextYear: '2029', revision });
  assert.equal((await owner(route)).evaluations.plans.length, 0);
  await evaluator('evaluations', cast(plan, 3), 409);
  await evaluator(route + '&year=2028', undefined, 403);
  const archived = await owner(route + '&year=2028');
  assert.equal(archived.evaluations.plans[0].results.ranking[0].mean, 5);
  await owner('evaluations', { ...planData, edition: '2029', year: '2028' }, 409);
});

test('guided comparisons enumerate each pair once, even with an odd number of proposals', () => {
  for (let size = 2; size < 20; size++) {
    const items = Array.from({ length: size }, (_, i) => i);
    const pairs = Array.from(reviewItems(items, 'comparison'), pair => pair.sort().join('-'));
    assert.equal(pairs.length, size * (size - 1) / 2);
    assert.equal(new Set(pairs).size, pairs.length);
  }
});

const playwright = process.env.AWS_DAY_PLAYWRIGHT_MODULE
test('browser review, speaker profile and password flows on desktop and mobile', {
  skip: !playwright && !process.env.AWS_DAY_BROWSER_TEST, timeout: 95_000,
}, async t => {
  const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright')
  const browser = await chromium.launch({ executablePath: process.env.AWS_DAY_CHROME, headless: true })
  t.after(() => browser.close())
  for (const width of [1280, 375]) {
    const { owner, speaker, service, mail } = await fixture()
    await owner('team', { slug, email: reviewerEmail, action: 'add', permissions: ['evaluator'] })
    await speaker('apply', proposal)
    const route = createHttpHandler({ service })
    const page = await browser.newPage({ viewport: { width, height: 850 } })
    const issues = []
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => issues.push(error.message))
    await page.route('**/*', async intercepted => {
      const input = intercepted.request()
      if (new URL(input.url()).origin !== origin) return intercepted.abort()
      const response = await route(new Request(input.url(), {
        method: input.method(), headers: await input.allHeaders(), body: input.postDataBuffer() ?? undefined,
      }), { clientIp: '127.0.0.1' })
      if (!response.ok) issues.push(response.status + ' ' + input.url())
      await intercepted.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()) })
    })
    const click = label => page.getByRole('button', { name: label, exact: true }).click()
    const fill = (name, value) => page.locator('[name="' + name + '"]:visible').fill(value)
    const select = label => page.getByText(label, { exact: true }).click()
    const fits = async () => {
      assert.deepEqual(issues, [])
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }
    async function login(email) {
      await page.context().clearCookies()
      await page.goto(origin + '/organize/?city=' + slug)
      await fill('email', email)
      await click('Send sign-in code')
      await page.locator('[name=code]').waitFor()
      await fill('code', mail.findLast(item => item.to === email).body.match(/\b\d{8}\b/)[0])
      await click('Verify and sign in')
      await page.getByRole('button', { name: 'Sign out' }).waitFor()
    }
    await login('owner@example.org')
    await click('Evaluations')
    await select('New evaluation plan')
    await fill('title', 'Round one')
    await click('Create plan')
    await click('Open voting')
    await page.getByText('Voting open', { exact: true }).waitFor()
    await fits()

    await login(reviewerEmail)
    await page.getByText(proposal.title, { exact: true }).waitFor()
    assert.doesNotMatch(await page.locator('main').innerText(), /Miriam|New evaluation plan/)
    await select('5 ★')
    await click('Save and continue')
    await page.getByText('All assigned reviews are complete.').waitFor()
    await fits()

    await select('Profiles')
    await page.getByRole('link', { name: 'My talks and profile' }).click()
    await click('Talk library')
    await select('Add a talk')
    await fill('title', 'Private proposal')
    await fill('details', 'For later')
    await click('Save talk')
    await page.getByText('Private proposal', { exact: true }).waitFor()
    await click('My profile')
    await fill('name', 'A speaker')
    await fill('language0', 'English')
    await fill('bio0', 'English biography')
    await click('Add language')
    await fill('language1', 'Français')
    await fill('bio1', 'Biographie')
    await page.locator('[name=published]').check()
    await click('Save profile')
    await page.getByRole('link', { name: 'View public profile' }).click()
    await page.locator('[name=language]').selectOption('1')
    await page.getByText('Biographie', { exact: true }).waitFor()
    await fits()

    await select('Profiles')
    await page.getByRole('link', { name: 'Your Community Days' }).click()
    await select('Password settings')
    const password = 'Many happy library visitors!'
    await fill('password', password)
    await fill('confirmPassword', password)
    await click('Set password')
    await page.getByText(/Password saved/).waitFor()
    await click('Sign out')
    await select('Sign in with a password')
    assert.equal(page.url(), origin + '/organize/')
    await fill('passwordEmail', reviewerEmail)
    await fill('password', password)
    await click('Use password')
    await page.getByText('All assigned reviews are complete.').waitFor()
    assert.equal(page.url(), origin + '/organize/?city=' + slug)
    await fits()
    await page.close()
  }
})
