import { button, checkbox, field, form, link, node, panel, paragraph, value, viewCityUrl } from './dom.js'
import { csv, download } from './downloads.js'
import { mediaPanel } from './media.js'
import { exportsPanel } from './exports.js'

const group = (...items) => node('div', { className: 'stack compact' }, items)
const fold = (title, ...items) => node('details', { className: 'editor-options' }, node('summary', {}, title), group(items))
const row = (...items) => node('div', { className: 'row' }, items)
const help = message => paragraph(message, 'helper')
const submit = label => row(button(label, { type: 'submit', className: 'button secondary' }))
const statuses = [['shortlisted','Shortlist'],['approved','Approve'],['waitlisted','Waitlist'],['declined','Decline'],['submitted','Return to review']]
const date = iso => new Date(iso).toLocaleString()
const context = w => ({ slug: w.city.slug, edition: w.edition, ...(w.archived ? { year: w.year } : {}) })

export function speakerAlert(workspace) {
  return group(row(link('My talks and profile', '/organize/?library=1')),
    workspace.cfp.alert ? node('section', { className: 'speaker-alert', role: 'status' },
      node('strong', {}, 'Organizer alert'), paragraph(workspace.cfp.alert, 'multiline')) : null)
}

export function bulkControl({ workspace, records, api, action, refresh, notify }) {
  const all = () => records.filter(record => document.getElementsByName('select-' + record.id)[0])
  const control = record => document.getElementsByName('select-' + record.id)[0]
  const count = node('strong', { 'aria-live': 'polite' })
  const errors = node('div', { role: 'alert' })
  const adjust = flag => {
    for (const record of all()) if (!flag || !control(record).closest('article').hidden) control(record).checked = flag
    count.textContent = all().filter(r => control(r).checked).length + ' selected'
  }
  return fold('Bulk decisions',
    help('Select proposals in the list below. Filter the list to choose a group, then select visible proposals.'),
    row(button('Select visible', { className: 'button small quiet', onclick: () => adjust(true) }),
      button('Clear selection', { className: 'button small quiet', onclick: () => adjust(false) }), count),
    form(data => action(async () => {
      const chosen = all().filter(record => control(record).checked)
      if (!chosen.length) throw new Error('Select at least one proposal.')
      const status = value(data, 'decision')
      const send = data.has('mail')
      if (!confirm('Set ' + chosen.length + ' proposals to ' + status + (send ? ' and email speakers with changed decisions?' : '?'))) return
      const failed = []
      let success = 0
      for (let i = 0; i < chosen.length; i += 5) {
        count.textContent = 'Saving ' + (i + 1) + ' of ' + chosen.length
        const items = chosen.slice(i, i + 5).map(({ id, version }) => ({ id, version }))
        const results = await api('desk', { ...context(workspace), action: 'bulk', items, status,
          email: send, feedback: value(data, 'bulkFeedback') })
        for (const result of results) {
          if (!result.error) success++
          if (result.error || result.emailed === false) failed.push(chosen.find(item => item.id === result.id).title + ' — ' + (result.error || 'Email failed'))
        }
      }
      await refresh()
      notify(success + ' decisions saved.' + (failed.length ? ' Check these proposals. ' + failed.join(' · ') : ''), !!failed.length)
    }), field('Bulk decision', 'decision', { type: 'select', items: statuses, value: 'shortlisted' }),
    field('Feedback for the selected speakers', 'bulkFeedback', { maxLength: 2500, type: 'textarea' }),
    checkbox('Send full decision emails now', 'mail'), submit('Apply decisions'), errors))
}

export function editProposal({ workspace, record, api, action, refresh, notify }) {
  const summary = node('div', { className: 'stack compact' })
  const base = { ...context(workspace), id: record.id, version: record.version }
  const save = (changes, message) => action(() => api('desk', { ...base, ...changes }), async result => {
    await refresh()
    if (result.emailSent === false) notify('The email could not be sent.', true)
    else notify(message)
  })
  const history = button('View change history', { className: 'button quiet small', onclick: () => action(
    () => api('desk', { ...base, action: 'history' }), logs => {
      summary.replaceChildren(help(logs.length + ' changes · ' + [...new Set(logs.flatMap(log => Object.keys(log.changes)))].join(', ')),
        ...logs.map(log => group(node('strong', {}, log.by + ' · ' + date(log.at)),
          ...Object.entries(log.changes).map(([key, label]) => paragraph(key + ' · ' + label, 'multiline')))))
    }) })
  const profile = record.profile
  return group(
    record.spam ? paragraph('Possible spam. Review this entry before releasing it.', 'error') : null,
    record.flag || record.tags?.length ? help([record.flag, ...(record.tags || [])].filter(Boolean).join(' · ')) : null,
    fold('Committee notes, flags and history',
      (record.comments || []).map(item => group(node('strong', {}, item.by + ' · ' + date(item.at)), paragraph(item.comment, 'multiline'))),
      workspace.archived ? null : form(data => save({ action: 'classify', tags: value(data,'tags'), flag: value(data,'flag'),
        spam: data.has('spam'), comment: value(data,'comment') }, 'Committee details updated.'),
        field('Tags separated by commas', 'tags', { value: record.tags?.join(', '), maxLength: 500 }),
        field('Private speaker flag', 'flag', { type: 'select', value: record.flag || '',
          items: [['', 'None'], ...['No-show','Late cancellation','Conduct concern'].map(x => [x,x])] }),
        field('Add a committee comment', 'comment', { type: 'textarea', maxLength: 1200 }),
        checkbox('Mark as spam and exclude from review', 'spam', !!record.spam), submit('Save committee details')),
      row(history), summary),
    workspace.archived || record.spam ? null : fold('Edit session and speaker',
      profile ? help('Edits to a confirmed public profile and scheduled title take effect immediately.') : null,
      form(data => save({ action: 'content', ...Object.fromEntries(data) }, 'Session details saved.'),
        field('Session title','title',{ required:true, maxLength:180, value:record.title }),
        field('Track','track',{ maxLength:80, value:record.track }),
        field('Abstract','details',{ required:true, type:'textarea', maxLength:3500, value:record.details }),
        profile ? [field('Display name','name',{ required:true, value:profile.name, maxLength:160 }),
          field('Tagline','tagline',{ value:profile.title, maxLength:180 }),
          field('Biography','bio',{ type:'textarea', required:true, maxLength:1000, value:profile.bio })] : null,
        submit('Save session details'))),
    !workspace.archived && record.status !== 'submitted' && !record.spam ? row(button('Resend decision', {
      className: 'button quiet small', onclick: () => {
        if (confirm('Resend the current decision to ' + record.email + '?')) save({ action:'resend' }, 'Decision email sent.')
      },
    })) : null)
}

export function deskPanel(options) {
  const { workspace, api, action, notify, refresh } = options
  const prefs = workspace.desk
  const base = context(workspace)
  const records = workspace.applications.filter(item => item.role === 'speaker')
  const log = node('div', { className: 'stack' })
  const load = () => action(() => api('desk', { ...base, action: 'mailLog' }), entries => {
    log.replaceChildren(entries.length ? row(button('Download email log', { className:'button small secondary', onclick: () =>
      download(base.slug + '-email.csv', csv([['Time','To','Kind','Subject','Delivery'], ...entries.map(e => [e.at,e.to,e.kind,e.subject,e.status])]), 'text/csv') })) : help('No messages recorded.'),
      ...entries.map(e => group(node('strong', {}, e.status + ' · ' + e.subject), help(date(e.at) + ' · ' + e.to))))
  })
  const tasks = [
    [workspace.event?.timezone && workspace.event?.startDate, 'Set the date and time zone'],
    [workspace.cfp.open || records.length, 'Open the call for speakers'],
    [records.length && records.every(r => r.spam || !['submitted','shortlisted'].includes(r.status)), 'Decide outstanding proposals'],
    [records.some(r=>r.status==='approved') && records.every(r=>r.status!=='approved' || r.withdrawnAt || r.confirmedAt), 'Collect speaker confirmations'],
    [records.some(r=>r.slot) && records.every(r=>r.status!=='approved' || r.withdrawnAt || r.slot), 'Assign rooms and times'],
  ]
  const fields = Object.keys(prefs.templates)
  return panel('Speaker tools',
    !workspace.archived ? group(node('h3', {}, 'Program checklist'),
      node('ul', { className:'desk-list' }, tasks.map(([done, label]) => node('li', {}, done ? '✓ ' : '○ ', label)))) : null,
    !workspace.archived ? fold('Decision templates and speaker alert', form(data => action(() => api('desk', {
      ...base, action:'preferences', version:prefs.version, alert:value(data,'alert'), calendar:data.has('calendar'),
      templates:Object.fromEntries(fields.map(id=>[id,value(data,id)])),
    }), async () => { await refresh(); notify('Speaker communication settings saved.') }),
    field('Alert for all speakers who have submitted', 'alert', { value:prefs.alert, type:'textarea', maxLength:1000 }),
    checkbox('Include new or changed time slots from the last seven days in the next chat summary as a calendar file', 'calendar', prefs.calendar),
    help('Use {name}, {title} and {event} in the messages below. Feedback and a portal link are appended when you choose to email a decision.'),
    fields.map(key=>field(key[0].toUpperCase()+key.slice(1)+' message',key,{ type:'textarea', value:prefs.templates[key], maxLength:3000 })),
    submit('Save communication settings'))) : null,
    fold('Speaker email log', row(button('Load email log', { onclick:load })), log),
    exportsPanel(options), mediaPanel({ ...options, records }))
}

export function publishingPanel({ workspace }) {
  const base = viewCityUrl(workspace.city.slug) + 'attend/'
  const embed = new URL(base + 'embed', location.href).href
  return panel('Feeds and embeds',
    help('The feeds show the current edition and follow the public visibility settings. Open the agenda after publishing a schedule.'),
    row(link('View attendee app', base), link('Open embedded agenda', embed)),
    field('Embed code', 'embed', { readOnly:true, type:'textarea', value:'<iframe src="' + embed + '" title="Event schedule" width="100%" height="900" loading="lazy"></iframe>' }),
    node('h3', {}, 'Read-only schedule feeds'),
    ['json','xml','ics','txt'].map(extension=>group(node('strong', {}, extension.toUpperCase()), link(new URL(base+'agenda.'+extension, location.href).href, base+'agenda.'+extension))),
    link('Public event and speakers · JSON','/api/city?slug=' + encodeURIComponent(workspace.city.slug)))
}
