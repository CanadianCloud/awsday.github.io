import { randomUUID } from 'node:crypto';
import { hash } from './auth.mjs';
import { citySlug, text } from './event.mjs';
import { checkEdition, checkVersion, eventKey, must, permissionsOf } from './editions.mjs';

const plansKey = 'EVAL#PLAN#';
const ballotsKey = 'EVAL#BALLOT#';
const planKey = id => plansKey + id;
const prefix = (id, email) => ballotsKey + id + '#' + hash(email) + '#';
const allowed = p => p.includes('speaker') || p.includes('evaluator');
const eligible = row => row.role === 'speaker' && !row.spam && !row.withdrawnAt &&
  ['submitted', 'shortlisted', 'waitlisted', 'approved', 'declined'].includes(row.status);
const conflict = (row, email) => row.email === email || row.agentEmail === email ||
  row.coSpeakers?.some(person => person.email === email && person.acceptedAt && !person.declinedAt);
const reviewerEmails = team => team.filter(member => allowed(permissionsOf(member))).map(member => member.email);
const permittedFields = settings => (settings?.fields || []).filter(q => q.scope === 'session' && q.review === true && q.type !== 'file')
  .map(({ id, label }) => ({ id, label }));

// Application identifiers encode the applicant's email hash. Evaluators get
// plan-specific aliases instead. Never send the plan secret or raw application
// records to a restricted reviewer, even in a non-anonymous plan.
const alias = (plan, row) => hash(plan.secret + '#' + row.id);
function proposal(plan, row, fields) {
  const visible = { id: alias(plan, row), title: row.title };
  if (!plan.blind) visible.author = [row.name, ...(row.coSpeakers || [])
    .filter(person => person.acceptedAt).map(person => person.name)].filter(Boolean).join(', ');
  if (plan.abstract) visible.details = row.details;
  if (plan.track) visible.track = row.track;
  visible.answers = [];
  for (const field of fields) {
    if (!plan.questions.includes(field.id) || (row.evaluationFields && !row.evaluationFields.includes(field.id))) continue;
    const raw = row.answers?.[field.id];
    if (typeof raw === 'string' || typeof raw === 'boolean' || (Array.isArray(raw) && raw.every(v => typeof v === 'string'))) {
      visible.answers.push({ label: field.label, answer: Array.isArray(raw) ? raw.join(', ') : String(raw) });
    }
  }
  visible.stamp = hash(JSON.stringify(visible));
  return visible;
}

function select(values, choices, message) {
  must(Array.isArray(values) && values.every(v => typeof v === 'string' && choices.has(v)), 400, message);
  return [...new Set(values)];
}

function configuration(body, current, rows, emails, fields) {
  const title = text(body.title, 'plan name', 110, true);
  const guidance = text(body.guidance, 'evaluation instructions', 2000);
  const mode = body.mode;
  must(['stars', 'yesno', 'comparison'].includes(mode), 400, 'Choose a scoring method.');
  const blind = body.blind !== false;
  if (current?.launched) {
    must(mode === current.mode && blind === current.blind, 409, 'Copy this plan to change its scoring or anonymity.');
  }
  const questions = select(body.questions ?? [], new Set(fields.map(f => f.id)), 'Choose a session field shared for evaluations.');
  const pool = new Set(rows.map(row => row.id));
  const sessions = body.sessions == null ? null : select(body.sessions, pool, 'Choose proposals for this event.');
  const available = new Set(emails);
  const reviewers = body.reviewers == null ? null : select(body.reviewers, available, 'Choose current evaluators or speaker managers.');
  must(!sessions || sessions.length, 400, 'Select at least one proposal.');
  must(!reviewers || reviewers.length, 400, 'Select at least one evaluator.');
  const bySession = body.bySession ?? {};
  must(typeof bySession === 'object' && !Array.isArray(bySession), 400, 'Check the proposal assignments.');
  const assignments = {};
  for (const [id, values] of Object.entries(bySession)) {
    must(pool.has(id) && (!sessions || sessions.includes(id)), 400, 'Check the selected proposals.');
    const reviewers = select(values, available, 'Choose current evaluators or speaker managers.');
    const row = rows.find(candidate => candidate.id === id);
    must(!reviewers.some(email => conflict(row, email)), 400, 'An author or agent cannot evaluate their own proposal.');
    if (reviewers.length) assignments[id] = reviewers;
  }
  return { title, guidance, mode, blind, abstract: body.abstract !== false, track: body.track !== false,
    questions, sessions, reviewers, bySession: assignments };
}

function assigned(plan, row, email) {
  if (conflict(row, email) || (plan.sessions && !plan.sessions.includes(row.id))) return false;
  const reviewers = plan.bySession[row.id] || plan.reviewers;
  return !reviewers || reviewers.includes(email);
}

function queue(plan, rows, fields, email, records) {
  const sessions = rows.filter(row => assigned(plan, row, email)).map(row => proposal(plan, row, fields))
    .sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(sessions.map(session => [session.id, session]));
  const conflicts = records.filter(record => record.conflict && byId.has(record.ids[0])).map(r => r.ids[0]);
  const skip = new Set(conflicts);
  const votes = records.filter(r => !r.conflict && r.ids.every((id, i) => !skip.has(id) && byId.get(id)?.stamp === r.stamps[i]))
    .map(({ ids, value, note, version, at }) => ({ ids, value, note, version, at }));
  const count = sessions.length - skip.size;
  const total = plan.mode === 'comparison' ? count * (count - 1) / 2 : count;
  return { sessions, conflicts, votes, total };
}

// Each reviewer gets one review per session or unordered pair. A tie counts as
// half a win for each proposal. Retain votes but exclude superseded versions,
// reassigned sessions, and declared conflicts from published totals.
function results(plan, rows, fields, emails, records) {
  const entries = new Map(rows.filter(r => !plan.sessions || plan.sessions.includes(r.id)).map(row =>
    [alias(plan, row), { title: row.title, speaker: row.name, assigned: 0, count: 0, points: 0 }]));
  const reviewers = [];
  const ballots = [];
  const grouped = new Map();
  for (const record of records) {
    if (!grouped.has(record.email)) grouped.set(record.email, []);
    grouped.get(record.email).push(record);
  }
  for (const email of emails) {
    const { sessions, conflicts, votes, total } = queue(plan, rows, fields, email, grouped.get(email) || []);
    if (!sessions.length) continue;
    reviewers.push({ email, completed: votes.length, total, conflicts: conflicts.length });
    for (const session of sessions) {
      if (!conflicts.includes(session.id)) entries.get(session.id).assigned++;
    }
    for (const vote of votes) {
      ballots.push({ email, ...vote });
      for (const id of vote.ids) {
        const entry = entries.get(id);
        entry.count++;
        entry.points += plan.mode !== 'comparison' ? Number(vote.value)
          : vote.value === 'tie' ? .5 : Number(vote.value === id);
      }
    }
  }
  const ranking = [...entries.entries()].map(([id, row]) => ({
    id, ...row, mean: row.count ? row.points / row.count : null,
  })).sort((a, b) => (b.mean ?? -1) - (a.mean ?? -1) || b.count - a.count || a.title.localeCompare(b.title));
  return { reviewers, ranking, ballots };
}

export function createEvaluations({ store, getOrganizer, getTeam, now = () => new Date() }) {
  async function workspace({ city, pk, user, member, archived, applicationRows }) {
    const permissions = permissionsOf(member);
    if (!allowed(permissions)) return undefined;
    const manage = permissions.includes('speaker');
    const [plans, ballots, settings, team] = await Promise.all([
      store.list(pk, plansKey), store.list(pk, ballotsKey), store.get(pk, 'CFP_SETTINGS'), manage ? getTeam(city) : [],
    ]);
    const rows = applicationRows.filter(eligible);
    const fields = permittedFields(settings);
    const reviewers = reviewerEmails(team);
    const output = [];
    for (const plan of plans) {
      if (!manage && !plan.launched) continue;
      const { id, title, guidance, mode, blind, open, version } = plan;
      const records = ballots.filter(row => row.planId === id);
      const mine = queue(plan, rows, fields, user.email, records.filter(row => row.email === user.email));
      if (!manage && !mine.sessions.length) continue;
      const view = { id, title, guidance, mode, blind, open, version, mine };
      if (manage) {
        const { secret, pk: partition, sk: key, ...config } = plan;
        // Historical votes still belong to their archived edition, even when
        // team membership has changed in a subsequent event year.
        const emails = new Set([...reviewers, ...records.map(r => r.email)]);
        view.config = config;
        view.results = results(plan, rows, fields, emails, records);
      }
      output.push(view);
    }
    const pool = manage ? rows.map(({ id, title, name, track, status }) => ({ id, title, name, track, status })) : undefined;
    return { manage, plans: output.sort((a, b) => a.title.localeCompare(b.title)),
      ...(manage ? { reviewers, pool, fields } : {}) };
  }

  async function update(user, body) {
    const { city, member, guards } = await getOrganizer(citySlug(body.slug), user);
    const permissions = permissionsOf(member);
    must(allowed(permissions), 403, 'Evaluation access is required.');
    checkEdition(city, body);
    must(!body.year, 409, 'Past evaluations are read only.');
    const pk = eventKey(city);
    const { action } = body;
    const ballot = action === 'vote' || action === 'conflict';
    if (!ballot) must(permissions.includes('speaker'), 403, 'Only speaker managers can configure evaluations.');
    const create = action === 'create';
    const copy = action === 'copy';
    const id = create ? randomUUID() : text(body.id, 'plan', 36, true);
    const current = create ? null : must(await store.get(pk, planKey(id)), 404, 'Plan not found.');
    if (current) must(current.version === body.version, 409, 'This plan changed. Refresh before continuing.');
    if (ballot) {
      must(current.open, 409, 'This plan is closed.');
      const [rows, settings] = await Promise.all([store.list(pk, 'APPLICATION#'), store.get(pk, 'CFP_SETTINGS')]);
      const fields = permittedFields(settings);
      const pair = current.mode === 'comparison' && action === 'vote';
      must(Array.isArray(body.ids) && body.ids.length === (pair ? 2 : 1) && new Set(body.ids).size === body.ids.length,
        400, 'Choose an assigned proposal or pair.');
      const ids = [...body.ids].sort();
      const stamps = [];
      const reviewerKey = prefix(id, user.email);
      guards.push(checkVersion(current), { pk, sk: 'CFP_SETTINGS', version: settings?.version ?? null, check: true });
      for (const ref of ids) {
        const row = rows.find(r => eligible(r) && alias(current, r) === ref);
        must(row && assigned(current, row, user.email), 403, 'Choose a proposal assigned to you.');
        const item = proposal(current, row, fields);
        must(body.stamps?.[ref] === item.stamp, 409, 'The proposal changed. Refresh and review it again.');
        stamps.push(item.stamp);
        guards.push(checkVersion(row));
        if (action === 'vote') guards.push({ pk, sk: reviewerKey + 'X#' + ref, version: null, check: true });
      }
      const conflict = action === 'conflict';
      const sk = reviewerKey + (conflict ? 'X#' : 'V#') + ids.join('#');
      const prior = await store.get(pk, sk);
      const write = { pk, sk, version: prior?.version ?? null };
      const record = { conflict, ids, stamps, planId: id, email: user.email, at: now().toISOString(), version: randomUUID() };
      if (conflict) {
        must(typeof body.exclude === 'boolean', 400, 'Choose whether to skip this proposal.');
        if (body.exclude) write.item = record;
      } else {
        const same = prior && prior.stamps.every((stamp, i) => stamp === stamps[i]);
        must((body.voteVersion ?? null) === (same ? prior.version : null), 409, 'Your vote changed. Refresh before continuing.');
        const value = body.value;
        if (current.mode === 'stars') must(Number.isInteger(value) && value >= 1 && value <= 5, 400, 'Choose one to five stars.');
        if (current.mode === 'yesno') must(typeof value === 'boolean', 400, 'Choose yes or no.');
        if (pair) must(value === 'tie' || ids.includes(value), 400, 'Choose a proposal or a tie.');
        write.item = { ...record, value, note: text(body.note, 'feedback', 1500) };
      }
      await store.write(write, ...guards);
      return { id };
    }

    const target = copy ? randomUUID() : id;
    let item;
    if (copy) {
      guards.push(checkVersion(current));
      item = { ...current, title: 'Copy of ' + current.title.slice(0, 102), launched: false, open: false, secret: randomUUID() };
    } else if (action === 'toggle') {
      item = { ...current, open: !current.open, launched: true };
    } else {
      must(create || action === 'edit', 400, 'Choose a valid plan action.');
      const [rows, settings, team] = await Promise.all([store.list(pk, 'APPLICATION#'), store.get(pk, 'CFP_SETTINGS'), getTeam(city)]);
      const config = configuration(body, current, rows.filter(eligible), reviewerEmails(team), permittedFields(settings));
      item = { ...config, secret: current?.secret ?? randomUUID(), launched: current?.launched ?? false, open: current?.open ?? false };
    }
    item.id = target;
    item.version = randomUUID();
    item.pk = pk;
    item.sk = planKey(target);
    await store.write({ pk, sk: item.sk, item, version: create || copy ? null : current.version }, ...guards);
    return { id: target };
  }
  return { workspace, update };
}
