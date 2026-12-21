import { button, checkbox, field, form, node, panel, paragraph, value } from './dom.js'

const modes = { stars: 'One to five stars', yesno: 'Yes or no', comparison: 'Pairwise comparison' }
const buttons = (...kids) => node('div', { className: 'row' }, kids)
const help = text => paragraph(text, 'helper')
const stack = (...kids) => node('div', { className: 'stack compact' }, kids)
const quiet = (label, onclick) => button(label, { className: 'button small quiet', onclick })
const details = (label, ...children) => node('details', { className: 'editor-options' },
  node('summary', {}, label), stack(children))
function check(label, name, id, checked) {
  const element = checkbox(label, name, checked)
  element.querySelector('input').value = id
  return element
}

function planEditor(data, save, config = {}) {
  const editing = !!config.id
  const { reviewers, pool } = data
  const allReviewers = checkbox('All evaluators and speaker managers', 'allReviewers', !config.reviewers)
  const allSessions = checkbox('All eligible proposals, including future submissions', 'allSessions', !config.sessions)
  const team = node('div', { className: 'evaluation-choices' }, reviewers.map(email =>
    check(email, 'reviewers', email, config.reviewers?.includes(email))))
  const proposals = node('div', { className: 'evaluation-choices' }, pool.map(item =>
    check([item.title, item.track, item.status].filter(Boolean).join(' · '), 'sessions', item.id, config.sessions?.includes(item.id))))
  for (const [toggle, list] of [[allReviewers, team], [allSessions, proposals]]) {
    const change = () => { list.hidden = toggle.querySelector('input').checked }
    toggle.addEventListener('change', change)
    change()
  }
  const bySession = new Map()
  const overrides = node('div', { className: 'stack compact' })
  const choose = field('Assign a particular proposal', 'override', { type: 'select',
    items: [['', 'Choose a proposal'], ...pool.map(item => [item.id, item.title + ' · ' + item.name])] })
  function addOverride(id, emails) {
    const proposal = pool.find(item => item.id === id)
    if (!proposal || bySession.has(id)) return
    const entry = node('fieldset', { className: 'stack compact' },
      node('legend', {}, proposal.title),
      reviewers.map(email => check(email, 'reviewer.' + id, email, emails.includes(email))),
      buttons(quiet('Use plan reviewers', () => { bySession.delete(id); entry.remove() })))
    overrides.append(entry)
    bySession.set(id, entry)
  }
  for (const [id, emails] of Object.entries(config.bySession || {})) addOverride(id, emails)
  choose.addEventListener('change', event => { addOverride(event.target.value, []); event.target.value = '' })

  return form(values => {
    const sessions = values.has('allSessions') ? null : values.getAll('sessions')
    const byProposal = {}
    for (const id of bySession.keys()) {
      if (!sessions || sessions.includes(id)) byProposal[id] = values.getAll('reviewer.' + id)
    }
    return save({
      action: editing ? 'edit' : 'create', id: config.id, version: config.version,
      title: value(values, 'title'), guidance: value(values, 'guidance'),
      mode: config.launched ? config.mode : value(values, 'mode'),
      blind: config.launched ? config.blind : values.has('blind'), abstract: values.has('abstract'), track: values.has('track'),
      questions: values.getAll('questions'), sessions,
      reviewers: values.has('allReviewers') ? null : values.getAll('reviewers'), bySession: byProposal,
    }, editing ? 'Plan updated.' : 'Draft saved. Open this plan when reviewers can start voting.')
  },
  field('Plan name', 'title', { required: true, maxLength: 110, value: config.title, placeholder: 'First round' }),
  field('Instructions for evaluators', 'guidance', { type: 'textarea', maxLength: 2000, value: config.guidance }),
  config.launched ? help('Copy this plan to change the scoring method or anonymity after opening.') : [
    field('Scoring method', 'mode', { type: 'select', items: Object.entries(modes), value: config.mode || 'stars' }),
    checkbox('Hide author names', 'blind', config.blind !== false),
  ],
  node('fieldset', { className: 'stack compact' },
    node('legend', {}, 'Fields shown with each title'),
    checkbox('Abstract', 'abstract', config.abstract !== false), checkbox('Track', 'track', config.track !== false),
    data.fields.map(q => check(q.label, 'questions', q.id, config.questions?.includes(q.id))),
    help('Applicants can identify themselves in their answers. Give independent reviewers only the Evaluator responsibility. Speaker managers can access the original proposals.')),
  node('fieldset', { className: 'stack compact' }, node('legend', {}, 'Proposals and reviewers'),
    allSessions, proposals, allReviewers, team,
    help('Authors, co-speakers and agents cannot review their own submissions. A comparison needs at least two assigned proposals.'),
    pool.length ? details('Individual assignments', help('Choose reviewers here to override the plan for a selected proposal.'), choose, overrides) : null),
  buttons(button(editing ? 'Save changes' : 'Create plan', { type: 'submit' })))
}

const keyFor = ids => [...ids].sort().join('#')

// Generate one pair at a time, cycling through different neighbours first.
// No quadratic list of pairs is sent to the browser or kept in the DOM.
export function* reviewItems(sessions, mode) {
  if (mode !== 'comparison') {
    for (const item of sessions) yield [item]
    return
  }
  const size = sessions.length
  for (let gap = 1; gap <= size / 2; gap++) {
    for (let index = 0; index < (gap * 2 === size ? size / 2 : size); index++) {
      yield [sessions[index], sessions[(index + gap) % size]]
    }
  }
}

function choiceText(mode, choice, names) {
  if (mode === 'comparison') return choice === 'tie' ? 'Tie' : names.get(choice)
  if (mode === 'yesno') return choice ? 'Yes' : 'No'
  return String(choice)
}

function sessionCard(item, label, exclude) {
  return node('section', { className: 'record stack compact' },
    label ? paragraph(label, 'eyebrow') : null, node('h3', {}, item.title),
    item.author ? paragraph(item.author) : null,
    item.track ? paragraph(item.track, 'subtle') : null,
    item.details ? paragraph(item.details, 'multiline') : null,
    item.answers.map(({ label, answer }) => stack(node('strong', {}, label), paragraph(answer, 'multiline'))),
    exclude ? buttons(quiet('Declare a conflict', () => {
      if (window.confirm('Exclude this proposal and your related votes from the plan? You can restore it later.')) exclude(item, true)
    })) : null)
}

function guidedReview(plan, save, archived) {
  const { mode, mine, open } = plan
  const { votes, conflicts, sessions, total } = mine
  const active = sessions.filter(item => !conflicts.includes(item.id))
  const byId = new Map(sessions.map(s => [s.id, s]))
  const names = new Map(sessions.map(s => [s.id, s.title]))
  const recorded = new Set(votes.map(v => keyFor(v.ids)))
  const canVote = open && !archived
  const current = node('div', { className: 'stack compact', tabIndex: -1 })
  const stamps = items => Object.fromEntries(items.map(item => [item.id, item.stamp]))
  const exclude = (item, exclude) => save({ action: 'conflict', ids: [item.id], stamps: stamps([item]), exclude },
    exclude ? 'Proposal excluded.' : 'Proposal restored.')

  function display(items, vote) {
    const pair = mode === 'comparison'
    const ids = items.map(item => item.id)
    const options = mode === 'stars' ? [1, 2, 3, 4, 5].map(n => [n, n + ' ★']) : mode === 'yesno'
      ? [[true, 'Yes'], [false, 'No']] : [[ids[0], 'Proposal A'], ['tie', 'Tie'], [ids[1], 'Proposal B']]
    const controls = options.map(([option, label], i) => node('label', {},
      node('input', { type: 'radio', required: true, name: 'score', value: String(i), checked: vote?.value === option }),
      node('span', {}, label)))
    current.replaceChildren(
      node('div', { className: pair ? 'evaluation-pair' : 'stack' },
        items.map((item, i) => sessionCard(item, pair ? 'Proposal ' + (i ? 'B' : 'A') : '', exclude))),
      form(data => save({ action: 'vote', ids, stamps: stamps(items), voteVersion: vote?.version,
        value: options[Number(data.get('score'))][0], note: value(data, 'note') }, 'Vote saved.'),
      node('fieldset', { className: 'evaluation-vote' },
        node('legend', {}, pair ? 'Which proposal do you prefer?' : mode === 'stars' ? 'Your rating' : 'Recommend this proposal?'), controls),
      field('Notes for speaker managers', 'note', { type: 'textarea', value: vote?.note, maxLength: 1500 }),
      buttons(button(vote ? 'Update vote' : 'Save and continue', { type: 'submit' }),
        vote ? quiet('Back to queue', next) : total - votes.length > 1 ? quiet('Skip for now', next) : null)))
  }
  const pending = function* () {
    for (const items of reviewItems(active, mode)) {
      if (!recorded.has(keyFor(items.map(s => s.id)))) yield items
    }
  }
  let queue = pending()
  function next() {
    if (!canVote) return
    if (!total || votes.length === total) {
      current.replaceChildren(paragraph(!total ? 'No eligible reviews are available.' : 'All assigned reviews are complete.', 'subtle'))
      return
    }
    const items = queue.next().value || (queue = pending()).next().value
    if (items) display(items)
  }
  next()
  return stack(
    node('div', { className: 'row spread' }, node('strong', {}, 'Your reviews'), node('span', {}, votes.length + ' of ' + total)),
    node('progress', { value: votes.length, max: Math.max(1, total), 'aria-label': 'Your review progress' }),
    current,
    conflicts.length ? details('Conflicts · ' + conflicts.length, conflicts.map(id => buttons(
      node('span', {}, names.get(id)), canVote ? quiet('Restore', () => exclude(byId.get(id), false)) : null))) : null,
    votes.length ? details('Previous votes · ' + votes.length, votes.map(vote =>
      node('div', { className: 'line stack compact' },
        node('strong', {}, vote.ids.map(id => names.get(id)).join(' / ')),
        paragraph(choiceText(mode, vote.value, names) + (vote.note ? ' · ' + vote.note : ''), 'multiline'),
        canVote ? buttons(quiet('Edit vote', () => { display(vote.ids.map(id => byId.get(id)), vote); current.focus() })) : null))) : null)
}

function scoreLabel(mode, mean) {
  if (mean == null) return '—'
  return mode === 'stars' ? mean.toFixed(2) + ' / 5' : (mean * 100).toFixed(1) + '%'
}

function csvCell(value) {
  const raw = String(value ?? '').replace(/[\t\r\n]/g, ' ')
  return '"' + (/^\s*[=+@\-＝＋＠－]/u.test(raw) ? "'" : '') + raw.replaceAll('"', '""') + '"'
}

export function evaluationCsv(plan, detailed) {
  const { ranking, ballots } = plan.results
  const names = new Map(ranking.map(r => [r.id, r.title]))
  const rows = detailed ? [
    ['Evaluator', 'Proposal', 'Compared with', 'Vote', 'Notes', 'Time (UTC)'],
    ...ballots.map(v => [v.email, names.get(v.ids[0]), names.get(v.ids[1]), choiceText(plan.mode, v.value, names), v.note, v.at]),
  ] : [
    ['Proposal', 'Speaker', 'Reviewers assigned', 'Votes', 'Points', 'Result'],
    ...ranking.map(r => [r.title, r.speaker, r.assigned, r.count, r.points, scoreLabel(plan.mode, r.mean)]),
  ]
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n')
}

function download(plan, detailed) {
  const blob = new Blob(['\ufeff', evaluationCsv(plan, detailed)], { type: 'text/csv;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  node('a', { href, download: 'evaluation-' + (detailed ? 'votes' : 'ranking') + '.csv' }).click()
  setTimeout(() => URL.revokeObjectURL(href), 2000)
}

function table(headings, rows) {
  return node('div', { className: 'evaluation-scroll' }, node('table', {},
    node('thead', {}, node('tr', {}, headings.map(label => node('th', { scope: 'col' }, label)))),
    node('tbody', {}, rows.map(row => node('tr', {}, row.map(value => node('td', {}, String(value))))))))
}

function statistics(plan) {
  const { reviewers, ranking, ballots } = plan.results
  const metric = plan.mode === 'comparison' ? 'Win rate' : plan.mode === 'stars' ? 'Mean' : 'Yes'
  return details('Results and exports · ' + ballots.length + ' votes',
    buttons(quiet('Download rankings CSV', () => download(plan, false)), quiet('Download votes CSV', () => download(plan, true))),
    help('Only current reviews count. Changing visible proposal content prompts a new review. Conflicts and withdrawn sessions are excluded.' +
      (plan.mode === 'comparison' ? ' Ties count as half a win.' : '')),
    node('h3', {}, 'Proposal rankings'),
    table(['Proposal', 'Assigned', 'Votes', metric], ranking.map(r => [r.title, r.assigned, r.count, scoreLabel(plan.mode, r.mean)])),
    node('h3', {}, 'Reviewer progress'),
    table(['Evaluator', 'Completed', 'Assigned', 'Conflicts'],
      reviewers.map(r => [r.email, r.completed, r.total, r.conflicts])))
}

let selectedId
export function evaluationPanel({ workspace, api, action, refresh, notify }) {
  const { evaluations: data, archived, edition, city } = workspace
  const { manage, plans } = data
  const page = node('div', { className: 'evaluation stack' })
  const main = node('div', { className: 'stack' })
  function save(payload, message) {
    return action(() => api('evaluations', { ...payload, slug: city.slug, edition }), async response => {
      selectedId = response.id
      await refresh()
      notify(message)
    })
  }
  if (manage && !archived) {
    page.append(details('New evaluation plan', planEditor(data, save)))
  }
  if (!plans.length) return panel('Evaluations', page, paragraph(manage
    ? 'Create a plan to group proposals, choose a scoring method and assign reviewers.'
    : 'No proposals are assigned to you yet.', 'subtle'))

  function select(plan) {
    selectedId = plan.id
    const change = (payload, message) => save({ id: plan.id, version: plan.version, ...payload }, message)
    const toggle = plan.open ? 'Close voting' : 'Open voting'
    main.replaceChildren(
      node('div', { className: 'row spread' },
        node('h3', {}, plan.title),
        node('span', { className: 'badge ' + (plan.open && !archived ? 'approved' : 'pending') },
          archived ? 'Archived' : plan.open ? 'Voting open' : plan.config?.launched === false ? 'Draft' : 'Voting closed')),
      help(modes[plan.mode] + ' · ' + (plan.blind ? 'Author names hidden. Authors may identify themselves in their text.' : 'Author names visible.')),
      ...(plan.guidance ? [paragraph(plan.guidance, 'multiline')] : []),
      ...(manage && !archived ? [
        buttons(button(toggle, { className: 'button secondary', onclick: () => change({ action: 'toggle' }, plan.open ? 'Voting closed.' : 'Voting open.') }),
          quiet('Copy plan', () => change({ action: 'copy' }, 'Plan copied as a draft without votes.'))),
        details('Edit plan and assignments', planEditor(data, save, plan.config)),
      ] : []),
      ...(manage ? [statistics(plan)] : []),
      ...(plan.mine.sessions.length && (plan.open || plan.mine.votes.length || plan.mine.conflicts.length)
        ? [guidedReview(plan, change, archived)] : []))
  }
  const current = plans.find(p => p.id === selectedId) || plans.find(p => p.open) || plans[0]
  const picker = field('Evaluation plan', 'evaluationPlan', { type: 'select', items: plans.map(p => [p.id, p.title]), value: current.id })
  picker.addEventListener('change', e => select(plans.find(p => p.id === e.target.value)))
  page.append(picker, main)
  select(current)
  return panel('Evaluations', page)
}
