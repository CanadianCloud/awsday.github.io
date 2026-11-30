import { randomUUID } from 'node:crypto';
import { createAuth, hash } from './auth.mjs';
import { Problem, applicationRole, citySlug, emailAddress, publicEvent, roles, text, validateEvent } from './event.mjs';
import { WriteConflict, createDynamoStore, createSesMailer } from './storage.mjs';

export { createMemoryStore } from './storage.mjs';

const CITY_INDEX = 'CITIES';
const PUBLISHED_INDEX = 'PUBLISHED';
const PUBLIC_EVENT = 'PUBLIC_EVENT';
const LEGACY_CITIES = new Set(['toronto', 'victoria', 'vancouver']);
const STATUSES = new Set(['submitted', 'shortlisted', 'approved', 'declined']);
const apiHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const cityKey = (slug) => `CITY#${slug}`;
const userKey = (email) => `USER#${hash(email)}`;
const teamKey = (email) => `TEAM#${hash(email)}`;
const directoryEntry = ({ slug, name, country }) => ({ slug, name, country });
const currentTime = () => new Date().toISOString();

function json(value, status = 200, cookies) {
  const headers = new Headers(apiHeaders);
  if (cookies) headers.set('set-cookie', cookies);
  return Response.json(value, { status, headers });
}

function must(value, status, message) {
  if (!value) throw new Problem(status, message);
  return value;
}

async function readJson(request) {
  must(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json', 415, 'Use JSON for this request.');
  must(Number(request.headers.get('content-length')) <= 120_000, 413, 'The request is too large.');
  const raw = await request.text();
  must(Buffer.byteLength(raw) <= 120_000, 413, 'The request is too large.');
  try {
    const result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new Problem(400, 'Enter a valid JSON object.');
  }
}

function showApplication({ pk, sk, version, notes, score, ...application }, organizer) {
  return organizer ? { ...application, notes, score } : application;
}

function showNotice({ pk, sk, version, delivery, ...notice }, organizer) {
  return organizer ? { ...notice, delivery } : notice;
}

function showRequest(row, admin) {
  const { slug, name, country, details, groupUrl, leadershipNotes, status, email, createdAt } = row;
  const request = { slug, name, country, details, groupUrl, leadershipNotes, status };
  return admin ? { ...request, email, createdAt } : request;
}

function groupPage(value) {
  const raw = text(value, 'user group URL', 700);
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password) return url.href;
  } catch {
    // Use the same field error for missing, malformed and unsupported URLs.
  }
  throw new Problem(400, 'Enter a valid HTTPS URL for your user group.');
}

export function createService({ store, mailer, admins = [], loginSecret, secureCookies = true, publicDomain = 'awsday.org', reviewEmail }) {
  const reviewer = reviewEmail ? emailAddress(reviewEmail) : '';
  const auth = createAuth({ store, mailer, admins: reviewer ? [...admins, reviewer] : admins, loginSecret, secureCookies });
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]+$/i.test(publicDomain)) {
    throw new Error('PLATFORM_PUBLIC_DOMAIN must be a hostname.');
  }

  function portalUrl(slug, role) {
    const url = new URL('/organize/', `https://${publicDomain}`);
    url.searchParams.set('city', slug);
    url.searchParams.set('role', role);
    return url.href;
  }

  async function getPublicEvent(slug) {
    if (typeof slug !== 'string') return null;
    const entry = await store.get(cityKey(slug), PUBLIC_EVENT);
    return entry ? { city: directoryEntry(entry), event: entry.event } : null;
  }

  async function getCity(slug) {
    const city = await store.get(CITY_INDEX, slug);
    return must(city?.status === 'approved' && city, 404, 'This city workspace is unavailable.');
  }

  async function teamMember(city, user) {
    if (city.email === user.email) return { email: user.email, role: 'owner' };
    return store.get(cityKey(city.slug), teamKey(user.email));
  }

  async function getOrganizer(slug, user) {
    const city = await getCity(slug);
    const member = must(await teamMember(city, user), 403, 'Only this city’s organizers can make that change.');
    const guards = member.role === 'owner' ? [] : [{ pk: member.pk, sk: member.sk, version: member.version, check: true }];
    return { city, guards };
  }

  async function emailCityReview(row) {
    if (!reviewer) return;
    const pk = cityKey(row.slug);
    const sk = `REVIEW-MAIL#${row.version}`;
    const previous = await store.get(pk, sk);
    if (previous?.status === 'sent' || (previous?.status === 'sending' && previous.retryAfter > Date.now())) return;
    const version = randomUUID();
    try {
      await store.write({ pk, sk, version: previous?.version ?? null, item: {
        version, status: 'sending', retryAfter: Date.now() + 60_000,
      } });
    } catch (error) {
      if (error instanceof WriteConflict) return;
      throw error;
    }

    let status = 'sent';
    const reviewLink = new URL('/organize/', `https://${publicDomain}`);
    reviewLink.searchParams.set('review', row.slug);
    try {
      await mailer.send({
        to: reviewer,
        subject: `AWS Day city site request: ${row.slug}.awsday.org`,
        body: [
          `City: ${row.name}, ${row.country}`,
          `Requested subdomain: ${row.slug}.awsday.org`,
          `Applicant's verified email: ${row.email}`,
          `User group URL: ${row.groupUrl}`,
          `Leadership verification notes:\n${row.leadershipNotes}`,
          `Sign in to approve or decline this pending request:\n${reviewLink.href}`,
        ].join('\n\n'),
      });
    } catch (error) {
      status = 'failed';
      console.error('Could not send AWS Day city review email', error?.name);
    }
    await store.write({ pk, sk, version, item: { version: randomUUID(), status } });
  }

  async function requestCity(user, body) {
    const slug = citySlug(body.slug);
    if (LEGACY_CITIES.has(slug) && !user.admin) {
      throw new Problem(409, 'An existing community runs this city. Contact the AWS Day team to join that workspace.');
    }
    const name = text(body.name, 'city name', 100, true);
    const country = text(body.country, 'country', 100, true);
    const groupUrl = groupPage(body.groupUrl);
    const leadershipNotes = text(body.leadershipNotes, 'leadership verification note', 2000, true);
    const previous = await store.get(CITY_INDEX, slug);
    if (previous && previous.status !== 'declined') {
      if (previous.email === user.email) {
        if (previous.status === 'pending' && previous.groupUrl) await emailCityReview(previous);
        return showRequest(previous, false);
      }
      throw new Problem(409, 'This city address is already requested or in use.');
    }
    await auth.takeLimit('city-request', user.email, 5, 86_400);
    const row = { slug, name, country, groupUrl, leadershipNotes, email: user.email, status: 'pending', createdAt: currentTime(), version: randomUUID() };
    await store.write(
      { pk: CITY_INDEX, sk: slug, item: row, version: previous?.version ?? null },
      { pk: userKey(user.email), sk: `REQUEST#${slug}`, item: row },
    );
    await emailCityReview(row);
    return showRequest(row, false);
  }

  async function decideCity(user, body, status) {
    must(user.admin, 403, 'Platform administrator access is required.');
    const slug = citySlug(body.slug);
    const current = must(await store.get(CITY_INDEX, slug), 404, 'This city request was not found.');
    if (current.status === status) return showRequest(current, true);
    must(current.status === 'pending', 409, 'That city request has already been decided.');
    const row = { ...current, status, decidedAt: currentTime(), version: randomUUID() };
    await store.write(
      { pk: CITY_INDEX, sk: slug, version: current.version, item: row },
      { pk: userKey(row.email), sk: `REQUEST#${slug}`, item: row },
    );
    return showRequest(row, true);
  }

  async function getMe(user) {
    if (!user) return null;
    const records = await store.list(userKey(user.email));
    const cities = new Map();
    const requests = [];
    for (const record of records) {
      if (record.sk.startsWith('REQUEST#')) {
        requests.push(showRequest(record, false));
        if (record.status === 'approved') cities.set(record.slug, { ...directoryEntry(record), organizer: true });
      } else if (record.sk.startsWith('TEAM#')) {
        cities.set(record.slug, { ...directoryEntry(record), organizer: true });
      } else if (record.sk.startsWith('CITY#') && !cities.has(record.slug)) {
        cities.set(record.slug, { ...directoryEntry(record), organizer: false });
      }
    }
    return { ...user, cities: [...cities.values()], requests };
  }

  async function getTeam(city) {
    const members = await store.list(cityKey(city.slug), 'TEAM#');
    return [{ email: city.email, role: 'owner' }, ...members.map(({ email }) => ({ email, role: 'organizer' }))];
  }

  async function changeTeam(user, body) {
    const slug = citySlug(body.slug);
    const city = await getCity(slug);
    must(city.email === user.email, 403, 'Only the city workspace owner can manage the team.');
    const email = emailAddress(body.email);
    must(email !== city.email, 400, 'The city workspace owner is already on the team.');
    const add = body.action === 'add';
    must(add || body.action === 'remove', 400, 'Choose to add or remove an organizer.');
    const pk = cityKey(slug);
    const sk = teamKey(email);
    const existing = await store.get(pk, sk);
    if (add && !existing) {
      await store.write(
        { pk, sk, version: null, item: { email, role: 'organizer', version: randomUUID() } },
        { pk: userKey(email), sk: `TEAM#${slug}`, item: directoryEntry(city) },
      );
    } else if (!add && existing) {
      await store.write(
        { pk, sk, version: existing.version },
        { pk: userKey(email), sk: `TEAM#${slug}` },
      );
    }
    return getTeam(city);
  }

  async function getWorkspace(slug, user) {
    const city = await getCity(slug);
    const pk = cityKey(slug);
    const member = await teamMember(city, user);
    const organizer = Boolean(member);
    const [savedEvent, applicationRows, noticeRows, team] = await Promise.all([
      store.get(pk, 'EVENT'),
      store.list(pk, organizer ? 'APPLICATION#' : `APPLICATION#${hash(user.email)}#`),
      store.list(pk, 'NOTICE#'),
      organizer ? getTeam(city) : [],
    ]);
    const event = savedEvent?.event ?? null;
    const ownsApplications = applicationRows.length > 0;
    must(organizer || event?.published || ownsApplications, 404, 'This event has not been published yet.');
    const activeRoles = new Set(applicationRows.filter((application) => application.status === 'approved').map(({ role }) => role));
    const visibleEvent = organizer || !event ? event : {
      ...(event.published ? publicEvent(event) : { title: event.title, published: false }),
      roleInfo: Object.fromEntries([...activeRoles].map((role) => [role, event.roleInfo[role]])),
    };
    return {
      city: directoryEntry(city),
      event: visibleEvent,
      organizer,
      owner: member?.role === 'owner',
      team,
      applications: applicationRows.map((row) => showApplication(row, organizer)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      announcements: noticeRows.filter((row) => organizer || activeRoles.has(row.role))
        .map((row) => showNotice(row, organizer)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }

  async function saveEvent(user, body) {
    const slug = citySlug(body.slug);
    const { city, guards } = await getOrganizer(slug, user);
    const event = validateEvent(body.event);
    const pk = cityKey(slug);
    const existing = await store.get(pk, 'EVENT');
    const version = randomUUID();
    const listing = { pk: PUBLISHED_INDEX, sk: slug };
    const publish = { pk, sk: PUBLIC_EVENT };
    if (event.published) {
      listing.item = directoryEntry(city);
      publish.item = { ...directoryEntry(city), event: publicEvent(event), version };
    }
    await store.write(
      { pk, sk: 'EVENT', version: existing?.version ?? null, item: { event, version } },
      listing,
      publish,
      ...guards,
    );
    return event;
  }

  async function apply(user, body) {
    const slug = citySlug(body.slug);
    const city = await getCity(slug);
    const role = applicationRole(body.role);
    const name = text(body.name, 'name', 160, true);
    const titleLabel = role === 'sponsor' ? 'organization name' : 'session title';
    const title = text(body.title, titleLabel, 180, role !== 'volunteer');
    const details = text(body.details, role === 'speaker' ? 'session abstract' : 'application details', 3500, role === 'speaker');
    const track = text(body.track, 'track', 80);
    const pk = cityKey(slug);
    const member = hash(user.email);
    const normalizedTitle = role === 'speaker' ? title.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase() : '';
    const id = `${member}#${hash(`${role}#${normalizedTitle}`)}`;
    const sk = `APPLICATION#${id}`;
    const existing = await store.get(pk, sk);
    if (existing) throw new Problem(409, 'You have already submitted this application.');
    const published = await store.get(pk, PUBLIC_EVENT);
    must(published?.event.applicationOpen[role], 409, 'Applications for this role are closed.');
    await auth.takeLimit('application', `${slug}/${user.email}`, 20, 86_400);
    const row = { id, role, email: user.email, name, details, title, track, status: 'submitted', createdAt: currentTime(), version: randomUUID() };
    await store.write(
      { pk, sk, version: null, item: row },
      { pk: userKey(user.email), sk: `CITY#${slug}`, item: directoryEntry(city) },
      { pk, sk: PUBLIC_EVENT, version: published.version, check: true },
    );
    return showApplication(row, false);
  }

  async function review(user, body) {
    const slug = citySlug(body.slug);
    const { city, guards } = await getOrganizer(slug, user);
    const id = body.id;
    must(typeof id === 'string' && /^[a-f0-9]{64}#[a-f0-9]{64}$/.test(id), 400, 'Choose an application to review.');
    must(STATUSES.has(body.status), 400, 'Choose a valid application status.');
    const pk = cityKey(slug);
    const sk = `APPLICATION#${id}`;
    const current = must(await store.get(pk, sk), 404, 'That application was not found.');
    const score = body.score === undefined ? current.score ?? null : body.score;
    must(score === null || (Number.isFinite(score) && score >= 0 && score <= 5), 400, 'Use a score between 0 and 5.');
    const notes = body.notes === undefined ? current.notes : text(body.notes, 'review notes', 2500);
    const row = { ...current, score, notes, status: body.status, updatedAt: currentTime(), version: randomUUID() };
    await store.write({ pk, sk, version: current.version, item: row }, ...guards);
    const result = showApplication(row, true);
    if (body.email === true && current.status !== row.status) {
      try {
        await mailer.send({
          to: row.email,
          subject: `AWS Day ${city.name} application update`,
          body: `Your ${row.role} application for AWS Day ${city.name} is now ${row.status}.\n\nSign in for your application and event information:\n${portalUrl(slug, row.role)}`,
        });
        result.emailSent = true;
      } catch {
        result.emailSent = false;
      }
    }
    return result;
  }

  async function announce(user, body) {
    const slug = citySlug(body.slug);
    const { city, guards } = await getOrganizer(slug, user);
    const role = applicationRole(body.role);
    const subject = text(body.subject, 'announcement subject', 150, true).replace(/[\r\n]/gu, ' ');
    const content = text(body.body, 'announcement message', 5000, true);
    const sendEmail = body.email === true;
    const pk = cityKey(slug);
    const id = hash(JSON.stringify([role, subject, content, sendEmail]));
    const sk = `NOTICE#${id}`;
    const existing = await store.get(pk, sk);
    if (existing) return showNotice(existing, true);

    let recipients = [];
    if (sendEmail) {
      const rows = await store.list(pk, 'APPLICATION#');
      recipients = [...new Set(rows.filter((row) => row.role === role && row.status === 'approved').map(({ email }) => email))];
      must(recipients.length <= 75, 409, 'This blast has more than 75 approved recipients. Post the announcement to the portal without email.');
      await auth.takeLimit('announcements', `${slug}/${user.email}`, 15);
    }

    const row = { id, role, subject, body: content, createdAt: currentTime(), version: randomUUID(),
      delivery: { sent: 0, failed: 0, pending: recipients.length } };
    await store.write({ pk, sk, version: null, item: row }, ...guards);
    if (recipients.length) {
      for (let index = 0; index < recipients.length; index += 10) {
        const results = await Promise.allSettled(recipients.slice(index, index + 10).map(async (to) => mailer.send({
          to,
          subject: `AWS Day ${city.name}: ${subject}`,
          body: `${content}\n\nEvent portal: ${portalUrl(slug, role)}`,
        })));
        const sent = results.filter((result) => result.status === 'fulfilled').length;
        row.delivery.sent += sent;
        row.delivery.failed += results.length - sent;
        row.delivery.pending -= results.length;
        const version = row.version;
        row.version = randomUUID();
        await store.write({ pk, sk, version, item: row });
      }
    }
    return showNotice(row, true);
  }

  async function handle(request, { clientIp } = {}) {
    try {
      const url = new URL(request.url);
      if (request.method === 'GET') {
        switch (url.pathname) {
          case '/api/cities': {
            const cities = (await store.list(PUBLISHED_INDEX)).map(directoryEntry)
              .sort((a, b) => a.name.localeCompare(b.name));
            return json({ data: cities });
          }
          case '/api/city': {
            const event = await getPublicEvent(citySlug(url.searchParams.get('slug')));
            return json({ data: must(event, 404, 'That city event is unavailable.') });
          }
          case '/api/me': return json({ data: await getMe(await auth.session(request)) });
          case '/api/admin': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            must(user.admin, 403, 'Platform administrator access is required.');
            const rows = await store.list(CITY_INDEX);
            const requests = await Promise.all(rows.map(async (row) => {
              const request = showRequest(row, true);
              if (reviewer && row.status === 'pending' && row.groupUrl) {
                const notification = await store.get(cityKey(row.slug), `REVIEW-MAIL#${row.version}`);
                request.reviewNotificationStatus = notification?.status;
              }
              return request;
            }));
            requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            return json({ data: { requests } });
          }
          case '/api/workspace': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            return json({ data: await getWorkspace(citySlug(url.searchParams.get('slug')), user) });
          }
          default: throw new Problem(404, 'This endpoint was not found.');
        }
      }
      must(request.method === 'POST', 405, 'Use GET or POST for this endpoint.');
      must(request.headers.get('origin') === url.origin, 403, 'Open AWS Day directly to make this request.');
      const body = await readJson(request);
      switch (url.pathname) {
        case '/api/login': return json({ data: await auth.login(body, clientIp) });
        case '/api/verify': {
          const { user, cookie } = await auth.verify(body, clientIp);
          return json({ data: await getMe(user) }, 200, cookie);
        }
        case '/api/logout': return json({ data: null }, 200, await auth.logout(request));
        default: break;
      }
      const user = must(await auth.session(request), 401, 'Sign in to continue.');
      switch (url.pathname) {
        case '/api/city-request': return json({ data: await requestCity(user, body) });
        case '/api/approve-city': return json({ data: await decideCity(user, body, 'approved') });
        case '/api/decline-city': return json({ data: await decideCity(user, body, 'declined') });
        case '/api/team': return json({ data: await changeTeam(user, body) });
        case '/api/event': return json({ data: await saveEvent(user, body) });
        case '/api/apply': return json({ data: await apply(user, body) });
        case '/api/review': return json({ data: await review(user, body) });
        case '/api/announcement': return json({ data: await announce(user, body) });
        default: throw new Problem(404, 'This endpoint was not found.');
      }
    } catch (error) {
      if (error instanceof Problem) return json({ error: error.message }, error.status);
      if (error instanceof WriteConflict) return json({ error: 'Something changed while saving. Refresh and try again.' }, 409);
      console.error('AWS Day API request failed', error?.name);
      return json({ error: 'AWS Day could not complete this request. Try again shortly.' }, 503);
    }
  }

  return { handle, getPublicEvent };
}

export async function createAwsService(env = process.env) {
  const table = env.PLATFORM_TABLE_NAME;
  const fromEmail = emailAddress(env.PLATFORM_MAIL_FROM);
  if (!table) throw new Error('PLATFORM_TABLE_NAME is required.');
  const [store, mailer] = await Promise.all([createDynamoStore(table), createSesMailer(fromEmail)]);
  const admins = (env.PLATFORM_ADMIN_EMAILS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  return createService({ store, mailer, admins, loginSecret: env.PLATFORM_LOGIN_SECRET, publicDomain: env.PLATFORM_PUBLIC_DOMAIN,
    reviewEmail: env.PLATFORM_REVIEW_EMAIL });
}
