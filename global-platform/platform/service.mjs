import { randomUUID } from 'node:crypto';
import { createAuth, hash } from './auth.mjs';
import { createFederation } from './federation.mjs';
import { Problem, applicationRole, citySlug, emailAddress, newCitySlug, publicEvent, roles, text } from './event.mjs';
import { TransactionInProgress, WriteConflict, createDynamoStore, createSesMailer } from './storage.mjs';

import { checkEdition, checkVersion, cityKey, createEditions, directoryEntry, editionOf, eventKey, must, ownerOf,
  permissionsOf, restrictedRoles, validatePermissions, yearOf } from './editions.mjs';
import { createGitHubPublishing } from './github.mjs';
import { createPhotos } from './photos.mjs';
import { createOperations } from './operations.mjs';
import { createParticipants, showApplication } from './participants.mjs';
import { createCfp } from './cfp.mjs';
import { createAttendees } from './attendee.mjs';
import { createEvaluations } from './evaluations.mjs';
import { createDesk, isSuspect, conflicted, historyWrite } from './desk.mjs';
import { createLibrary } from './library.mjs';
import { createExports } from './exports.mjs';
import { createMeetups } from './meetups.mjs';
import { createDemo } from './demo.mjs';
import { createMailbox } from './mailbox.mjs';
import { alertPlaces } from './alert-places.mjs';
import { createGeneral } from './general.mjs';
import { createRecruitment } from './recruitment.mjs';
import { createOpportunityAlerts } from './opportunity-alerts.mjs';
import { createDigests } from './digest.mjs';
import { cityMailAddress } from './mail-address.mjs';
import { createMailBucket, createMailFiles } from './mail-files.mjs';

export { createMemoryStore } from './storage.mjs';

const CITY_INDEX = 'CITIES';
const PUBLISHED_INDEX = 'PUBLISHED';
const PUBLIC_EVENT = 'PUBLIC_EVENT';
const WORKSPACE_LIMIT = 3;
const LEGACY_CITIES = new Set(['toronto', 'victoria', 'vancouver']);
const STATUSES = new Set(['submitted', 'shortlisted', 'approved', 'declined', 'waitlisted']);
const apiHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const userKey = (email) => `USER#${hash(email)}`;
const teamKey = (email) => `TEAM#${hash(email)}`;
const currentTime = () => new Date().toISOString();

function json(value, status = 200, cookies) {
  const headers = new Headers(apiHeaders);
  if (cookies) headers.set('set-cookie', cookies);
  return Response.json(value, { status, headers });
}

// Lambda's proxy encodes the whole response in base64. Only split large views.
// Every page is rebuilt under current permissions. A stale client must not
// combine two versions of a review queue or continue after losing access.
function viewResponse(url, data) {
  const serialized = JSON.stringify(data);
  const offset = Number(url.searchParams.get('offset'));
  const expected = url.searchParams.get('snapshot');
  const size = 1_000_000;
  if (expected === null && offset === 0 && Buffer.byteLength(serialized) < 4_100_000) {
    return new Response('{"data":' + serialized + '}', {
      headers: { ...apiHeaders, 'content-type': 'application/json' },
    });
  }
  const snapshot = hash(serialized);
  must(Number.isSafeInteger(offset) && offset >= 0 && offset % size === 0 && offset < serialized.length &&
    (offset === 0 && expected === null || expected === snapshot), 409, 'This view changed during loading. Refresh to try again.');
  return json({ data: { snapshot, fragment: serialized.slice(offset, offset + size),
    next: offset + size < serialized.length ? offset + size : null } });
}

async function readJson(request, limit = 120_000) {
  must(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json', 415, 'Use JSON for this request.');
  must(Number(request.headers.get('content-length')) <= limit, 413, 'The request is too large.');
  const raw = await request.text();
  must(Buffer.byteLength(raw) <= limit, 413, 'The request is too large.');
  try {
    const result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new Problem(400, 'Enter a valid JSON object.');
  }
}

function showNotice({ pk, sk, version, delivery, lastBatch, reservedUntil, ...notice }, organizer) {
  if (delivery?.sending && reservedUntil < Date.now()) {
    delivery = { ...delivery, unknown: (delivery.unknown || 0) + delivery.sending, sending: 0 };
  }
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

export function createService({ store, mailer, mailObjects, admins = [], masterAdminEmail, loginSecret, secureCookies = true, publicDomain = 'awsday.org', reviewEmail, federationConfig, now = () => new Date() }) {
  const reviewer = reviewEmail ? emailAddress(reviewEmail) : '';
  const auth = createAuth({ store, mailer, admins: reviewer ? [...admins, reviewer] : admins, masterAdminEmail, loginSecret, secureCookies });
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]+$/i.test(publicDomain)) {
    throw new Error('PLATFORM_PUBLIC_DOMAIN must be a hostname.');
  }

  function portalUrl(slug, role) {
    const url = new URL('/organize/', `https://${publicDomain}`);
    url.searchParams.set('city', slug);
    if (role) url.searchParams.set('role', role);
    return url.href;
  }

  const alerts = createOpportunityAlerts({ store, mailer, now, portalUrl, publicDomain });
  const digest = createDigests({ store, mailer, now, portalUrl, publicDomain });
  const { getPublicEvent, welcomeWrites, rollover, archiveList, readEdition, saveEvent } =
    createEditions({ store, getOrganizer, now, legacyCities: LEGACY_CITIES });
  const github = createGitHubPublishing({ store, getCity, getWorkspace, saveEvent });
  const operations = createOperations({ store, getOrganizer, now });
  const common = { store, getCity, getOrganizer, getTeam, teamMember, getPublicEvent, readEdition, auth, now, portalUrl, mailer, publicDomain, digest };
  const general = createGeneral(common);
  const recruitment = createRecruitment({ ...common, apply });
  const mailFiles = createMailFiles(mailObjects);
  const mailbox = createMailbox({ ...common, masterAdminEmail, resolveAttachments: mailFiles.resolve,
    async sendCityMail(message) {
      const from = must(cityMailAddress(message.slug), 403, 'This mailbox is reserved.');
      const attachments = await mailFiles.resolve(message, true);
      return mailer.send({ ...message, from, attachments });
    },
  });
  const federation = createFederation({ ...common, config: federationConfig });
  const { sendMail, desk, deskView, decisionMail } = createDesk({ ...common, review });
  const exports = createExports({ ...common, sendMail });
  const meetups = createMeetups(common);
  const demo = createDemo(common);
  const participants = createParticipants({ ...common, sendMail, exports });
  const cfp = createCfp({ ...common, participants, apply, sendMail, isSuspect });
  const evaluations = createEvaluations(common);
  const attendees = createAttendees(common);
  const library = createLibrary({ ...common, getMe });
  const photos = createPhotos({ store, getPublicEvent, getOrganizer, publicDomain, auth, participants });

  async function getCity(slug) {
    const city = await store.get(CITY_INDEX, slug);
    return must(city?.status === 'approved' && city, 404, 'This city workspace is unavailable.');
  }

  async function teamMember(city, user) {
    if (ownerOf(city) === user.email) return { email: user.email, role: 'owner' };
    if (user.masterAdmin) return { email: user.email, role: 'masterAdmin' };
    return store.get(cityKey(city.slug), teamKey(user.email));
  }

  async function getOrganizer(slug, user) {
    const city = await getCity(slug);
    const member = must(await teamMember(city, user), 403, 'Only this city’s organizers can make that change.');
    const guards = [checkVersion(city)];
    if (member.role === 'organizer') guards.push(checkVersion(member));
    return { city, member, guards };
  }

  async function emailCityReview(row, welcome = false) {
    if (!welcome && !reviewer) return;
    const pk = cityKey(row.slug);
    const sk = welcome ? 'WELCOME#' + hash(ownerOf(row)) : 'REVIEW-MAIL#' + row.version;
    const previous = await store.get(pk, sk);
    if (previous?.status === 'sent' || (previous?.status === 'sending' && previous.retryAfter > Date.now())) return previous.status;
    const version = randomUUID();
    try {
      await store.write({ pk, sk, version: previous?.version ?? null, item: {
        version, status: 'sending', retryAfter: Date.now() + 60_000,
      } });
    } catch (error) {
      if (error instanceof WriteConflict) return 'sending';
      throw error;
    }

    let status = 'sent';
    const reviewLink = new URL('/organize/', `https://${publicDomain}`);
    reviewLink.searchParams.set('review', row.slug);
    try {
      await mailer.send(welcome ? {
        to: ownerOf(row),
        subject: `Your AWS Day city site is ready • ${row.slug}.${publicDomain}`,
        body: [
          `Your request for ${row.name} has been approved.`,
          `Your city website is https://${row.slug}.${publicDomain}/`,
          `Open your workspace and sign in with this email address:\n${portalUrl(row.slug)}`,
          'Add your event details, choose which sections to display and publish when you are ready. You can invite your committee under Team.',
          'You can do everything in the web editor. GitHub is optional.',
        ].join('\n\n'),
      } : {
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
    return status;
  }

  async function requestCity(user, body) {
    const slug = newCitySlug(body.slug);
    if (LEGACY_CITIES.has(slug) && !user.admin) {
      throw new Problem(409, 'An existing community runs this city. Contact the AWS Day team to join that workspace.');
    }
    const name = text(body.name, 'city name', 100, true);
    const country = text(body.country, 'country', 100, true);
    const groupUrl = groupPage(body.groupUrl);
    must(new URL(groupUrl).hostname !== slug + '.' + publicDomain, 400, 'Use an existing user group link, separate from the address you are requesting.');
    const leadershipNotes = text(body.leadershipNotes, 'leadership verification note', 2000, true);
    const previous = await store.get(CITY_INDEX, slug);
    if (previous && previous.status !== 'declined') {
      if (previous.email === user.email && (!previous.ownerEmail || previous.ownerEmail === user.email)) {
        if (previous.status === 'pending' && previous.groupUrl) await emailCityReview(previous);
        return showRequest(previous, false);
      }
      throw new Problem(409, 'This city address is already requested or in use.');
    }
    await checkWorkspaceLimit(user.email);
    await auth.takeLimit('city-request', user.email, 5, 86_400);
    const row = { slug, name, country, groupUrl, leadershipNotes, email: user.email, status: 'pending', createdAt: currentTime(), version: randomUUID() };
    await store.write(
      { pk: CITY_INDEX, sk: slug, item: row, version: previous?.version ?? null },
      { pk: userKey(user.email), sk: `REQUEST#${slug}`, item: row },
    );
    await emailCityReview(row);
    return showRequest(row, false);
  }

  // Invoked directly by the approval Lambda. Application history stays in the
  // app and the team index tracks the owner's current role across transfers.
  async function registerApprovedCity(params) {
    must(params && typeof params === 'object' && !Array.isArray(params), 400, 'Enter the approved application.');
    const slug = newCitySlug(params.citySlug);
    must(!LEGACY_CITIES.has(slug), 409, 'This city address is reserved for an existing community.');
    const sourceApplicationId = text(params.id, 'application ID', 128, true);
    must(/^[a-zA-Z0-9_-]+$/.test(sourceApplicationId), 400, 'Enter a valid application ID.');
    const name = text(params.cityName, 'city name', 100, true);
    must(!/[\x00-\x1f\x7f]/.test(name), 400, 'Enter a valid city name.');
    const email = emailAddress(params.email);
    const createdAt = text(params.createdAt, 'submission date', 40, true);
    must(Number.isFinite(Date.parse(createdAt)) && new Date(createdAt).toISOString() === createdAt, 400, 'Enter a valid submission date.');
    const city = {
      slug, name, country: text(params.country, 'country', 100), sourceApplicationId, email, ownerEmail: email, status: 'approved',
      createdAt, decidedAt: now().toISOString(), version: randomUUID(),
    };
    try {
      await grantWorkspace(email,
        { pk: CITY_INDEX, sk: slug, version: null, item: city },
        { pk: userKey(email), sk: `TEAM#${slug}`, version: null, item: { ...directoryEntry(city), role: 'owner' } },
        ...welcomeWrites(city),
      );
    } catch (error) {
      // A retry of an existing approval is valid even if the original
      // applicant has since filled all of their workspace slots.
      if (!(error instanceof WriteConflict) && !(error instanceof Problem && error.status === 409)) throw error;
      const existing = await store.get(CITY_INDEX, slug);
      // Do not release the upstream approval lock while another invocation
      // might still be committing the same application.
      if (!existing && (error instanceof TransactionInProgress || error instanceof Problem)) throw error;
      // An approval retry must never reinstate the original owner or overwrite
      // the current team's edits, even if the original applicant has left.
      must(existing?.sourceApplicationId === sourceApplicationId && existing.status === 'approved',
        409, 'This city address is already requested or in use.');
    }
    // An approval retry after a transfer must not contact a former owner.
    const active = await getCity(slug);
    if (ownerOf(active) === email && active.sourceApplicationId === sourceApplicationId) await emailCityReview(active, true);
    return { registered: true };
  }

  async function decideCity(user, body, status) {
    must(user.admin, 403, 'Platform administrator access is required.');
    const slug = citySlug(body.slug);
    const current = must(await store.get(CITY_INDEX, slug), 404, 'This city request was not found.');
    if (current.status === status) {
      const result = showRequest(current, true);
      if (status === 'approved' && !current.lastTransfer && !current.sourceApplicationId) {
        result.ownerNotificationStatus = await emailCityReview(current, true);
      }
      return result;
    }
    must(current.status === 'pending', 409, 'That city request has already been decided.');
    const row = { ...current, status, decidedAt: now().toISOString(), version: randomUUID() };
    const writes = [
      { pk: CITY_INDEX, sk: slug, version: current.version, item: row },
      { pk: userKey(row.email), sk: `REQUEST#${slug}`, item: row },
    ];
    if (status === 'approved') await grantWorkspace(row.email, ...writes, ...welcomeWrites(row));
    else await store.write(...writes);
    const result = showRequest(row, true);
    if (status === 'approved') result.ownerNotificationStatus = await emailCityReview(row, true);
    return result;
  }

  async function personalDirectory(email) {
    const records = await store.list(userKey(email));
    const cities = new Map();
    const requests = [];
    for (const record of records) {
      if (record.sk.startsWith('REQUEST#')) {
        requests.push(showRequest(record, false));
        if (record.status === 'approved' && !record.ownershipTransferred) {
          cities.set(record.slug, { ...directoryEntry(record), organizer: true, owner: true });
        }
      } else if (record.sk.startsWith('TEAM#')) {
        cities.set(record.slug, { ...directoryEntry(record), organizer: true, owner: record.role === 'owner' });
      } else if (record.sk.startsWith('CITY#') && !cities.has(record.slug)) {
        cities.set(record.slug, { ...directoryEntry(record), organizer: false, owner: false });
      }
    }
    const workspaceCount = [...cities.values()].filter(city => city.organizer).length;
    const participantCities = records.filter(record => record.sk.startsWith('CITY#')).map(record => record.slug);
    return { cities, requests, workspaceCount, participantCities };
  }

  async function checkWorkspaceLimit(email) {
    const { workspaceCount } = await personalDirectory(email);
    must(workspaceCount < WORKSPACE_LIMIT, 409,
      `This account has reached the limit of ${WORKSPACE_LIMIT} event workspaces. An existing team must remove the account before it can join another.`);
  }

  // Read the version BEFORE counting existing assignments. Concurrent grants
  // must compete over the same version, even when they concern different cities.
  // The directory stays authoritative for legacy owners, transfers and removals.
  async function grantWorkspace(email, ...writes) {
    const pk = userKey(email);
    const sk = 'WORKSPACE_GRANTS';
    let previous = await store.get(pk, sk);
    for (let attempt = 0; ; attempt++) {
      await checkWorkspaceLimit(email);
      try {
        await store.write(...writes, { pk, sk, version: previous?.version ?? null, item: { version: randomUUID() } });
        return;
      } catch (error) {
        if (!(error instanceof WriteConflict) || error instanceof TransactionInProgress || attempt >= WORKSPACE_LIMIT) throw error;
        const current = await store.get(pk, sk);
        if (current?.version === previous?.version) throw error;
        previous = current;
      }
    }
  }

  // Read only the signed-in participant's submissions from the current edition.
  // A committee member can also apply, but their review queue is never personal.
  async function personalApplications(email, slugs) {
    const items = [];
    for (let i = 0; i < slugs.length; i += 8) {
      const batch = await Promise.all(slugs.slice(i, i + 8).map(async slug => {
        const city = await store.get(CITY_INDEX, slug);
        if (city?.status !== 'approved') return [];
        const key = hash(email) + '#';
        const [rows, conversations] = await Promise.all([
          store.list(eventKey(city), 'APPLICATION#' + key), store.list(eventKey(city), 'THREAD#' + key),
        ]);
        const chat = new Map(conversations.map(({ sk, from, at, count }) => [sk.slice('THREAD#'.length), { from, at, count }]));
        return rows.filter(row => row.email === email).map(({ id, title, role, status, withdrawnAt }) => ({
          ...directoryEntry(city), edition: editionOf(city), id, title, role, status, withdrawnAt, conversation: chat.get(id),
        }));
      }));
      items.push(...batch.flat());
    }
    return items;
  }

  async function getMe(user) {
    if (!user) return null;
    const { cities, requests, workspaceCount, participantCities } = await personalDirectory(user.email);
    const [generalApplications, invitations, participations] = await Promise.all([
      general.mine(user), recruitment.pending(user), personalApplications(user.email, participantCities),
    ]);
    const personalCities = user.masterAdmin ? [...cities.values()] : undefined;
    if (user.masterAdmin) {
      for (const city of await store.list(CITY_INDEX)) {
        if (city.status === 'approved') {
          cities.set(city.slug, { ...directoryEntry(city), organizer: true, owner: ownerOf(city) === user.email });
        }
      }
    }
    return { ...user, cities: [...cities.values()], personalCities, requests, workspaceCount, workspaceLimit: WORKSPACE_LIMIT,
      generalApplications, invitations, participations };
  }

  async function getTeam(city) {
    const members = await store.list(cityKey(city.slug), 'TEAM#');
    return [{ email: ownerOf(city), role: 'owner' }, ...members.map(({ email, permissions }) => ({
      email, role: 'organizer', ...(permissions ? { permissions } : {}),
    }))];
  }

  async function transferOwnership(city, user, email, ownershipVersion) {
    const { slug } = city;
    const previousOwner = ownerOf(city);
    const pk = cityKey(slug);
    must(ownershipVersion && ownershipVersion === city.version, 409, 'Ownership changed. Refresh the team before transferring.');
    const incoming = await store.get(pk, teamKey(email));
    must(incoming?.role === 'organizer', 400, 'Choose an existing Co-organizer for this city.');
    const updated = {
      ...city,
      ownerEmail: email,
      version: randomUUID(),
      lastTransfer: { by: user.email, from: previousOwner, at: currentTime(), previousVersion: city.version },
    };
    // Keep the application and its original proof with the applicant. Future
    // directory access for both people comes from their current team role.
    const writes = [
      { pk: CITY_INDEX, sk: slug, version: city.version, item: updated },
      { pk, sk: incoming.sk, version: incoming.version },
      { pk, sk: 'GITHUB' },
      { pk, sk: teamKey(previousOwner), version: null, item: { email: previousOwner, role: 'organizer', version: randomUUID() } },
      { pk: userKey(previousOwner), sk: `TEAM#${slug}`, item: { ...directoryEntry(city), role: 'organizer' } },
      { pk: userKey(email), sk: `TEAM#${slug}`, item: { ...directoryEntry(city), role: 'owner' } },
    ];
    if (!city.ownerEmail) {
      writes.push({ pk: userKey(city.email), sk: `REQUEST#${slug}`, item: { ...city, ownershipTransferred: true } });
    }
    await store.write(...writes);
    return getTeam(updated);
  }

  async function changeTeam(user, body) {
    const slug = citySlug(body.slug);
    const city = await getCity(slug);
    const email = emailAddress(body.email);
    const owner = ownerOf(city);
    const retry = body.action === 'transfer' && email === owner && city.lastTransfer?.by === user.email &&
      city.lastTransfer.previousVersion === body.ownershipVersion;
    if (retry && await teamMember(city, user)) return getTeam(city);
    must(owner === user.email || user.masterAdmin, 403, 'Only the City Owner or Master Admin can manage the team.');
    must(email !== owner, 400, 'The City Owner is already on the team.');
    if (body.action === 'transfer') return transferOwnership(city, user, email, body.ownershipVersion);
    const add = body.action === 'add';
    must(add || body.action === 'permissions' || body.action === 'remove', 400, 'Choose to add or remove a Co-organizer.');
    const pk = cityKey(slug);
    const sk = teamKey(email);
    const existing = await store.get(pk, sk);
    if (body.action === 'permissions') {
      must(existing, 404, 'Choose a current committee member.');
      const permissions = validatePermissions(body.permissions);
      await store.write(checkVersion(city), {
        pk, sk, version: existing.version,
        item: { email, role: 'organizer', permissions, version: randomUUID() },
      });
    } else if (add && !existing) {
      // Previous client versions did not send a permissions list.
      const assignment = body.permissions === undefined ? {} : { permissions: validatePermissions(body.permissions) };
      await grantWorkspace(email,
        checkVersion(city),
        { pk, sk, version: null, item: { email, role: 'organizer', ...assignment, version: randomUUID() } },
        { pk: userKey(email), sk: `TEAM#${slug}`, item: directoryEntry(city) },
      );
    } else if (!add && existing) {
      await store.write(
        checkVersion(city),
        { pk, sk, version: existing.version },
        { pk: userKey(email), sk: `TEAM#${slug}` },
      );
    }
    return getTeam(city);
  }

  async function getWorkspace(slug, user, year) {
    const city = await getCity(slug);
    const member = await teamMember(city, user);
    const organizer = Boolean(member);
    const permissions = permissionsOf(member);
    const limited = permissions.some(key => restrictedRoles.includes(key));
    const canManageTeam = member?.role === 'owner' || user.masterAdmin === true;
    const edition = await readEdition(city, year, canManageTeam);
    const pk = eventKey(city, edition);
    const archived = year != null;
    const [savedEvent, applicationRows, noticeRows, team, archives, connection, plan, threads] = await Promise.all([
      store.get(pk, 'EVENT'),
      store.list(pk, organizer ? 'APPLICATION#' : `APPLICATION#${hash(user.email)}#`),
      store.list(pk, 'NOTICE#'),
      organizer && !limited ? getTeam(city) : [],
      canManageTeam ? archiveList(slug) : [],
      canManageTeam && !archived ? github.settings(city, edition) : null,
      organizer && (!limited || permissions.includes('reader')) ? operations.list(pk) : undefined,
      store.list(pk, organizer ? 'THREAD#' : 'THREAD#' + hash(user.email) + '#'),
    ]);
    const conversations = new Map(threads.map(({ sk, from, at, count }) => [sk.slice('THREAD#'.length), { from, at, count }]));
    const event = savedEvent?.event ?? null;
    const mine = applicationRows.filter(row => row.email === user.email);
    must(organizer || event?.published || mine.length, 404, 'This event has not been published yet.');
    const approved = new Set(mine.filter(a => a.status === 'approved' && !a.withdrawnAt).map(a => a.role));
    const manages = role => permissions.includes(role);
    const canMessage = role => manages(role) || permissions.includes('communications');
    const ctx = { city, pk, user, member, archived, edition, applicationRows, event };
    const address = manages('communications') && cityMailAddress(slug);
    const [submission, assessment, attendee, management, talks, exportSettings, series, unread] = await Promise.all([
      cfp.workspace({ ...ctx, applicationRows: manages('speaker') ? applicationRows : mine }),
      manages('speaker') || manages('evaluator') ? evaluations.workspace(ctx) : undefined,
      manages('speaker') || manages('website') ? attendees.workspace(ctx) : undefined,
      manages('speaker') || mine.some(row => row.role === 'speaker') ? deskView(ctx) : undefined,
      archived ? [] : library.talks(user),
      manages('speaker') ? exports.workspace(ctx) : undefined,
      manages('website') ? meetups.workspace(ctx) : undefined,
      address && !archived ? mailbox.unread(user, city) : 0,
    ]);
    if (submission.coSessions?.some(item => item.me?.acceptedAt && !item.withdrawnAt && item.status === 'approved')) approved.add('speaker');
    let visibleEvent = null;
    if (event) {
      visibleEvent = manages('website') || archived ? { ...event } :
        event.published ? publicEvent(event, now()) : { title: event.title, published: false, applicationOpen: {} };
      visibleEvent.roleInfo = Object.fromEntries(roles
        .filter(role => manages(role) || approved.has(role))
        .map(role => [role, event.roleInfo[role]]));
      if (organizer && !limited && !manages('website')) {
        visibleEvent.timezone = event.timezone;
        if (manages('speaker') || manages('volunteer') || manages('operations')) {
          visibleEvent.startDate = event.startDate;
          visibleEvent.endDate = event.endDate;
        }
        visibleEvent.sections = {};
        for (const role of roles.filter(manages)) {
          visibleEvent.sections[role] = event.sections?.[role];
          visibleEvent.applicationOpen[role] = event.applicationOpen[role];
        }
      }
    }
    return {
      city: directoryEntry(city), event: visibleEvent, organizer,
      edition, year: year ?? (organizer ? savedEvent?.year || yearOf(city, event) : yearOf(city, visibleEvent)), archived, archives,
      revision: organizer && !limited ? savedEvent?.version ?? null : undefined,
      cfp: { ...submission, talks, alert: management?.alert }, evaluations: assessment, attendee,
      desk: manages('speaker') ? management : undefined, exports: exportSettings, meetups: series,
      permissions, github: canManageTeam && !archived ? connection : undefined,
      mailbox: address ? { address, unread } : undefined,
      owner: member?.role === 'owner', masterAdmin: user.masterAdmin, canManageTeam,
      ownershipVersion: canManageTeam ? city.version : undefined, team, operations: plan,
      applications: applicationRows.filter(row => (manages(row.role) && !conflicted(row, user.email)) || row.email === user.email)
        .map(row => ({ ...showApplication(row, manages(row.role), user), conversation: conversations.get(row.id) }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      announcements: noticeRows.filter(row => canMessage(row.role) || approved.has(row.role))
        .map(row => showNotice(row, canMessage(row.role))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }

  async function apply(user, body, invitationWrites = []) {
    // Only the recruitment service can supply these transactional guards.
    const invited = invitationWrites.length > 0;
    const slug = citySlug(body.slug);
    const city = await getCity(slug);
    const role = applicationRole(body.role);
    const name = text(body.name, 'name', 160, true);
    const titleLabel = role === 'sponsor' ? 'organization name' : 'session title';
    const title = text(body.title, titleLabel, 180, role !== 'volunteer');
    const details = text(body.details, role === 'speaker' ? 'session abstract' : 'application details', 3500, role === 'speaker');
    const track = text(body.track, 'track', 80);
    checkEdition(city, body);
    const pk = eventKey(city);
    const member = hash(user.email);
    const normalizedTitle = role === 'speaker' ? title.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase() : '';
    const id = `${member}#${hash(`${role}#${normalizedTitle}`)}`;
    const sk = `APPLICATION#${id}`;
    const existing = await store.get(pk, sk);
    if (existing) throw new Problem(409, 'You have already submitted this application.');
    const published = await store.get(cityKey(slug), PUBLIC_EVENT);
    const open = published?.event.published && publicEvent(published.event, now()).applicationOpen[role];
    must(open || ((invited || role === 'speaker') && published?.event.published), 409, 'Applications for this role are closed.');
    if (invited) {
      const { startDate, endDate, timezone } = published.event;
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone || 'UTC' }).format(now());
      must(!(endDate || startDate) || (endDate || startDate) >= today, 409, 'This event has already ended.');
    }
    await auth.takeLimit('application', `${slug}/${user.email}`, 20, 86_400);
    const base = { id, role, email: user.email, name, details, title, track, status: 'submitted', createdAt: currentTime(), version: randomUUID() };
    const { row, writes = [] } = role === 'speaker'
      ? await cfp.prepare({ user, body, city, pk, row: base, open, invited }) : { row: base };
    if (invited) row.source = 'general-invitation';
    if (role === 'speaker' && isSuspect(row)) row.spam = true;
    await store.write(
      { pk, sk, version: null, item: row },
      { pk: userKey(user.email), sk: `CITY#${slug}`, item: directoryEntry(city) },
      { pk: cityKey(slug), sk: PUBLIC_EVENT, version: published.version, check: true },
      checkVersion(city), ...writes, ...invitationWrites,
      ...(role === 'speaker' ? [historyWrite(pk, null, row, user, row.createdAt)] : []),
    );
    if (role === 'speaker') {
      try { await Promise.all([cfp.submitted({ row, city }), exports.changed({ city, row })]); }
      catch (error) { console.error('Submission saved but notification failed', error?.name); }
    }
    return showApplication(row, false, user);
  }

  async function review(user, body) {
    const slug = citySlug(body.slug);
    const ctx = await participants.access(user, body);
    const { city, pk, row: current } = ctx;
    must(ctx.manager, 403, 'Another organizer with the relevant responsibility must review this application.');
    must(!body.speakerOnly || current.role === 'speaker', 403, 'Choose a speaker application.');
    if (body.version !== undefined) must(body.version === current.version, 409, 'The application changed. Refresh before reviewing.');
    must(STATUSES.has(body.status) && (current.role === 'speaker' || body.status !== 'waitlisted'), 400, 'Choose a valid application status.');
    must(!current.spam || body.status === 'declined', 409, 'Release this submission from the spam folder first.');
    must(!current.withdrawnAt || body.status !== 'approved' || current.status === 'approved', 409, 'This submission was withdrawn.');
    const score = body.score === undefined ? current.score ?? null : body.score;
    must(score === null || (Number.isFinite(score) && score >= 0 && score <= 5), 400, 'Use a score between 0 and 5.');
    const notes = body.notes === undefined ? current.notes : text(body.notes, 'review notes', 2500);
    const publish = current.role !== 'volunteer' && current.status !== body.status &&
      (current.status === 'approved' || body.status === 'approved');
    const saved = publish && await store.get(pk, 'EVENT');
    const change = { ...current, score, notes, status: body.status };
    if (current.role === 'speaker' && current.status !== body.status) {
      change.feedback = text(body.feedback, 'speaker feedback', 2500);
    }
    if (current.role === 'sponsor' && body.status !== 'approved' && current.sponsorship) {
      change.sponsorship = { ...current.sponsorship, listed: false };
    }
    const row = await participants.commit({ ...ctx, publish: !!saved, saved }, change);
    const result = showApplication(row, true, user);
    if (body.email === true && current.status !== row.status) {
      if (row.role === 'speaker') {
        result.emailSent = await decisionMail(city, row);
        return result;
      }
      try {
        await mailer.send({
          from: cityMailAddress(slug) || undefined, to: row.email,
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

  // Reserve the next batch before SES is called. A timed-out request never
  // resends that batch; the sender can resume any unreserved deliveries.
  async function announce(user, body) {
    const slug = citySlug(body.slug);
    const { city, guards, member } = await getOrganizer(slug, user);
    checkEdition(city, body);
    const role = applicationRole(body.role);
    const allowed = permissionsOf(member);
    must(allowed.includes(role) || allowed.includes('communications'), 403, 'You cannot message this group.');
    const pk = eventKey(city);
    const resume = body.action === 'resume';
    const subject = resume ? '' : text(body.subject, 'announcement subject', 150, true).replace(/[\r\n]/gu, ' ');
    const content = resume ? '' : text(body.body, 'announcement message', 5000, true);
    const sendEmail = resume || body.email === true;
    const id = resume ? body.id : hash(JSON.stringify([role, subject, content, sendEmail]));
    must(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id), 400, 'Select an announcement.');
    const sk = 'NOTICE#' + id;
    const existing = await store.get(pk, sk);
    if (existing && !resume) return showNotice(existing, true);
    if (resume) {
      must(existing?.role === role, 404, 'Announcement unavailable.');
      if (!existing.delivery?.pending) return showNotice(existing, true);
      must(existing.lastBatch && (!existing.delivery.sending || existing.reservedUntil < Date.now()), 409, 'A batch is still being sent. Refresh before resuming.');
    }
    const row = existing ? structuredClone(existing) : { id, role, subject, body:content, createdAt:currentTime(), delivery:{ sent:0, failed:0, pending:0 } };
    if (row.delivery.sending) {
      row.delivery.unknown = (row.delivery.unknown || 0) + row.delivery.sending;
      delete row.delivery.sending;
    }
    let addresses = [];
    if (sendEmail) {
      if (!resume) await auth.takeLimit('announcements', slug + '/' + user.email, 15);
      const records = await store.list(pk, 'APPLICATION#');
      const active = records.filter(r => r.role === role && r.status === 'approved' && !r.withdrawnAt && !r.spam);
      const contacts = active.flatMap(r => [r.email, ...(r.coSpeakers || []).filter(c => c.acceptedAt && !c.declinedAt).map(c => c.email)]);
      addresses = [...new Set(contacts)].map(email => ({ email, key:hash(email) }))
        .filter(r => !row.lastBatch || r.key > row.lastBatch).sort((a,b) => a.key < b.key ? -1 : 1);
    }
    const batch = addresses.slice(0, 15);
    row.version = randomUUID();
    row.delivery.pending = addresses.length - batch.length;
    if (batch.length) {
      row.lastBatch = batch.at(-1).key;
      row.delivery.sending = batch.length;
      row.reservedUntil = Date.now() + 60_000;
    }
    await store.write({ pk, sk, version: existing?.version ?? null, item: row }, ...guards);
    if (batch.length) {
      for (let index = 0; index < batch.length; index += 5) {
        const results = await Promise.allSettled(batch.slice(index, index + 5).map(({ email:to }) => sendMail({
          to, subject: 'AWS Day ' + city.name + ': ' + row.subject,
          body: row.body + '\n\nEvent portal: ' + portalUrl(slug, role),
        }, { city, role, kind:'Group update' })));
        const sent = results.filter(result => result.status === 'fulfilled').length;
        row.delivery.sent += sent;
        row.delivery.failed += results.length - sent;
      }
      delete row.delivery.sending;
      const version = row.version;
      row.version = randomUUID();
      await store.write({ pk, sk, version, item: row });
    }
    return showNotice(row, true);
  }

  async function handle(request, { clientIp } = {}) {
    try {
      const url = new URL(request.url);
      if (request.method === 'GET') {
        switch (url.pathname) {
          case '/api/alerts': return json({ data: alertPlaces });
          case '/api/general': return json({ data: await general.view(await auth.session(request), url.searchParams.get('role')) });
          case '/api/cities': {
            const cities = (await store.list(PUBLISHED_INDEX)).map(directoryEntry)
              .sort((a, b) => a.name.localeCompare(b.name));
            return json({ data: cities });
          }
          case '/api/city': {
            const event = await getPublicEvent(citySlug(url.searchParams.get('slug')), url.searchParams.get('year'));
            return json({ data: must(event?.event.published && event, 404, 'That city event is unavailable.') });
          }
          case '/api/photo': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            const data = await photos.preview(user, url.searchParams.get('slug'), url.searchParams.get('id'), url.searchParams.get('year'));
            return new Response(data, { headers: { ...apiHeaders, 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff' } });
          }
          case '/api/me': return json({ data: await getMe(await auth.session(request)) });
          case '/api/federation': return json({ data: await federation.status(await auth.session(request)) });
          case '/api/federation/callback/google':
          case '/api/federation/callback/microsoft': return await federation.callback(request);
          case '/api/password': return json({ data: await auth.passwordStatus(must(await auth.session(request), 401, 'Sign in to continue.')) });
          case '/api/submissions': return viewResponse(url, await cfp.publicList(citySlug(url.searchParams.get('slug'))));
          case '/api/directory': return viewResponse(url, await library.directory(url.searchParams.get('id')));
          case '/api/sessions.ics': return await library.calendar(url.searchParams.get('key'));
          case '/api/library': return viewResponse(url, await library.view(must(await auth.session(request), 401, 'Sign in to continue.')));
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
              if (row.status === 'approved' && !row.lastTransfer && !row.sourceApplicationId) {
                const welcome = await store.get(cityKey(row.slug), 'WELCOME#' + hash(ownerOf(row)));
                request.ownerNotificationStatus = welcome?.status;
              }
              return request;
            }));
            requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
            return json({ data: { requests } });
          }
          case '/api/workspace': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            return viewResponse(url, await getWorkspace(citySlug(url.searchParams.get('slug')), user, url.searchParams.get('year')));
          }
          case '/api/mailbox':
          case '/api/mail-attachment': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            const query = Object.fromEntries(url.searchParams);
            return viewResponse(url, url.pathname === '/api/mailbox'
              ? await mailbox.view(user, query) : await mailFiles.handle(mailbox, user, query, false));
          }
          case '/api/thread': {
            const user = must(await auth.session(request), 401, 'Sign in to continue.');
            return json({ data: await participants.thread(user, Object.fromEntries(url.searchParams), url.searchParams.get('year')) });
          }
          default: throw new Problem(404, 'This endpoint was not found.');
        }
      }
      must(request.method === 'POST', 405, 'Use GET or POST for this endpoint.');
      must(request.headers.get('origin') === url.origin, 403, 'Open AWS Day directly to make this request.');
      const body = await readJson(request, url.pathname === '/api/mail-attachment' ? 2_810_000 :
        url.pathname === '/api/mailbox' ? 370_000 : ['/api/photo', '/api/cfp'].includes(url.pathname) ? 370_000 : 120_000);
      switch (url.pathname) {
        case '/api/alerts':
          must(body.action === 'unsubscribe', 400, 'Choose a general application.');
          return json({ data: await general.unsubscribe(body.key) });
        case '/api/general': return json({ data: await general.act(await auth.session(request), body, clientIp) });
        case '/api/login': return json({ data: await auth.login(body, clientIp) });
        case '/api/federation': {
          must(url.origin === 'https://' + publicDomain, 403, 'Use the AWS Day organizer portal for sign-in.');
          const { data, cookie } = await federation.start(await auth.session(request), body, clientIp);
          return json({ data }, 200, cookie);
        }
        case '/api/password-login':
        case '/api/verify': {
          const login = url.pathname === '/api/verify' ? auth.verify : auth.passwordLogin;
          const { user, cookie } = await login(body, clientIp);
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
        case '/api/edition': return json({ data: await rollover(user, body) });
        case '/api/github': return json({ data: await github.configure(user, body) });
        case '/api/photo': return json({ data: await photos.upload(user, body) });
        case '/api/role-settings': return json({ data: await saveEvent(user, body, [], true) });
        case '/api/event': return json({ data: await saveEvent(user, body) });
        case '/api/recruitment': return json({ data: await recruitment.act(user, body) });
        case '/api/apply': return json({ data: await apply(user, body) });
        case '/api/review': return json({ data: await review(user, body) });
        case '/api/participant': return json({ data: await participants.update(user, body) });
        case '/api/password': return json({ data: await auth.passwordChange(request, user, body) });
        case '/api/meetups': return json({ data: await meetups.update(user, body) });
        case '/api/demo': return json({ data: await demo.update(user, body) });
        case '/api/exports': return json({ data: await exports.update(user, body) });
        case '/api/cfp': return json({ data: await cfp.update(user, body) });
        case '/api/evaluations': return json({ data: await evaluations.update(user, body) });
        case '/api/attendee': return json({ data: await attendees.update(user, body) });
        case '/api/desk': return json({ data: await desk(user, body, participants) });
        case '/api/library': return json({ data: await library.update(user, body) });
        case '/api/message': return json({ data: await participants.message(user, body) });
        case '/api/mailbox': return json({ data: await mailbox.act(user, body) });
        case '/api/mail-attachment': {
          await auth.takeLimit('mail-file', user.email, 80);
          return json({ data: await mailFiles.handle(mailbox, user, body, true) });
        }
        case '/api/operations': return json({ data: await operations.update(user, body) });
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

  return { handle, mailbox, digest, alerts, mailFiles, getPublicEvent, registerApprovedCity, publishGitHub: github.publish, getPhoto: photos.getPhoto,
    attendeeRoute: attendees.route, meetups: meetups.publicList };
}

export async function createAwsService(env = process.env) {
  const table = env.PLATFORM_TABLE_NAME;
  const fromEmail = emailAddress(env.PLATFORM_MAIL_FROM);
  if (!table) throw new Error('PLATFORM_TABLE_NAME is required.');
  const [store, mailer, mailObjects] = await Promise.all([createDynamoStore(table), createSesMailer(fromEmail),
    createMailBucket(env.PLATFORM_MAIL_BUCKET)]);
  const admins = (env.PLATFORM_ADMIN_EMAILS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  return createService({ store, mailer, mailObjects, admins, loginSecret: env.PLATFORM_LOGIN_SECRET, publicDomain: env.PLATFORM_PUBLIC_DOMAIN,
    reviewEmail: env.PLATFORM_REVIEW_EMAIL, masterAdminEmail: env.PLATFORM_MASTER_ADMIN_EMAIL });
}
