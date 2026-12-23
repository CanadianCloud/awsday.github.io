import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { matchesLocation } from './alert-places.mjs';
import { Problem, applicationRole, citySlug, publicEvent, text } from './event.mjs';
import { checkEdition, checkVersion, cityKey, editionOf, eventKey, must, ownerOf, permissionsOf } from './editions.mjs';
import { WriteConflict } from './storage.mjs';

const inbox = email => 'RECRUIT_INBOX#' + hash(email);
const invitationKey = (role, email) => 'RECRUIT#' + role + '#' + hash(email);
const profiles = role => 'GENERAL#' + role;
const clean = value => String(value || '').replace(/[\r\n]+/g, ' ').trim();
const key = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const remove = ({ pk, sk, version }) => ({ pk, sk, version });
const unavailable = 'This invitation is no longer available. Refresh your dashboard.';

function identifier(id) {
  must(typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id),
    400, 'Choose a valid record.');
  return id;
}

function active(page, date) {
  if (!page?.event?.published) return false;
  const end = page.event.endDate || page.event.startDate;
  return !end || end >= new Intl.DateTimeFormat('sv-SE', { timeZone: page.event.timezone || 'UTC' }).format(date);
}

function eligible(profile, role, city) {
  return profile?.role === role && !profile.withdrawnAt && matchesLocation(profile.locations, city);
}

// Search only fields visible to the inviting committee. The list must never
// expose the account address, consent records, other roles or target areas.
function preview({ id, name, title, details, track }) {
  const redact = value => String(value || '').replace(/[^\s<>@]+@[^\s<>@]+/gu, '[email hidden]')
    .replace(/\+?\d(?:[ ().-]*\d){8,}/g, '[phone hidden]');
  return { id, name: redact(name), title: redact(title), details: redact(details), track: redact(track) };
}

export function createRecruitment({ store, getCity, getOrganizer, teamMember, auth, now, mailer, publicDomain, apply }) {
  async function scope(user, body) {
    const role = applicationRole(body.role);
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    must(permissionsOf(member).includes(role), 403, 'You need permission to review this role.');
    checkEdition(city, body);
    const page = await store.get(cityKey(city.slug), 'PUBLIC_EVENT');
    must(!body.year && active(page, now()), 409, 'Recruitment is available for current published events.');
    return { pk: eventKey(city), city, role, guards: [...guards, checkVersion(page)], page };
  }

  async function applied(pk, email, role) {
    const rows = await store.list(pk, 'APPLICATION#' + hash(email) + '#');
    return rows.some(row => row.role === role);
  }

  async function list(user, body) {
    const { pk, role, city } = await scope(user, body);
    const search = key(text(body.search, 'search', 120));
    const matches = [];
    let next = body.cursor ? identifier(body.cursor) : null;
    // Bound work even for a narrow location or uncommon search term. Resume
    // from the last processed profile without relying on a client-supplied city.
    for (let i = 0; i < 8; i++) {
      const { items, more } = await store.page(profiles(role), next, 100);
      for (const profile of items) {
        next = profile.sk;
        if (!eligible(profile, role, city) || profile.email === user.email) continue;
        const card = preview(profile);
        if (search && !key([card.name, card.title, card.track, card.details].join(' ')).includes(search)) continue;
        matches.push({ card, email: profile.email });
        if (matches.length === 20) break;
      }
      if (!more && next === items.at(-1)?.sk) next = null;
      if (!items.length) next = null;
      if (!next || matches.length === 20) break;
    }
    const items = await Promise.all(matches.map(async ({ card, email }) => {
      const [invite, submitted] = await Promise.all([
        store.get(pk, invitationKey(role, email)), applied(pk, email, role),
      ]);
      const status = invite?.profileId === card.id ? invite.status : 'available';
      return { ...card, status: submitted && status !== 'accepted' ? 'applied' : status };
    }));
    return { items, next };
  }

  async function invite(user, body) {
    const { pk, role, city, guards, page } = await scope(user, body);
    const profile = await store.get(profiles(role), identifier(body.id));
    must(eligible(profile, role, city) && profile.email !== user.email, 404, 'That applicant is unavailable.');
    const { email } = profile;
    const sk = invitationKey(role, email);
    const previous = await store.get(pk, sk);
    must(previous?.profileId !== profile.id || previous.status === 'failed', 409, 'This person was already invited.');
    // A direct submission racing the invitation must win or conflict. Ordinary
    // speaker submissions update CFP_LIMIT even when the talk title differs.
    const account = hash(email);
    const lock = role === 'speaker' ? 'CFP_LIMIT#' + account : 'APPLICATION#' + account + '#' + hash(role + '#');
    const current = await store.get(pk, lock);
    must(!await applied(pk, email, role), 409, 'This person already applied for this role.');
    await auth.takeLimit('recruitment', city.slug + '/' + user.email, 100);
    const id = randomUUID();
    const row = {
      id, role, profileId: profile.id, by: user.email, status: 'pending', createdAt: now().toISOString(), version: randomUUID(),
    };
    const pointer = { pk: inbox(email), sk: id, version: randomUUID() };
    await store.write(...guards, checkVersion(profile), { pk, sk: lock, version: current?.version ?? null, check: true },
      { pk, sk, version: previous?.version ?? null, item: row },
      { pk: pointer.pk, sk: id, version: null, item: { slug: city.slug, role, edition: editionOf(city), version: pointer.version } });
    const date = publicEvent(page.event, now()).startDate;
    try {
      await mailer.send({
        to: email, subject: 'AWS Day ' + clean(city.name) + ' · ' + role + ' invitation',
        body: [
          'The AWS Day team in ' + clean(city.name) + ' invites you to apply as a ' + role + (date ? ' for ' + date : '') + '.',
          'Accept to submit your saved ' + role + ' application for committee review, or decline. You can also leave it pending.',
          'Sign in with this email address to respond.\nhttps://' + publicDomain + '/organize/?profile=1',
        ].join('\n\n'),
      });
      return { sent: true };
    } catch {
      // Allow an explicit retry if delivery fails. A response made in the
      // dashboard during the send always takes precedence over this cleanup.
      try {
        await store.write(remove(pointer),
          { pk, sk, version: row.version, item: { ...row, status: 'failed', version: randomUUID() } });
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
      }
      throw new Problem(503, 'The invitation email could not be delivered. Refresh and try again.');
    }
  }

  async function resolve(user, pointer) {
    if (!pointer) return null;
    const { slug, role, edition } = pointer;
    const city = await getCity(slug);
    if (editionOf(city) !== edition) return null;
    const pk = eventKey(city);
    const invitation = await store.get(pk, invitationKey(role, user.email));
    if (invitation?.status !== 'pending' || invitation.id !== pointer.sk) return null;
    const [profile, page, submitted] = await Promise.all([
      store.get(profiles(role), invitation.profileId), store.get(cityKey(slug), 'PUBLIC_EVENT'), applied(pk, user.email, role),
    ]);
    if (profile?.email !== user.email || !eligible(profile, role, city) || submitted || !active(page, now())) return null;
    return { city, invitation, profile, page };
  }

  async function pending(user) {
    const pointers = await store.list(inbox(user.email));
    const invitations = [];
    for (let i = 0; i < pointers.length; i += 10) {
      const batch = await Promise.all(pointers.slice(i, i + 10).map(async pointer => {
        try {
          const match = await resolve(user, pointer);
          if (!match) return null;
          const { city, page, profile } = match;
          return {
            id: pointer.sk, slug: city.slug, cityName: city.name, country: city.country, role: profile.role,
            edition: pointer.edition, title: profile.title, startDate: publicEvent(page.event, now()).startDate,
          };
        } catch (error) {
          if (error instanceof Problem && error.status === 404) return null;
          throw error;
        }
      }));
      invitations.push(...batch.filter(Boolean));
    }
    return invitations;
  }

  async function respond(user, body) {
    // The id selects a pointer belonging to this signed-in address. Neither
    // city, role, saved answers nor the applicant can be supplied by the client.
    const pointer = await store.get(inbox(user.email), identifier(body.id));
    const { city, invitation, profile, page } = must(await resolve(user, pointer), 409, unavailable);
    const accept = body.action === 'accept';
    const item = { ...invitation, status: accept ? 'accepted' : 'declined', respondedAt: now().toISOString(), version: randomUUID() };
    const writes = [remove(pointer), { ...remove(invitation), item }, checkVersion(profile)];
    const { role, name, title, track, details } = profile;
    if (accept) {
      // apply guards the current city and published event, adds the application
      // to the normal review queue and consumes the invitation atomically.
      await apply(user, { slug: city.slug, edition: pointer.edition, role, name, title, track, details }, writes);
      return { accepted: true };
    }
    await store.write(checkVersion(city), checkVersion(page), ...writes);
    let notified = false;
    try {
      const member = await teamMember(city, { email: invitation.by });
      const to = permissionsOf(member).includes(role) ? invitation.by : ownerOf(city);
      await mailer.send({
        to, subject: 'AWS Day ' + clean(city.name) + ' · ' + role + ' invitation declined',
        body: clean(preview(profile).name) + ' declined the invitation to apply as a ' + role + '.\n\n' +
          'Review other applicants in the event workspace.\nhttps://' + publicDomain + '/organize/?city=' + city.slug,
      });
      notified = true;
    } catch { /* The saved decision remains visible to the current committee. */ }
    return { declined: true, notified };
  }

  async function act(user, body) {
    switch (body.action) {
      case 'list': return list(user, body);
      case 'invite': return invite(user, body);
      case 'accept':
      case 'decline': return respond(user, body);
      default: throw new Problem(400, 'Choose a recruitment action.');
    }
  }
  return { act, pending };
}
