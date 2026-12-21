import { button, checkbox, externalUrl, field, form, link, node, panel, paragraph, value } from './dom.js'

const groups = {
  task: { title: 'Tasks', item: 'task', lead: 'Assigned to', statuses: ['open', 'active', 'blocked', 'done'] },
  meeting: { title: 'Meetings', item: 'meeting', lead: 'Facilitator', statuses: ['scheduled', 'done', 'cancelled'] },
  run: { title: 'Run of show', item: 'event duty', lead: 'Committee lead', statuses: ['scheduled', 'active', 'done', 'cancelled'] },
}
const statusNames = {
  open: 'To do', active: 'In progress', blocked: 'Blocked', done: 'Done', scheduled: 'Scheduled', cancelled: 'Cancelled',
}

function statusField(kind, current) {
  const items = groups[kind].statuses.map(key => [key, statusNames[key]])
  return field('Status', 'status', { type: 'select', items, value: current || items[0][0] })
}

function editor(context, kind, record = {}) {
  const details = node('details', { className: 'editor-options' },
    node('summary', {}, (record.id ? 'Edit ' : 'Add ') + groups[kind].item))
  // A long run of show can have hundreds of entries. Only build forms and
  // populate committee lists for the items a manager opens.
  details.addEventListener('toggle', () => {
    if (details.open && !details.querySelector('form')) details.append(editorForm(context, kind, record))
  })
  return details
}

function editorForm({ workspace, save }, kind, record) {
  const spec = groups[kind]
  const task = kind === 'task'
  const meeting = kind === 'meeting'
  const currentZone = workspace.event?.timezone
  const timezone = record.timezone || currentZone
  const items = [['', 'Select a committee member'], ...workspace.team.map(member => [member.email, member.email])]
  const dateField = (label, name) => field(label, name, {
    type: 'datetime-local', required: !task, value: record[name], disabled: !timezone,
  })
  return form(data => {
    const payload = Object.fromEntries(data)
    if (record.id) Object.assign(payload, { id: record.id, version: record.version })
    payload.kind = kind
    payload.action = record.id ? 'update' : 'create'
    payload.timezone ??= timezone
    return save(payload, record.id ? 'Changes saved.' : 'Added to ' + spec.title + '.')
  },
  currentZone && currentZone !== timezone
    ? field('Time zone', 'timezone', {
      type: 'select', value: timezone, items: [[timezone, timezone], [currentZone, currentZone]],
      help: 'The event now uses ' + currentZone + '. Changing this item’s time zone keeps the clock times entered below.',
    })
    : paragraph(timezone ? 'Enter times in ' + timezone + '.' : 'Set an event time zone to add a deadline.', 'helper'),
  node('div', { className: 'fields two' },
    field('Title', 'title', { required: true, full: true, maxLength: 160, value: record.title }),
    field(spec.lead, 'assignee', { type: 'select', items, value: record.assignee, required: true }),
    statusField(kind, record.status),
    task ? dateField('Due by (optional)', 'due') : [dateField('Starts', 'start'), dateField('Ends', 'end')],
    task ? null : field('Location', 'location', { value: record.location, maxLength: 200, full: !meeting }),
    meeting ? [
      field('Meeting link', 'link', { type: 'url', placeholder: 'https://', maxLength: 700, value: record.link }),
      field('Agenda', 'agenda', { type: 'textarea', value: record.agenda, maxLength: 1600, full: true }),
    ] : null,
    field(meeting ? 'Meeting notes and decisions' : 'Notes', 'notes', {
      type: 'textarea', full: true, maxLength: 3000, value: record.notes,
    })),
  node('div', { className: 'row' },
    button('Save ' + spec.item, { type: 'submit' }),
    record.id ? button('Delete ' + spec.item, {
      className: 'button danger small',
      onclick: async event => {
        if (!window.confirm('Delete “' + record.title + '” from the committee plan?')) return
        const control = event.currentTarget
        control.disabled = true
        try {
          await save({ action: 'delete', id: record.id, version: record.version }, 'Removed from the committee plan.')
        } finally {
          control.disabled = false
        }
      },
    }) : null))
}

// Calendar downloads contain only scheduled meeting details. Keep minutes,
// attendee addresses and internal record history in the committee portal.
function exportMeeting(meeting) {
  const utc = instant => instant.slice(0, 19).replaceAll(/[:-]/g, '') + 'Z'
  const escape = raw => raw.replaceAll(/([\\,;])/g, '\\$1').replaceAll(/\r\n?|\n/g, '\\n')
  const encoder = new TextEncoder()
  function fold(line) {
    let bytes = 0
    let output = ''
    for (const character of line) {
      const size = encoder.encode(character).length
      if (size + bytes > 75) {
        output += '\r\n '
        bytes = 1
      }
      bytes += size
      output += character
    }
    return output
  }
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AWS Day//Committee//EN', 'BEGIN:VEVENT',
    'UID:' + meeting.id + '@awsday.org', 'DTSTAMP:' + utc(meeting.updatedAt),
    'DTSTART:' + utc(meeting.startAt), 'DTEND:' + utc(meeting.endAt),
    'SUMMARY:' + escape(meeting.title), 'CLASS:PRIVATE',
    'LOCATION:' + escape(meeting.location),
    'DESCRIPTION:' + escape([meeting.agenda, meeting.link].filter(Boolean).join('\n\n')),
    'END:VEVENT', 'END:VCALENDAR', '',
  ]
  const file = new Blob([lines.map(fold).join('\r\n')], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(file)
  const download = node('a', { href: url, download: 'awsday-' + meeting.start.slice(0, 10) + '.ics' })
  download.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function timeRange(item) {
  const start = item.due || item.start
  if (!start) return null
  const end = item.end?.slice(0, 10) === start.slice(0, 10) ? item.end.slice(11) : item.end?.replace('T', ' ')
  return node('time', { dateTime: item.dueAt || item.startAt || start }, item.due ? 'Due ' : '',
    start.replace('T', ' '), end ? ' – ' + end : '', ' · ', item.timezone)
}

function overdue(item) {
  return item.status !== 'done' && Date.parse(item.dueAt) < Date.now()
}

function recordCard(context, record) {
  const { workspace, save, email, manage } = context
  const { kind, assignee, id, version, status, title, location, agenda, notes } = record
  const assigned = assignee === email
  const former = !workspace.archived && !workspace.team.some(person => person.email === assignee)
  const mayUpdate = !workspace.archived && (manage || (kind === 'task' && assigned))
  const meetingUrl = externalUrl(record.link)
  const warning = status === 'blocked' || status === 'cancelled'
  const label = record.shift ? 'Volunteer shift' : statusNames[status]
  return node('article', { className: 'record stack compact ops-item' },
    node('div', { className: 'row spread' },
      timeRange(record),
      node('div', { className: 'row' },
        !workspace.archived && overdue(record) ? node('span', { className: 'badge declined' }, 'Overdue') : null,
        node('span', { className: 'badge' + (warning ? ' declined' : status === 'open' ? ' pending' : '') }, label))),
    node('h3', {}, title),
    paragraph([location, groups[kind].lead + ' · ' + assignee + (assigned ? ' (you)' : '')].filter(Boolean).join(' · '), 'subtle'),
    former ? paragraph('This committee member has left the team. Choose a new lead.', 'ops-warning') : null,
    agenda ? node('div', {}, node('strong', {}, 'Agenda'), paragraph(agenda, 'multiline')) : null,
    notes ? node('div', {}, kind === 'meeting' ? node('strong', {}, 'Notes and decisions') : null, paragraph(notes, 'multiline')) : null,
    kind === 'meeting' && status === 'scheduled' && !workspace.archived ? node('div', { className: 'row' },
      meetingUrl ? link('Join meeting', meetingUrl, 'button secondary small') : null,
      button('Download calendar invite', { className: 'button quiet small', onclick: () => exportMeeting(record) })) : null,
    record.shift ? paragraph('Manage this shift under Volunteers.', 'helper') : [
      paragraph('Updated by ' + record.updatedBy, 'helper'),
      mayUpdate ? form(data => save({ action: 'status', id, version, status: value(data, 'status') }, 'Status updated.'),
        node('div', { className: 'row ops-progress' },
          statusField(kind, status), button('Update status', { type: 'submit', className: 'button small secondary' }))) : null,
      manage ? editor(context, kind, record) : null,
    ])
}

function volunteerShifts(workspace) {
  if (!workspace.permissions?.includes('volunteer')) return []
  return (workspace.applications || [])
    .filter(record => record.role === 'volunteer' && record.status === 'approved' && record.assignment)
    .map(({ name, assignment }) => ({
      kind: 'run', shift: true, title: name + ' · ' + assignment.duty, assignee: assignment.lead,
      start: assignment.start, end: assignment.end, location: assignment.location,
      startAt: assignment.startAt, timezone: assignment.timezone,
    }))
}

function byTime(a, b) {
  if (a.kind === 'task') {
    const done = Number(a.status === 'done') - Number(b.status === 'done')
    if (done) return done
    return (a.dueAt || 'z').localeCompare(b.dueAt || 'z') || a.title.localeCompare(b.title)
  }
  return (a.startAt && b.startAt ? a.startAt.localeCompare(b.startAt) : a.start.localeCompare(b.start))
}

function committeeList(context, kind) {
  const { workspace, email, manage } = context
  const spec = groups[kind]
  const rows = (workspace.operations || []).filter(item => item.kind === kind)
  if (kind === 'run') rows.push(...volunteerShifts(workspace))
  rows.sort(byTime)
  const list = node('div', { className: 'record-list' })
  const mine = checkbox('Assigned to me', 'mine')
  const count = paragraph('', 'subtle')
  count.setAttribute('role', 'status')
  function render() {
    const personal = mine.querySelector('input').checked
    const visible = personal ? rows.filter(record => record.assignee === email) : rows
    const completed = visible.filter(record => record.status === 'done').length
    count.textContent = visible.length + ' total' + (kind === 'task' ? ' · ' + completed + ' done' : '')
    const empty = personal ? 'Nothing assigned to you here.' : 'No items yet.'
    list.replaceChildren(...(visible.length ? visible.map(row => recordCard(context, row)) : [paragraph(empty, 'empty')]))
  }
  mine.addEventListener('change', render)
  render()
  return node('div', { className: 'stack' },
    node('div', { className: 'row spread' }, count, workspace.archived || !rows.length ? null : mine),
    kind === 'run' && workspace.permissions?.includes('volunteer')
      ? paragraph('Assigned shifts for approved volunteers appear alongside committee duties. Only volunteer managers see these shifts.', 'helper')
      : null,
    manage && (kind === 'task' || workspace.event?.timezone) ? editor(context, kind) : null,
    list)
}

// Keep the selected section through the workspace refresh after a save.
let selected = 'task'

export function operationsPanel({ workspace, save, email }) {
  const manage = !workspace.archived && workspace.permissions?.includes('operations')
  const context = { workspace, save, email, manage }
  const content = node('div')
  const controls = node('div', { role: 'group', 'aria-label': 'Committee views', className: 'row ops-views' })
  function switchTo(kind) {
    selected = kind
    for (const control of controls.children) control.setAttribute('aria-pressed', String(control.value === kind))
    content.replaceChildren(committeeList(context, kind))
  }
  for (const [key, group] of Object.entries(groups)) {
    controls.append(button(group.title, {
      className: 'button small quiet', value: key, onclick: () => { if (selected !== key) switchTo(key) },
    }))
  }
  switchTo(selected)
  return panel('Committee',
    paragraph(workspace.archived ? 'Read-only committee plan for ' + workspace.year + '.'
      : manage ? 'Assign tasks, record meeting decisions and plan the event day. Only your committee can see this plan.'
        : 'Review the team plan and update the status of tasks assigned to you.', 'subtle'),
    !workspace.archived && !workspace.event?.timezone
      ? paragraph('A website editor must save the event time zone before the committee can schedule deadlines, meetings and event duties.', 'ops-warning') : null,
    controls, content)
}
