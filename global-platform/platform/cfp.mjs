import { randomUUID, randomBytes } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, emailAddress, localClock, publicEvent, text } from './event.mjs';
import { checkEdition, checkVersion, directoryEntry, eventKey, must, ownerOf, permissionsOf } from './editions.mjs';
import { defaults, download, formSettings, publicAnswers, responses, upload } from './cfp-fields.mjs';

export { publicAnswers };

const settingsKey = 'CFP_SETTINGS';
const draftKey = email => 'CFP_DRAFT#' + hash(email);
const inviteKey = email => 'CFP_CO#' + hash(email) + '#';
const agentKey = email => 'CFP_AGENT#' + hash(email) + '#';
const account = (city, email) => ({
  pk: 'USER#' + hash(email), sk: 'CITY#' + city.slug, item: directoryEntry(city),
});
const guard = (pk, sk, item) => ({ pk, sk, check: true, version: item?.version ?? null });
const isActive = row => row.role === 'speaker' && !row.withdrawnAt && !row.spam && !['declined', 'spam'].includes(row.status);
const noteExpiry = () => Math.floor(Date.now() / 1000) + 30 * 86400;

function core(raw, required = true) {
  const title = text(raw.title, 'session title', 180, required);
  const name = text(raw.name, 'speaker name', 160, required);
  const track = text(raw.track, 'track', 80);
  must(!/[\r\n]/.test(title + name + track), 400, 'Use one line for each name, title and track.');
  return { name, title, track, details: text(raw.details, 'abstract', 3500, required) };
}

function canEdit(settings, open) {
  return settings.edits === 'always' || (settings.edits === 'open' && open);
}

function checkSize(record) {
  must(Buffer.byteLength(JSON.stringify(record)) < 100_000, 413, 'Reduce the length of your responses.');
}

// Build a new draft from an owned application, never from the organizer's
// review data. The ordinary draft validator checks branch conditions again.
async function copyProposal({ store, pk, user, body, settings, guards }) {
  const row = await store.get(pk, 'APPLICATION#' + text(body.id, 'session ID', 129, true));
  must(row?.role === 'speaker' && row.email === user.email && !row.spam,
    403, 'Only the main speaker can copy a proposal.');
  must(row.version === body.version, 409, 'The proposal changed. Refresh before copying.');
  guards.push(checkVersion(row));
  const selected = body.fields ?? [];
  must(Array.isArray(selected) && selected.length <= 30, 400, 'Select answers to copy.');
  const answers = {};
  for (const { id, type, scope, label, options } of settings.fields) {
    if (!selected.includes(id) || scope === 'followup' || ['file', 'consent'].includes(type) ||
        row.questionLabels?.[id] !== label) continue;
    const old = row.answers?.[id];
    if (type === 'multi' && Array.isArray(old)) answers[id] = old.filter(value => options.includes(value));
    else if (typeof old === 'string' && type !== 'multi' && (type !== 'select' || options.includes(old))) answers[id] = old;
  }
  return { ...core(row, false), title: ('Copy of ' + row.title).slice(0, 180), answers };
}

function lateAllowed(settings, token) {
  return !!settings.lateHash && typeof token === 'string' && hash(token) === settings.lateHash;
}

function addresses(input, user, limit) {
  must(input == null || Array.isArray(input), 400, 'Provide a list of co-speaker emails.');
  const emails = [...new Set((input ?? []).map(emailAddress))];
  must(!emails.includes(user.email), 400, 'You are already the main speaker.');
  must(emails.length <= limit, 400, 'This event allows up to ' + limit + ' co-speakers.');
  return emails;
}

function checkForm(body, settings) {
  if (body.formVersion !== undefined) {
    must(body.formVersion === (settings.version ?? null), 409, 'The submission form changed. Refresh to see its latest questions.');
  }
}

export function createCfp({ store, getCity, getOrganizer, now, auth, mailer, sendMail, portalUrl, participants, isSuspect }) {
  function suspectAnswers(row, settings) {
    const textAnswers = settings.fields.filter(field => ['text', 'long'].includes(field.type))
      .map(field => row.answers?.[field.id]);
    return isSuspect?.({ title: row.track, details: textAnswers.join(' ') });
  }

  async function send(city, to, subject, content, kind = 'Invitation') {
    const message = {
      to, subject: 'AWS Day ' + city.name.replace(/[\r\n]/g, ' ') + ' • ' + subject,
      body: content + '\n\nSign in using this email address.\n' + portalUrl(city.slug, 'speaker'),
    };
    try {
      if (sendMail) await sendMail(message, { city, role: 'speaker', kind });
      else await mailer.send(message);
      return true;
    } catch {
      return false;
    }
  }

  async function config(pk) {
    return { ...defaults, ...await store.get(pk, settingsKey) };
  }

  async function workspace({ pk, user, member, archived, event, applicationRows }) {
    const manager = permissionsOf(member).includes('speaker');
    const [settings, draftRow, invited, agent] = await Promise.all([
      config(pk),
      !archived && store.get(pk, draftKey(user.email)),
      !archived ? store.list(pk, inviteKey(user.email)) : [],
      !archived ? store.list(pk, agentKey(user.email)) : [],
    ]);
    const { pk: unusedPk, sk, lateHash, notify, receipt, version = null, ...safe } = settings;
    if (!manager && !applicationRows?.some(row => row.role === 'speaker' && row.email === user.email &&
      row.status === 'approved' && isActive(row))) {
      safe.fields = settings.fields.filter(field => field.scope !== 'followup');
    }
    const visible = event?.published && !archived && publicEvent(event, now()).applicationOpen.speaker;
    const until = event?.sections?.speaker?.until;
    const untilAt = visible && until ? new Date(localClock(event.timezone)(until, 'deadline')).toISOString() : '';
    const coSessions = (await Promise.all(invited.map(async ({ id }) => {
      const row = await store.get(pk, 'APPLICATION#' + id);
      const me = row?.coSpeakers?.find(entry => entry.email === user.email);
      if (!me || me.declinedAt || row.spam) return null;
      return {
        id, version: row.version, title: row.title, details: row.details, track: row.track,
        name: row.name, status: row.status, withdrawnAt: row.withdrawnAt, me,
        ...(me.acceptedAt && row.status === 'approved' && !row.withdrawnAt
          ? { slot: row.slot, portal: event?.roleInfo?.speaker } : {}),
      };
    }))).filter(Boolean);
    return {
      ...safe, version, open: !!visible, untilAt,
      editable: !archived && canEdit(settings, visible),
      ...(manager ? { hasLateLink: !!lateHash, notify, receipt } : {}),
      draft: draftRow?.expiresAt > Date.now() / 1000 ? draftRow.draft : undefined, draftVersion: draftRow?.version ?? null,
      coSessions,
      prepared: agent.filter(entry => entry.expiresAt > Math.floor(Date.now() / 1000))
        .map(({ id, by, draft }) => ({ id, by, ...draft })),
    };
  }

  // Submission counts and the form revision are guarded in the same transaction
  // as the proposal. Count pre-existing applications on first use as well.
  async function prepare({ user, body, city, pk, row, open, invited = false }) {
    const settings = await config(pk);
    checkForm(body, settings);
    must(invited || open || lateAllowed(settings, body.late), 409, 'The call for speakers is closed.');
    const lock = 'CFP_LIMIT#' + hash(user.email);
    const previous = await store.get(pk, lock);
    const existing = (await store.list(pk, 'APPLICATION#' + hash(user.email) + '#'))
      .filter(item => item.role === 'speaker' && !item.withdrawnAt);
    // A direct submission with a different title may have arrived after
    // the invitation was opened. The limit record guards the remaining race.
    must(!invited || !existing.length, 409, 'You have already applied as a speaker for this event.');
    must(!settings.maxSubmissions || existing.length < settings.maxSubmissions,
      409, 'You have reached the submission limit for this event.');
    const emails = addresses(body.coSpeakers, user, settings.maxCoSpeakers);
    // An invitation submits the existing talk as-is. Do not invent answers
    // or consent to event-specific questions on the speaker's behalf.
    const data = invited ? { answers: {}, labels: {}, sharedAnswers: [], writes: [] }
      : await responses({ store, pk, user, body, settings });
    const writes = [
      guard(pk, settingsKey, settings),
      { pk, sk: lock, version: previous?.version ?? null, item: { version: randomUUID() } },
      ...data.writes,
      ...emails.map(email => ({ pk, sk: inviteKey(email) + row.id, version: null, item: { id: row.id } })),
    ];
    if (body.draftVersion) {
      must(typeof body.draftVersion === 'string', 400, 'Choose a draft.');
      writes.push({ pk, sk: draftKey(user.email), version: body.draftVersion });
    }
    const updated = {
      ...row, ...core(row), answers: data.answers, questionLabels: data.labels, sharedAnswers: data.sharedAnswers,
      evaluationFields: settings.fields.filter(field => field.review).map(field => field.id),
      coSpeakers: emails.map(email => ({ email })),
      publicSubmission: settings.share && body.publicSubmission === true,
    };
    if (body.agentId) {
      const sk = agentKey(user.email) + text(body.agentId, 'invitation ID', 40, true);
      const invitation = await store.get(pk, sk);
      must(invitation && invitation.expiresAt > Date.now() / 1000, 409, 'This invitation expired or was already used.');
      writes.push({ pk, sk, version: invitation.version });
      updated.agentEmail = invitation.by;
    }
    if (suspectAnswers(updated, settings)) updated.spam = true;
    checkSize(updated);
    if (emails.length) await auth.takeLimit('co-speaker-invites', user.email, 8, 86400);
    return { row: updated, writes };
  }

  async function submitted({ row, city }) {
    // Notifications are best effort. An email failure cannot roll back or
    // duplicate a transaction the applicant has already completed.
    if (!isActive(row)) return;
    const settings = await config(eventKey(city));
    const mails = [];
    if (settings.receipt) mails.push(send(city, row.email, 'Proposal received', 'Your proposal is now in the speaker portal.', 'Submission'));
    if (settings.notify) mails.push(send(city, ownerOf(city), 'New speaker proposal', 'Open your organizer workspace to review it.', 'Submission'));
    for (const co of row.coSpeakers ?? []) {
      mails.push(send(city, co.email, 'Co-speaker invitation',
        'A speaker invited you to present together. Review the abstract and accept or decline in your portal.'));
    }
    await Promise.allSettled(mails);
  }

  async function publicList(slug) {
    const city = await getCity(citySlug(slug));
    const pk = eventKey(city);
    const [settings, saved] = await Promise.all([config(pk), store.get(pk, 'EVENT')]);
    must(settings.share && saved?.event.published && publicEvent(saved.event, now()).applicationOpen.speaker,
      404, 'Public proposals are unavailable.');
    const submissions = await store.list(pk, 'APPLICATION#');
    return {
      title: saved.event.title,
      sessions: submissions.filter(row => row.publicSubmission && isActive(row))
        .map(row => ({ title: row.title, details: row.details, track: row.track, fields: publicAnswers(row) })),
    };
  }

  async function configure(user, body, slug) {
    const { city, guards, member } = await getOrganizer(slug, user);
    must(permissionsOf(member).includes('speaker'), 403, 'Speaker management access is required.');
    checkEdition(city, body);
    const pk = eventKey(city);
    const current = await config(pk);
    must(body.version === (current.version ?? null), 409, 'Refresh before changing the submission form.');
    const version = randomUUID();
    const token = body.action === 'issueLateLink' ? randomBytes(24).toString('hex') : '';
    const item = body.action === 'settings'
      ? { ...formSettings(body.settings), lateHash: current.lateHash, version }
      : { ...current, version, lateHash: token ? hash(token) : '' };
    if (body.action === 'settings') {
      // Reusing an identifier for a new kind of response could turn a
      // historical file or private answer into a public text field.
      for (const previous of current.fields) {
        const latest = item.fields.find(field => field.id === previous.id);
        must(!latest || (previous.type === latest.type && previous.scope === latest.scope),
          409, 'Remove the old question and create a new one to change its type or group.');
      }
    }
    await store.write(...guards, { pk, sk: settingsKey, item, version: current.version ?? null });
    return { version, ...(token ? { link: portalUrl(slug, 'speaker') + '#late=' + token } : {}) };
  }

  async function invitation({ pk, user, body, city, guards }) {
    const email = emailAddress(body.email);
    must(user.email !== email, 400, 'Enter the email of the speaker you represent.');
    const id = randomUUID();
    const item = { id, by: user.email, draft: core(body), expiresAt: noteExpiry(), version: randomUUID() };
    await auth.takeLimit('speaker-agent', user.email, 5, 86400);
    await store.write(...guards, { pk, sk: agentKey(email) + id, version: null, item });
    return { emailSent: await send(city, email, 'Review a proposal',
      'Someone prepared a speaker proposal on your behalf. Only you can approve and submit it. Review it or dismiss it in your portal.') };
  }

  async function coResponse({ pk, user, body, city, guards, saved }) {
    const id = text(body.id, 'session ID', 129, true);
    const row = await store.get(pk, 'APPLICATION#' + id);
    const invited = row?.coSpeakers?.find(entry => entry.email === user.email);
    must(invited && !invited.declinedAt, 403, 'Only the invited speaker can answer.');
    must(row.version === body.version, 409, 'The proposal changed. Refresh before responding.');
    const accept = body.action === 'acceptCo';
    let answer;
    if (accept) {
      must(isActive(row), 409, 'This session is no longer open to co-speakers.');
      must(body.consent === true, 400, 'Confirm your participation and public profile.');
      answer = {
        email: user.email, acceptedAt: now().toISOString(), name: text(body.name, 'speaker name', 100, true),
        title: text(body.title, 'title', 180), bio: text(body.bio, 'biography', 1000, true),
      };
      guards.push(account(city, user.email));
    } else answer = { email: user.email, declinedAt: now().toISOString() };
    const coSpeakers = row.coSpeakers.map(co => co.email === user.email ? answer : co);
    const publish = row.status === 'approved';
    await participants.commit({ pk, user, row, city, guards, saved, publish }, { ...row, coSpeakers });
    return { accepted: accept };
  }

  async function edit({ pk, user, body, city, guards, saved, settings, open }) {
    const id = text(body.id, 'session ID', 129, true);
    const row = await store.get(pk, 'APPLICATION#' + id);
    must(row && row.email === user.email && row.role === 'speaker', 403, 'Only the main speaker can change this proposal.');
    must(row.version === body.version, 409, 'Your proposal changed. Refresh before saving.');
    must(isActive(row), 409, 'This proposal is closed.');
    const followup = body.action === 'followup';
    const ctx = { city, row, user, pk, guards, saved, publish: false };
    if (body.action === 'inviteCo' || body.action === 'removeCo') {
      must(canEdit(settings, open), 409, 'The invitation window has closed.');
      const email = emailAddress(body.email);
      const index = inviteKey(email) + id;
      const prior = (row.coSpeakers ?? []).find(item => item.email === email);
      must(email !== user.email && !prior?.acceptedAt, 400, 'This person is already on the session.');
      const coSpeakers = (row.coSpeakers ?? []).filter(item => item.email !== email);
      if (body.action === 'removeCo') {
        must(prior && !prior.declinedAt, 404, 'Pending invitation not found.');
        guards.push({ pk, sk: index });
        await participants.commit(ctx, { ...row, coSpeakers });
        return { removed: true };
      }
      must(!prior?.declinedAt, 409, 'This person declined the invitation.');
      must(coSpeakers.filter(co => !co.declinedAt).length < settings.maxCoSpeakers, 409, 'The co-speaker limit has been reached.');
      await auth.takeLimit('co-speaker-invites', user.email, 8, 86400);
      if (!prior) {
        guards.push({ pk, sk: index, version: null, item: { id } });
        await participants.commit(ctx, { ...row, coSpeakers: [...coSpeakers, { email }] });
      } else {
        await store.write(...guards, checkVersion(saved), checkVersion(row));
      }
      return { emailSent: await send(city, email, 'Co-speaker invitation',
        'A speaker invited you to present together. Review the abstract and accept or decline in your portal.') };
    }
    if (body.action === 'withdraw') {
      must(body.confirm === true && row.status !== 'approved', 409, 'Use the invitation controls to withdraw an approved session.');
      await participants.commit(ctx, { ...row, withdrawnAt: now().toISOString(), status: 'declined', publicSubmission: false });
      return { withdrawn: true };
    }
    must(followup ? row.status === 'approved' && settings.fields.some(field => field.scope === 'followup')
      : canEdit(settings, open), 409, 'Editing is closed for this submission.');
    const data = await responses({ store, pk, user, body, settings, previous: row, followup });
    const change = { ...row, answers: { ...row.answers }, questionLabels: { ...row.questionLabels } };
    for (const field of settings.fields.filter(item => (item.scope === 'followup') === followup)) {
      delete change.answers[field.id];
      delete change.questionLabels[field.id];
    }
    Object.assign(change.answers, data.answers);
    Object.assign(change.questionLabels, data.labels);
    if (!followup) {
      Object.assign(change, core(body), { sharedAnswers: data.sharedAnswers,
        publicSubmission: settings.share && body.publicSubmission === true });
      must(!isSuspect?.(change), 400, 'Remove promotional text and excess URLs before saving.');
      change.evaluationFields = settings.fields.filter(field => field.review).map(field => field.id);
      ctx.publish = row.status === 'approved';
    }
    must(!suspectAnswers({ track: followup ? '' : change.track, answers: data.answers }, settings),
      400, 'Remove promotional text and excess URLs before saving.');
    // Do not count committee notes, review history or messages against the
    // applicant's response allowance.
    checkSize({ ...core(change, false), answers: change.answers, questionLabels: change.questionLabels,
      sharedAnswers: change.sharedAnswers });
    await participants.commit({ ...ctx, guards: [...guards, ...data.writes] }, change);
    return { saved: true };
  }

  async function update(user, body) {
    const slug = citySlug(body.slug);
    if (['settings', 'issueLateLink', 'disableLateLink'].includes(body.action)) return configure(user, body, slug);
    if (body.action === 'download') {
      const { pk, row } = await participants.access(user, body, body.year ?? null);
      const file = row.answers?.[body.question];
      must(row.role === 'speaker' && file?.id && file.id === body.fileId, 404, 'This file is unavailable.');
      return download(store, pk, file.id);
    }
    const city = await getCity(slug);
    checkEdition(city, body);
    const pk = eventKey(city);
    const [settings, saved] = await Promise.all([config(pk), store.get(pk, 'EVENT')]);
    checkForm(body, settings);
    must(saved?.event, 409, 'This event has no active call for speakers.');
    const open = saved.event.published && publicEvent(saved.event, now()).applicationOpen.speaker;
    const late = saved.event.published && lateAllowed(settings, body.late);
    const guards = [checkVersion(city), guard(pk, settingsKey, settings)];
    const context = { user, pk, body, saved, open, settings, guards, city };
    if (['edit', 'followup', 'withdraw', 'inviteCo', 'removeCo'].includes(body.action)) return edit(context);
    if (['acceptCo', 'declineCo'].includes(body.action)) return coResponse(context);
    guards.push(checkVersion(saved));
    if (body.action === 'dismiss') {
      const sk = agentKey(user.email) + text(body.agentId, 'invitation', 40, true);
      await store.write(...guards, { pk, sk });
      return { dismissed: true };
    }
    if (body.action === 'upload') {
      const field = settings.fields.find(item => item.id === body.question);
      if (field?.scope === 'followup' || (!open && !late)) {
        const { row } = await participants.access(user, body);
        must(row.role === 'speaker' && row.email === user.email && isActive(row) &&
          (field?.scope === 'followup' ? row.status === 'approved' : canEdit(settings, open)),
        403, 'You cannot upload this file.');
      }
      return upload({ ...context, store, auth });
    }
    must(open || late, 409, 'This call for speakers is closed.');
    if (body.action === 'agent') return invitation(context);
    const draft = body.action === 'saveDraft' || body.action === 'copyDraft';
    must(draft || body.action === 'discardDraft', 400, 'Choose a submission action.');
    const version = randomUUID();
    const write = { pk, sk: draftKey(user.email), version: body.draftVersion ?? null };
    must(write.version === null || typeof write.version === 'string', 400, 'Choose a draft.');
    if (draft) {
      const values = body.action === 'copyDraft' ? await copyProposal({ ...context, store }) : body.draft || {};
      const data = await responses({ store, pk, user, settings, body: values, draft: true });
      const stored = {
        ...core(values, false), answers: data.answers,
        coSpeakers: text(values.coSpeakers, 'co-speakers', 3000),
        agentId: text(values.agentId, 'invitation ID', 40), publicSubmission: values.publicSubmission === true,
        shareAnswers: values.shareAnswers === true,
      };
      checkSize(stored);
      write.item = { draft: stored, version, expiresAt: noteExpiry() };
    }
    await auth.takeLimit('proposal-draft', user.email, 900);
    await store.write(...guards, write);
    return { version: draft ? version : null };
  }

  return { workspace, update, prepare, submitted, publicList };
}
