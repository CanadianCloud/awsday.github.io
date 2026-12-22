import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { conflicted } from './desk.mjs';
import { checkVersion, cityKey, editionOf, eventKey, must, permissionsOf } from './editions.mjs';
import { applicationRole, citySlug, emailAddress, Problem, text } from './event.mjs';
import { cityMailAddress } from './mail-address.mjs';
import { WriteConflict } from './storage.mjs';

const PAGE = 30;
const QUEUE = 'MAILBOX_QUEUE';
const BATCH = 5;
const folders = ['inbox', 'sent', 'drafts', 'scheduled', 'outbox', 'archive', 'trash', 'portal'];
const mailKey = (city, edition) => eventKey(city, edition) + '#MAILBOX';
const messageKey = (pk, id, offset) => pk + '#MESSAGES#' + id + '#' + Math.floor(offset / PAGE);
const readKey = (pk, user) => pk + '#READ#' + hash(user.email);
const canUseMailbox = member => permissionsOf(member).includes('communications');
const activeApplicant = row => !row.spam && !row.demo && !row.synthetic && !row.sample && !row.withdrawnAt;
const people = row => [row, ...(row.coSpeakers || []).filter(co => co.acceptedAt && !co.declinedAt)];
const unique = items => [...new Set(items)];
const preview = body => body.replace(/\s+/gu, ' ').trim().slice(0, 220);
const change = (pk, sk, item, version = null) => ({ pk, sk, item: { ...item, version: randomUUID() }, version });
const rowWrite = (pk, item, previous) => change(pk, 'ROW#' + item.id, item, previous?.version);
const isSending = row => row.status === 'sending' || row.status === 'scheduled';
const normalFolder = row => row.kind === 'thread' ? (row.inbox ? 'inbox' : 'sent') :
  row.status === 'draft' ? 'drafts' : row.status === 'scheduled' ? 'scheduled' : 'outbox';

function validId(value) {
  must(typeof value === 'string' && /^[\w-]{8,80}$/.test(value), 400, 'Choose a valid mailbox item.');
  return value;
}

function subjectLine(value, required) {
  const subject = text(value, 'subject', 160, required);
  must(!/[\x00-\x1f\x7f]/.test(subject), 400, 'Use a single line for the subject.');
  return subject;
}

function fileMetadata(files = [], inbound = false) {
  must(Array.isArray(files) && files.length <= 5, 400, 'Attach up to five files.');
  let total = 0;
  return files.map(file => {
    must(file && typeof file.id === 'string' && file.id.length <= 180 && !/[\x00-\x1f/\\]/.test(file.id) &&
      file.id !== '..' && file.id !== '.' && file.id && Number.isSafeInteger(file.size) && file.size >= 0,
    400, 'Choose a valid attachment.');
    total += file.size;
    must(inbound || total <= 2 * 1024 * 1024, 413, 'Attachments cannot exceed 2 MB in total.');
    return { id: file.id, name: text(file.name, 'file name', 255, true), type: text(file.type, 'file type', 150), size: file.size };
  });
}

// Store IDs without angle brackets. SES returns the local part only; normal
// replies include the regional amazonses.com domain. Never join by subject.
function wireIds(input) {
  const tokens = (Array.isArray(input) ? input : [input]).filter(s => typeof s === 'string')
    .join(' ').slice(-8192).split(/[\s<>,]+/);
  return tokens.filter(s => /^[\x21-\x7e]{1,400}$/.test(s)).slice(-12);
}

function messageLink(city, contact, wireId) {
  const normalized = wireId.replace(/@(?:[\w-]+\.)*amazonses\.com$/i, '');
  return { pk: cityKey(city.slug) + '#MAILBOX_LINKS', sk: hash(contact + '\n' + normalized) };
}

function itemView(row, marker) {
  const { pk, sk, refs, incoming, replyUntil, cursor, ...item } = row;
  const unread = row.kind === 'thread' && (marker?.force === true || !!incoming && marker?.seen !== incoming);
  return { ...item, unread };
}

function versionMatches(row, body) {
  must(row && row.version === body.version, 409, 'This item changed. Refresh before continuing.');
}

function mailboxContacts(applications, member, email) {
  const permissions = permissionsOf(member);
  const contacts = new Map();
  for (const row of applications) {
    if (!activeApplicant(row) || !permissions.includes(row.role) || conflicted(row, email)) continue;
    for (const person of people(row)) {
      const entry = contacts.get(person.email) ?? { name: person.name || person.email, email: person.email, roles: [], approvedRoles: [] };
      if (!entry.roles.includes(row.role)) entry.roles.push(row.role);
      if (row.status === 'approved' && !entry.approvedRoles.includes(row.role)) entry.approvedRoles.push(row.role);
      contacts.set(person.email, entry);
    }
  }
  return [...contacts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function portalItems(records, applications, member, email) {
  const visible = permissionsOf(member);
  const threads = new Map(records.map(record => [record.sk.slice('THREAD#'.length), record]));
  return applications.flatMap(row => {
    const entry = threads.get(row.id);
    if (!entry || !visible.includes(row.role) || row.email === email || conflicted(row, email)) return [];
    const { at, from, count } = entry;
    return [{
      kind: 'portal', folder: 'portal', id: row.id, role: row.role, name: row.name, contact: row.email,
      subject: row.title || row.name, preview: row.role, updatedAt: at, latestFrom: from, count,
      status: from === 'applicant' ? 'awaiting' : 'replied', conversation: { at, from, count },
    }];
  });
}

function inFolder(row, folder) {
  return row.folder === folder || folder === 'sent' && row.sent && row.folder === 'inbox';
}

export function createMailbox({
  store, getOrganizer, getTeam, getCity, readEdition, masterAdminEmail, auth, now = () => new Date(),
  sendCityMail, resolveAttachments, digest,
}) {
  async function access(user, input, allowArchive = false) {
    const slug = citySlug(input.slug);
    const context = await getOrganizer(slug, user);
    const { city, member } = context;
    const address = cityMailAddress(slug);
    must(canUseMailbox(member) && address, 403, 'Ask the city owner for mailbox access.');
    const archived = input.year != null;
    must(!archived || allowArchive, 409, 'Past mailboxes are read only.');
    const edition = archived ? await readEdition(city, input.year, member.role === 'owner' || user.masterAdmin) : editionOf(city);
    must(input.edition === edition, 409, 'The event year changed. Refresh this mailbox.');
    return { ...context, slug, edition, address, archived, pk: eventKey(city, edition), mail: mailKey(city, edition) };
  }

  async function summaries(pk, user) {
    const [rows, markers] = await Promise.all([store.list(pk, 'ROW#'), store.list(readKey(pk, user))]);
    const byThread = new Map(markers.map(r => [r.sk, r]));
    return rows.map(row => itemView(row, byThread.get(row.id)));
  }

  async function unread(user, city) {
    if (!cityMailAddress(city.slug)) return 0;
    const { member } = await getOrganizer(city.slug, user);
    if (!canUseMailbox(member)) return 0;
    return (await summaries(mailKey(city), user)).filter(item => item.folder === 'inbox' && item.unread).length;
  }

  async function findItem(pk, id) {
    return must(await store.get(pk, 'ROW#' + validId(id)), 404, 'Mailbox item unavailable.');
  }

  async function detail(user, ctx, query) {
    const { mail } = ctx;
    const row = await findItem(mail, query.id);
    const item = itemView(row, await store.get(readKey(mail, user), row.id));
    if (item.kind === 'job') {
      const record = await store.get(mail, 'CONTENT#' + item.id);
      return { item, draft: record.draft, delivery: item.delivery, messages: [], before: null };
    }
    const end = Number(query.before ?? item.count);
    must(Number.isSafeInteger(end) && end > 0 && end <= item.count, 400, 'Refresh the conversation.');
    const start = Math.max(0, end - PAGE);
    const keys = unique([messageKey(mail, item.id, start), messageKey(mail, item.id, end - 1)]);
    const messages = (await Promise.all(keys.map(pk => store.list(pk)))).flat()
      .filter(m => m.index >= start && m.index < end)
      .sort((a, b) => a.index - b.index)
      .map(({ pk, sk, version, index, ...message }) => message);
    return { item, messages, before: start || null };
  }

  async function view(user, query) {
    const ctx = await access(user, query, true);
    if (query.id) return detail(user, ctx, query);
    const { mail, pk, city, member, address } = ctx;
    const folder = query.folder || 'inbox';
    const filter = query.filter || 'all';
    const search = text(query.q, 'search', 200).toLowerCase();
    const requested = Number(query.page || 1);
    must(folders.includes(folder) && ['all', 'assigned', 'unread', 'awaiting', 'replied'].includes(filter) &&
      Number.isSafeInteger(requested) && requested > 0, 400, 'Choose a valid mailbox page.');
    const canSeeApplicants = permissionsOf(member).some(role => ['speaker', 'volunteer', 'sponsor'].includes(role));
    const [rows, settings, team, applications, portal] = await Promise.all([
      summaries(mail, user), store.get(mail, 'SETTINGS'), getTeam(city),
      canSeeApplicants ? store.list(pk, 'APPLICATION#') : [], canSeeApplicants ? store.list(pk, 'THREAD#') : [],
    ]);
    rows.push(...portalItems(portal, applications, member, user.email));
    const counts = Object.fromEntries(folders.map(key => [key, rows.filter(row => inFolder(row, key)).length]));
    counts.unread = rows.filter(row => row.folder === 'inbox' && row.unread).length;
    const filtered = rows.filter(item =>
      inFolder(item, folder) && (filter === 'all' || (filter === 'assigned' && item.assignedTo === user.email) ||
        (filter === 'unread' && item.unread) || filter === item.status) &&
      [item.contact, item.subject, item.preview, item.assignedTo, item.name].some(field => field?.toLowerCase().includes(search)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
    const page = Math.min(requested, pages);
    return {
      address, counts, items: filtered.slice((page - 1) * PAGE, page * PAGE), page, pages,
      contacts: mailboxContacts(applications, member, user.email), team: team.filter(canUseMailbox).map(m => m.email),
      signature: settings?.signature || '', templates: settings?.templates || [], settingsVersion: settings?.version ?? null,
    };
  }

  // The lookup key includes the city AND the remote address. A copied
  // References header can never attach another sender to a conversation.
  async function incomingTarget(input) {
    let city, contact;
    try {
      const slug = citySlug(input.slug);
      const address = cityMailAddress(slug);
      contact = emailAddress(input.from);
      if (!address || address === contact) return null;
      city = await getCity(slug);
    } catch (error) {
      if (error instanceof Problem && [400, 404].includes(error.status)) return null;
      throw error;
    }
    const wireId = wireIds(input.messageId)[0];
    const identifiers = unique([wireId, ...wireIds(input.inReplyTo), ...wireIds(input.references).reverse()].filter(Boolean)).slice(0, 12);
    const linked = await Promise.all(identifiers.map(key => {
      const ref = messageLink(city, contact, key);
      return store.get(ref.pk, ref.sk);
    }));
    const match = linked.find(Boolean);
    const edition = match?.edition ?? editionOf(city);
    return { city, contact, wireId, edition, threadId: match?.threadId, duplicate: !!(wireId && linked[0]) };
  }

  async function incomingEdition(input) {
    return (await incomingTarget(input))?.edition ?? null;
  }

  // A thread index, message and Message-ID mapping are committed together.
  // If new mail changes the summary while a send is in progress, retry the
  // write only, never the actual SES call.
  async function append({ city, edition, message, threadId, contact, wireId, guards, answered }) {
    const mail = mailKey(city, edition);
    const id = threadId ?? randomUUID();
    const inbound = message.direction === 'in';
    const ref = wireId && messageLink(city, contact, wireId);
    for (let attempt = 0; attempt < 4; attempt++) {
      const prior = threadId && await findItem(mail, threadId);
      must(!prior || (prior.kind === 'thread' && prior.contact === contact), 409, 'Conversation recipient changed.');
      const index = prior?.count ?? 0;
      const incoming = inbound ? message.id : prior?.incoming;
      const inbox = !!incoming;
      const awaiting = inbound || (inbox && answered !== incoming);
      const item = {
        kind: 'thread', id, contact, subject: prior?.subject || message.subject,
        count: index + 1, updatedAt: message.at, preview: preview(message.body), incoming,
        refs: unique([...(prior?.refs || []), wireId].filter(Boolean)).slice(-12),
        hasAttachments: !!(message.attachments.length || prior?.hasAttachments),
        folder: inbox ? 'inbox' : 'sent', inbox, sent: !inbound || !!prior?.sent,
        status: awaiting ? 'awaiting' : inbox ? 'replied' : 'sent', assignedTo: prior?.assignedTo || '',
      };
      const writes = [
        rowWrite(mail, item, prior),
        change(messageKey(mail, id, index), String(index).padStart(12, '0'), { ...message, index }),
        ...guards,
      ];
      if (ref) writes.push(change(ref.pk, ref.sk, { threadId: id, edition }));
      // Commit the alert with the message and its duplicate check. Replies to a
      // past edition must never notify the current year's committee.
      if (inbound && edition === editionOf(city)) writes.push(digest.group(city, 'mailbox', 'inbox'));
      try {
        await store.write(...writes);
        return { id, duplicate: false };
      } catch (error) {
        if (!(error instanceof WriteConflict) || attempt === 3) throw error;
        const duplicate = ref && await store.get(ref.pk, ref.sk);
        if (duplicate) return { id: duplicate.threadId, duplicate: true };
        await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)));
      }
    }
  }

  async function receive(input) {
    const target = must(await incomingTarget(input), 404, 'No mailbox for this recipient.');
    const { city, contact, wireId, edition, threadId, duplicate } = target;
    must(wireId, 400, 'A stable incoming message identifier is required.');
    if (duplicate) return { id: threadId, duplicate: true };
    must(input.edition == null || input.edition === edition, 409, 'The delivery edition changed.');
    const subject = String(input.subject || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 500) || '(No subject)';
    const body = String(input.body || '').slice(0, 60_000);
    const received = new Date(input.receivedAt ?? now());
    const message = {
      id: randomUUID(), direction: 'in', at: Number.isFinite(received.getTime()) ? received.toISOString() : now().toISOString(),
      from: contact, to: cityMailAddress(city.slug), subject, body, attachments: fileMetadata(input.attachments, true),
    };
    return append({ city, edition, message, threadId, contact, wireId, guards: [checkVersion(city)] });
  }

  async function settings(ctx, body) {
    must(body.version === null || typeof body.version === 'string', 409, 'Refresh the mailbox settings.');
    must(Array.isArray(body.templates) && body.templates.length <= 20, 400, 'Save up to 20 templates.');
    const templates = body.templates.map(template => {
      must(template && typeof template === 'object', 400, 'Check the template.');
      return {
        id: template.id ? validId(template.id) : randomUUID(), name: text(template.name, 'template name', 80, true),
        subject: subjectLine(template.subject, false), body: text(template.body, 'template message', 3000, true),
      };
    });
    must(unique(templates.map(t => t.id)).length === templates.length, 400, 'Choose distinct templates.');
    const signature = text(body.signature, 'signature', 1000);
    const write = change(ctx.mail, 'SETTINGS', { templates, signature }, body.version);
    await store.write(...ctx.guards, write);
    return { version: write.item.version, templates, signature };
  }

  async function updateItem(ctx, user, body) {
    const { action } = body;
    const { mail, city, guards } = ctx;
    const row = await findItem(mail, body.id);
    versionMatches(row, body);
    const next = { ...row };
    const extra = [];
    switch (action) {
      case 'read':
      case 'unread': {
        must(row.kind === 'thread', 400, 'Choose an email conversation.');
        const marker = { seen: row.incoming || '', force: action === 'unread' };
        await store.write(...guards, checkVersion(row), { pk: readKey(mail, user), sk: row.id, item: marker });
        return itemView(row, marker);
      }
      case 'assign': {
        must(row.kind === 'thread', 400, 'Choose an email conversation.');
        const assignedTo = body.assignedTo ? emailAddress(body.assignedTo) : '';
        if (assignedTo) {
          const team = await getTeam(city);
          must(team.some(member => member.email === assignedTo && canUseMailbox(member)),
            400, 'Choose a member with mailbox access.');
          const assignee = await getOrganizer(city.slug, { email: assignedTo });
          must(canUseMailbox(assignee.member), 409, 'That member no longer has mailbox access.');
          if (assignee.member.role === 'organizer' && assignedTo !== user.email) extra.push(checkVersion(assignee.member));
        }
        next.assignedTo = assignedTo;
        break;
      }
      case 'cancel': {
        must(row.kind === 'job' && row.status === 'scheduled', 409, 'This message is no longer scheduled.');
        const queued = await store.get(QUEUE, row.id);
        must(queued && queued.mail === mail, 409, 'Refresh the outbox.');
        extra.push({ pk: QUEUE, sk: row.id, version: queued.version });
        next.status = 'draft';
        next.folder = 'drafts';
        next.scheduledAt = null;
        next.updatedAt = now().toISOString();
        delete next.delivery;
        break;
      }
      case 'archive':
        must(row.kind === 'thread' && row.folder !== 'trash', 400, 'Choose an active conversation.');
        next.folder = 'archive';
        break;
      case 'trash':
        must(!isSending(row), 409, 'Cancel the scheduled send before moving it to trash.');
        next.folder = 'trash';
        break;
      case 'restore':
        must(['trash', 'archive'].includes(row.folder), 400, 'This item is already active.');
        next.folder = normalFolder(row);
        break;
      default: throw new Problem(400, 'Choose a mailbox action.');
    }
    const write = rowWrite(mail, next, row);
    await store.write(...guards, write, ...extra);
    return itemView(write.item, await store.get(readKey(mail, user), row.id));
  }

  async function compose(ctx, user, body) {
    const { address, edition, slug, mail } = ctx;
    const { action } = body;
    const enqueue = action !== 'draft';
    const requestKey = 'REQUEST#' + hash(user.email + '#' + validId(body.requestId));
    const fingerprint = hash(JSON.stringify(body));
    const replay = async () => {
      const prior = await store.get(mail, requestKey);
      if (!prior) return null;
      must(prior.fingerprint === fingerprint, 409, 'Send this edited message as a new request.');
      return itemView(await findItem(mail, prior.id));
    };
    const existing = await replay();
    if (existing) return existing;
    const previous = body.id ? await findItem(mail, body.id) : null;
    if (previous) {
      versionMatches(previous, body);
      must(previous.kind === 'job' && previous.folder === 'drafts', 409, 'Only an active draft can be edited.');
    }
    const id = previous?.id || randomUUID();
    must(Array.isArray(body.to ?? []) && (body.to?.length || 0) <= 250 && Array.isArray(body.roles ?? []),
      400, 'Choose groups or up to 250 email addresses.');
    const to = unique((body.to ?? []).map(emailAddress));
    const roles = unique((body.roles ?? []).map(applicationRole));
    must(!to.includes(address), 400, 'Remove this mailbox from the recipients.');
    must(!enqueue || to.length || roles.length, 400, 'Choose at least one recipient.');
    const subject = subjectLine(body.subject, enqueue);
    const content = text(body.body, 'message', 20000, enqueue);
    const replyTo = body.replyTo || '';
    const replyVersion = body.replyVersion ? validId(body.replyVersion) : null;
    let thread;
    if (replyTo) {
      thread = await findItem(mail, replyTo);
      must(thread.kind === 'thread' && thread.folder !== 'trash' && to.length === 1 && !roles.length &&
        thread.contact === to[0], 400, 'Reply to the original participant only.');
      if (enqueue) {
        must((!replyVersion || thread.version === replyVersion) && !(thread.replyUntil > +now()),
          409, 'This conversation changed. Reopen it to check the latest reply before sending.');
      }
    }
    let scheduledAt = null;
    const at = now();
    if (action === 'schedule') {
      const due = typeof body.scheduledAt === 'string' && Date.parse(body.scheduledAt);
      must(due && due > +at && due - at <= 365 * 86400_000, 400, 'Schedule a future time within one year.');
      scheduledAt = new Date(due).toISOString();
    }
    must(Array.isArray(body.attachments ?? []) && (body.attachments?.length || 0) <= 5, 400, 'Attach up to five files.');
    const attachments = body.attachments?.length
      ? fileMetadata(await resolveAttachments({ slug, edition, attachments: body.attachments, user })) : [];
    const draft = { to, roles, subject, body: content, replyTo, replyVersion, attachments, scheduledAt };
    const settings = enqueue && await store.get(mail, 'SETTINGS');
    const status = !enqueue ? 'draft' : scheduledAt ? 'scheduled' : 'sending';
    const row = {
      kind: 'job', id, subject, status, updatedAt: at.toISOString(), scheduledAt, author: user.email,
      preview: preview(content), hasAttachments: !!attachments.length, count: 0,
      contact: [...to, ...roles.map(role => 'Approved ' + role + 's')].join(', ').slice(0, 300),
    };
    row.folder = normalFolder(row);
    const queued = change(QUEUE, id, { mail, id, slug, edition, due: scheduledAt || row.updatedAt });
    if (enqueue) {
      must(typeof sendCityMail === 'function', 503, 'Mail service unavailable.');
      await auth.takeLimit('mailbox-send', slug + '/' + user.email, 60);
      if (roles.length || to.length > 1) await auth.takeLimit('mailbox-bulk', slug, 20);
    }
    const contentKey = 'CONTENT#' + id;
    const oldContent = previous && await store.get(mail, contentKey);
    const write = rowWrite(mail, row, previous);
    try {
      await store.write(
        ...ctx.guards, write,
        change(mail, contentKey, { draft, replyCount: thread?.count, signature: settings?.signature || '' }, oldContent?.version),
        change(mail, requestKey, { id, fingerprint }),
        ...(enqueue && thread ? [checkVersion(thread)] : []),
        ...(enqueue ? [queued] : []),
      );
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
      const result = await replay();
      if (result) return result;
      throw error;
    }
    if (action === 'send') {
      // The queue is durable before the first SES request. Large batches and
      // transient storage failures continue on the scheduled worker.
      await runSafely({ ...queued.item, pk: QUEUE, sk: id }, Date.now() + 8000);
      return itemView(await findItem(mail, id));
    }
    return itemView(write.item);
  }

  async function act(user, body) {
    const ctx = await access(user, body);
    if (body.action === 'settings') return settings(ctx, body);
    if (['send', 'schedule', 'draft'].includes(body.action)) return compose(ctx, user, body);
    return updateItem(ctx, user, body);
  }

  // A committee member must still hold the permission at dispatch, including
  // for later batches. Never turn a previously authorized queue entry into
  // permanent access to a city after a transfer or revocation.
  async function authorizedSender(row, queue) {
    const email = row.author;
    const user = { email, masterAdmin: !!masterAdminEmail && masterAdminEmail.toLowerCase() === email };
    try {
      const ctx = await access(user, queue);
      return ctx.mail === queue.mail ? ctx : null;
    } catch (error) {
      if (error instanceof Problem && [400, 403, 404, 409].includes(error.status)) return null;
      throw error;
    }
  }

  async function recipients(ctx, draft, cursor) {
    // Deduplicate across explicit recipients, roles, multiple proposals and
    // accepted co-speakers. Re-evaluate approvals when each batch is sent.
    const targets = new Map(draft.to.map(email => [email, null]));
    if (draft.roles.length) {
      for (const row of await store.list(ctx.pk, 'APPLICATION#')) {
        if (!draft.roles.includes(row.role) || row.status !== 'approved' || !activeApplicant(row)) continue;
        for (const person of people(row)) {
          if (!targets.has(person.email) && person.email !== ctx.address) targets.set(person.email, row);
        }
      }
    }
    return [...targets.entries()].map(([email, application]) => ({ email, application, key: hash(email) }))
      .filter(item => !cursor || item.key > cursor)
      .sort((a, b) => a.key < b.key ? -1 : 1);
  }

  async function deliver(ctx, queue, job, content, email, thread) {
    const { draft, signature } = content;
    const { slug, edition, city, address } = ctx;
    const message = {
      id: randomUUID(), direction: 'out', from: address, to: email, subject: draft.subject,
      body: draft.body + (signature ? '\n\n' + signature : ''), author: job.author,
      at: now().toISOString(), attachments: draft.attachments,
    };
    const references = thread?.refs || [];
    let response;
    try {
      response = await sendCityMail({
        slug, edition, from: address, to: email, subject: message.subject, body: message.body,
        attachments: message.attachments, inReplyTo: references.at(-1) || '', references,
      });
    } catch {
      return 'failed';
    }
    const wireId = wireIds(response?.messageId || response?.MessageId || response)[0];
    try {
      const saved = await append({
        city, edition, message, threadId: thread?.id, contact: email, wireId,
        guards: [checkVersion(queue)], answered: thread?.incoming,
      });
      return saved.duplicate ? 'unknown' : 'sent';
    } catch {
      // A successful send followed by a failed database commit must never
      // be retried automatically. Surface it as unconfirmed in the outbox.
      return 'unknown';
    }
  }

  async function dispatch(queue, deadline) {
    const { id, mail } = queue;
    const [row, content] = await Promise.all([findItem(mail, id), store.get(mail, 'CONTENT#' + id)]);
    if (!isSending(row) || queue.due > now().toISOString()) return;
    const ctx = await authorizedSender(row, queue);
    const delivery = { sent: 0, failed: 0, unknown: 0, pending: 0, ...row.delivery };
    // Claiming a batch advances the cursor BEFORE sending. When the previous
    // worker expires its reserved recipients are uncertain, never resent.
    if (delivery.sending) {
      delivery.unknown += delivery.sending;
      delivery.sending = 0;
    }
    const draft = content.draft;
    const thread = ctx && draft.replyTo && await findItem(mail, draft.replyTo);
    const available = ctx && (!thread || (thread.folder !== 'trash' && thread.count === content.replyCount));
    if (available && thread?.replyUntil > +now()) return;
    const targets = available ? await recipients(ctx, draft, row.cursor) : [];
    const batch = targets.slice(0, BATCH);
    const item = { ...row, delivery, updatedAt: now().toISOString(), status: 'sending', folder: 'outbox' };
    async function finish(oldRow, oldQueue) {
      delivery.total = delivery.sent + delivery.unknown + delivery.failed + delivery.pending;
      if (!delivery.pending) {
        item.status = !delivery.sent ? 'failed' : delivery.unknown || delivery.failed ? 'partial' : 'sent';
      }
      const job = rowWrite(mail, item, oldRow);
      const next = delivery.pending ? change(QUEUE, id, { ...oldQueue, due: now().toISOString() }, oldQueue.version) :
        { pk: QUEUE, sk: id, version: oldQueue.version };
      await store.write(job, next);
      return delivery.pending ? next.item : null;
    }
    if (!batch.length) {
      if (!available) {
        delivery.failed += row.cursor ? delivery.pending : Math.max(draft.to.length, 1);
        item.failure = ctx ? 'Conversation changed before delivery.' : 'Sender access or event year changed.';
      }
      delivery.pending = 0;
      return finish(row, queue);
    }
    if (Date.now() >= deadline) return;
    item.cursor = batch.at(-1).key;
    delivery.pending = targets.length - batch.length;
    delivery.sending = batch.length;
    delivery.total = delivery.sent + delivery.failed + delivery.unknown + targets.length;
    const lease = change(QUEUE, id, { ...queue, due: new Date(+now() + 120000).toISOString() }, queue.version);
    const claimed = rowWrite(mail, item, row);
    const applications = new Map();
    for (const { application } of batch) if (application) applications.set(application.sk, application);
    // Do not let two committee members unknowingly reply to one message at
    // the same time. A later participant reply reopens the conversation.
    const replyClaim = thread ? [rowWrite(mail, { ...thread, replyUntil: +now() + 120000 }, thread)] : [];
    await store.write(...ctx.guards, ...[...applications.values()].map(checkVersion), ...replyClaim, claimed, lease);
    const active = { ...lease.item, pk: QUEUE, sk: id };
    const outcomes = await Promise.all(batch.map(({ email }) => deliver(ctx, active, item, content, email, thread)));
    for (const outcome of outcomes) delivery[outcome]++;
    delivery.sending = 0;
    return finish(claimed.item, active);
  }

  async function runSafely(queue, deadline) {
    try {
      return await dispatch(queue, deadline);
    } catch (error) {
      if (!(error instanceof WriteConflict)) console.error('Mailbox worker paused', error?.name);
      return null;
    }
  }

  async function tick({ deadline = Date.now() + 12000 } = {}) {
    const due = (await store.list(QUEUE)).filter(queue => queue.due <= now().toISOString())
      .sort((a, b) => a.due.localeCompare(b.due));
    let batches = 0;
    // Rotate through due cities so one long broadcast cannot monopolize a run.
    while (due.length && Date.now() < deadline && batches < 20) {
      const remaining = await runSafely(due.shift(), deadline);
      if (remaining) due.push(remaining);
      batches++;
    }
    return { batches };
  }

  return { access, view, act, unread, incomingEdition, receive, tick };
}
