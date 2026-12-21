import { createHash, randomUUID } from 'node:crypto';
import { Problem, citySlug, text, validateEvent } from './event.mjs';
import { cityKey, editionOf, ownerOf } from './editions.mjs';
import { WriteConflict } from './storage.mjs';

// Only these fields can be supplied by a workflow. In particular the event
// edition, visibility windows, application gates and private notes stay local.
const publicFields = new Set([
  'title', 'summary', 'startDate', 'endDate', 'venue', 'address',
  'mapUrl', 'rsvpUrl', 'schedule', 'speakers', 'sponsors', 'photos',
]);
const key = slug => ({ pk: cityKey(slug), sk: 'GITHUB' });
const forbidden = () => new Problem(403, 'No matching GitHub connection. Check the city, repository, branch and workflow.');
const positiveId = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const repositoryName = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i;
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
function summarize(record) {
  const { repository, branch, connectionId, version } = record;
  return { repository, branch, connectionId, version, bound: Boolean(record.repositoryId) };
}

export function createGitHubPublishing({ store, getCity, getWorkspace, saveEvent }) {
  async function connection(city) {
    const { pk, sk } = key(city.slug);
    const record = await store.get(pk, sk);
    if (!record || record.cityVersion !== city.version || record.owner !== ownerOf(city) ||
      record.edition !== editionOf(city)) return null;
    return record;
  }

  // Only exposed to owner/master on the current edition.
  async function settings(city, edition) {
    if (edition !== editionOf(city)) return null;
    const record = await connection(city);
    return record ? summarize(record) : null;
  }

  async function configure(user, body) {
    const slug = citySlug(body.slug);
    const city = await getCity(slug);
    if (ownerOf(city) !== user.email && !user.masterAdmin) {
      throw new Problem(403, 'Only the City Owner or Master Admin can manage GitHub publishing.');
    }
    if (editionOf(city) !== body.edition) throw new Problem(409, 'Refresh to manage the current event.');
    const current = await connection(city);
    const guard = { pk: 'CITIES', sk: slug, version: city.version, check: true };
    if (body.disconnect === true) {
      if (!current || current.version !== body.version) throw new Problem(409, 'The connection changed. Refresh and try again.');
      await store.write(guard, { ...key(slug), version: current.version });
      return null;
    }
    if (current || body.version != null) throw new Problem(409, 'Disconnect the existing repository first.');
    const repository = text(body.repository, 'GitHub repository', 140, true);
    const branch = text(body.branch, 'GitHub branch', 100, true);
    if (!repositoryName.test(repository) || ['.', '..'].includes(repository.split('/')[1])) {
      throw new Problem(400, 'Enter the GitHub repository in the form organization/repository.');
    }
    if (!branchName.test(branch) || branch.endsWith('.') || branch.includes('..') ||
      branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
      throw new Problem(400, 'Enter a valid GitHub branch name.');
    }
    const workspace = await getWorkspace(slug, user);
    if (!workspace.event?.published || workspace.edition !== body.edition) {
      throw new Problem(409, 'Publish this event in the web editor before connecting GitHub.');
    }
    const record = {
      cityVersion: city.version, owner: ownerOf(city), edition: body.edition,
      repository, branch, version: randomUUID(), connectionId: randomUUID(),
    };
    await store.write(guard, { ...key(slug), version: null, item: record });
    return summarize(record);
  }

  // Only an internal IAM invocation from the app carries the verified actor.
  // The connection ID prevents an old workflow from becoming active again
  // after a disconnect, ownership transfer or event rollover.
  async function publish({ slug: rawSlug, actor, manifest } = {}) {
    const slug = citySlug(rawSlug);
    const city = await getCity(slug);
    const config = await connection(city);
    if (!config || manifest?.format !== 'web-v1' || manifest.connectionId !== config.connectionId ||
      typeof actor?.repository !== 'string' || actor.repository.toLowerCase() !== config.repository.toLowerCase() ||
      actor.branch !== config.branch ||
      ![actor.repositoryId, actor.ownerId, actor.runId, actor.runNumber, actor.runAttempt].every(positiveId) ||
      typeof actor.sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(actor.sha) ||
      (config.repositoryId && (actor.repositoryId !== config.repositoryId || actor.ownerId !== config.ownerId))) {
      throw forbidden();
    }
    const fields = manifest.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) ||
      !Object.keys(fields).length || Object.keys(fields).some(name => !publicFields.has(name))) {
      throw new Problem(400, 'Specify only public event fields in awsday-event.json.');
    }

    const { repositoryId, ownerId, runNumber, runAttempt, runId, sha } = actor;
    const digest = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    const previous = config.last;
    const result = { citySlug: slug, publicUrl: 'https://' + slug + '.awsday.org/', sha };
    if (previous) {
      const order = BigInt(runNumber) - BigInt(previous.runNumber);
      if (order < 0n || (!order && (runId !== previous.runId || sha !== previous.sha ||
        digest !== previous.digest || BigInt(runAttempt) < BigInt(previous.runAttempt)))) {
        throw new Problem(409, 'GitHub already sent a newer or conflicting update.');
      }
      // An Actions retry must not overwrite a more recent web edit.
      if (!order) return result;
    }
    const user = { email: ownerOf(city) };
    const workspace = await getWorkspace(slug, user);
    if (!workspace.event?.published || workspace.edition !== config.edition || !workspace.owner) {
      throw new Problem(409, 'Publish the current event from the web editor first.');
    }
    // A sequence of small patches must never build an event too large to
    // reopen and save with the ordinary web editor (including its envelope).
    const update = {
      slug, edition: workspace.edition, revision: workspace.revision,
      event: validateEvent({ ...workspace.event, ...fields }),
    };
    if (Buffer.byteLength(JSON.stringify(update)) > 120_000) {
      throw new Problem(413, 'Reduce the event content so it fits the 120 KB web editor limit.');
    }
    // Authorization, event revision, connection pin and replay protection
    // must all commit together, including on first use of the repository.
    const record = {
      ...config, repositoryId, ownerId, version: randomUUID(),
      last: { runNumber, runAttempt, runId, sha, digest },
    };
    try {
      await saveEvent(user, update, [{ ...key(slug), version: config.version, item: record }]);
    } catch (error) {
      if (error instanceof WriteConflict) throw new Problem(409, 'The event or connection changed. Retry this workflow.');
      throw error;
    }
    return result;
  }

  return { settings, configure, publish };
}
