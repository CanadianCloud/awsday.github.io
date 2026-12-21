import { button, checkbox, externalUrl, field, form, link, node, panel, paragraph, value } from './dom.js'
import { answerFields, answerSummary, attachmentBundle, formBuilder, help, more, pair, row, scopeOf, stack, submit, token } from './cfp-fields.js'
import { download } from './downloads.js'

function send(options, payload, message) {
  const { api, action, workspace, notify, refresh } = options
  return action(() => api('cfp', { ...scopeOf(workspace), formVersion: workspace.cfp.version, ...payload }), async result => {
    await refresh()
    notify(message + (result.emailSent === false ? ' The email could not be delivered.' : ''), result.emailSent === false)
  })
}

function lateLinks(options) {
  const { workspace, action, api } = options
  let version = workspace.cfp.version
  const output = stack()
  const open = button('Create private link', { className: 'button secondary small', onclick: () => change(true) })
  const disable = button('Disable link', { className: 'button quiet small', onclick: () => change(false) })
  const label = node('p', { className: 'helper', role: 'status' })
  const active = enabled => {
    open.textContent = enabled ? 'Replace private link' : 'Create private link'
    disable.hidden = !enabled
    label.textContent = enabled ? 'One link is active. Replacing it invalidates the previous link.' : 'No private link is active.'
  }
  active(workspace.cfp.hasLateLink)
  async function change(enable) {
    if (!disable.hidden && !confirm('Invalidate the active private submission link?')) return
    open.disabled = disable.disabled = true
    try {
      await action(() => api('cfp', {
        ...scopeOf(workspace), version, action: enable ? 'issueLateLink' : 'disableLateLink',
      }), result => {
        workspace.cfp.version = version = result.version
        workspace.cfp.hasLateLink = enable
        active(enable)
        output.replaceChildren()
        if (enable) {
          const url = field('Copy this private link now', 'lateLink', {
            type: 'url', readOnly: true, value: result.link,
            help: 'This is the only time you will see the full link. Share it with invited speakers only.',
          })
          output.append(url)
          url.querySelector('input').select()
        }
      })
    } finally {
      open.disabled = disable.disabled = false
    }
  }
  return more('Private submissions after the deadline',
    help('Anyone with this link can sign in and submit to the published event even when the public call is closed. The submission limit still applies.'),
    label, row(open, disable), output)
}

export function cfpSettings(options) {
  const { workspace } = options
  const settings = workspace.cfp
  if (!settings) return null
  const files = attachmentBundle(options)
  if (workspace.archived) return files
  const builder = formBuilder(settings.fields)
  return stack(more('Submission form and invitations',
    form(data => send(options, { action: 'settings', version: settings.version, settings: {
      instructions: value(data, 'instructions'), color: value(data, 'color'), edits: value(data, 'edits'),
      maxSubmissions: Number(data.get('maxSubmissions')), maxCoSpeakers: Number(data.get('maxCoSpeakers')),
      share: data.has('share'), receipt: data.has('receipt'), notify: data.has('notify'), fields: builder.values(),
    } }, 'Submission form saved.'),
    field('Introduction for speakers', 'instructions', { type: 'textarea', maxLength: 2500, value: settings.instructions }),
    pair(
      field('Proposals per lead speaker', 'maxSubmissions', {
        type: 'number', min: 0, max: 100, value: settings.maxSubmissions, required: true, help: 'Use 0 for no event limit.',
      }),
      field('Co-speakers per session', 'maxCoSpeakers', {
        type: 'number', min: 0, max: 10, value: settings.maxCoSpeakers, required: true, help: 'Use 0 for solo submissions only.',
      })),
    pair(
      field('Speakers can edit proposals', 'edits', { type: 'select', items: [
        ['open', 'While submissions are open'], ['always', 'Even after the deadline'], ['locked', 'Never after submission'],
      ], value: settings.edits }),
      field('Form accent color', 'color', { type: 'color', value: settings.color })),
    checkbox('Let speakers opt in to a public list of proposals while submissions are open', 'share', settings.share),
    checkbox('Email the city owner about each new submission', 'notify', settings.notify),
    checkbox('Send speakers a submission receipt by email', 'receipt', settings.receipt),
    builder.content, submit('Save submission form')),
    lateLinks(options)), files)
}

export function publicProposals({ api, slug }) {
  const content = node('div', { className: 'stack compact', 'aria-live': 'polite' })
  const summary = more('Public session proposals', content)
  summary.addEventListener('toggle', async () => {
    if (!summary.open) return
    content.replaceChildren(help('Loading proposals…'))
    try {
      const { sessions } = await api('submissions?' + new URLSearchParams({ slug }))
      content.replaceChildren(...sessions.map(session => node('article', { className: 'record stack compact' },
        node('h3', {}, session.title), session.track ? help(session.track) : null,
        paragraph(session.details, 'multiline'),
        session.fields.map(field => node('p', {}, node('strong', {}, field.label + ' • '), field.value)))))
      if (!sessions.length) content.append(help('No speakers have shared a proposal yet.'))
    } catch (error) {
      content.replaceChildren(help(error.message))
    }
  })
  return summary
}

function deadline({ cfp, city, event }) {
  if (!cfp.untilAt) return null
  const time = new Date(cfp.untilAt)
  const local = time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: event.timezone })
  const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  return node('div', { className: 'visibility' }, node('strong', {}, 'Closes ' + local + ' · ' + event.timezone),
    button('Add deadline to calendar', { className: 'button quiet small', onclick() {
      download(city.slug + '-cfp.ics', [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AWS Day//Speaker submissions//EN', 'BEGIN:VEVENT',
        'UID:' + city.slug + '-cfp-' + stamp(time) + '@awsday.org', 'DTSTAMP:' + stamp(new Date()),
        'DTSTART:' + stamp(time), 'SUMMARY:AWS Day ' + city.slug + ' speaker submissions close',
        'URL:' + location.origin + '/organize/?city=' + city.slug + '&role=speaker',
        'BEGIN:VALARM', 'TRIGGER:-P1D', 'ACTION:DISPLAY', 'DESCRIPTION:Submission deadline tomorrow', 'END:VALARM',
        'END:VEVENT', 'END:VCALENDAR', '',
      ].join('\r\n'), 'text/calendar;charset=utf-8')
    } }))
}

function proposalFields(initial = {}, agent = false) {
  const prefix = agent ? 'agent.' : ''
  return [
    field(agent ? 'Speaker name' : 'Your name', prefix + 'name', {
      required: true, maxLength: 160, value: initial.name, autocomplete: agent ? 'off' : 'name',
    }),
    pair(
      field('Session title', prefix + 'title', { required: true, maxLength: 180, value: initial.title }),
      field('Track or topic', prefix + 'track', { maxLength: 80, value: initial.track })),
    field('Session abstract', prefix + 'details', { type: 'textarea', required: true, maxLength: 3500, value: initial.details }),
  ]
}

function core(data, prefix = '') {
  return Object.fromEntries(['name', 'title', 'track', 'details'].map(key => [key, value(data, prefix + key)]))
}

function copyProposal({ workspace, email }, copy) {
  const records = workspace.applications.filter(item => item.email === email && item.role === 'speaker' && !item.spam)
  if (!records.length) return null
  const picker = field('Source proposal', 'copySource', {
    type: 'select', items: records.map((item, i) => [String(i), item.title]), value: '0',
  })
  const choices = stack()
  const current = () => records[Number(picker.querySelector('select').value)]
  function showAnswers() {
    const record = current()
    choices.replaceChildren()
    for (const item of workspace.cfp.fields) {
      if (item.scope === 'followup' || ['file', 'consent'].includes(item.type) ||
          record.questionLabels?.[item.id] !== item.label || record.answers?.[item.id] == null) continue
      const include = checkbox('Copy ' + item.label, 'copyAnswer', true)
      include.querySelector('input').value = item.id
      choices.append(include)
    }
  }
  picker.addEventListener('change', showAnswers)
  showAnswers()
  return more('Copy a submitted proposal', picker,
    help('Start with your name, title, track, abstract and selected answers that still apply. Add files and co-speakers again and review all consents. Follow-up answers stay with the original proposal.'),
    choices, row(button('Copy to new draft', { className: 'button secondary small',
      onclick: () => copy(current(), [...choices.querySelectorAll('input:checked')].map(input => input.value)),
    })))
}

function newProposal(options) {
  const { workspace, api, action, notify, refresh } = options
  const cfp = workspace.cfp
  const draft = cfp.draft || {}
  const scope = scopeOf(workspace)
  const questions = answerFields(options)
  const status = node('span', { role: 'status', className: 'helper' }, draft.title ? 'Draft restored' : 'Drafts save automatically.')
  let draftVersion = cfp.draftVersion
  let agentId = draft.agentId || ''
  let timer
  let busy = false
  let queue = Promise.resolve()
  const metadata = () => ({ ...scope, late: token(), formVersion: cfp.version })
  const values = data => ({
    ...core(data), ...questions.values(), coSpeakers: value(data, 'coSpeakers'), agentId,
  })
  function save() {
    clearTimeout(timer)
    if (busy || !editor.isConnected) return
    status.textContent = 'Saving draft…'
    queue = queue.then(async () => {
      if (busy || !editor.isConnected) return
      try {
        const result = await api('cfp', {
          ...metadata(), action: 'saveDraft', draftVersion, draft: values(new FormData(editor)),
        })
        draftVersion = result.version
        status.textContent = 'Draft saved'
      } catch (error) {
        status.textContent = 'Draft not saved. ' + error.message
      }
    })
  }
  function change() {
    clearTimeout(timer)
    status.textContent = 'Unsaved changes'
    timer = setTimeout(save, 1100)
  }
  const draftActions = row(
    button('Save draft', { className: 'button secondary small', onclick: save }),
    button('Discard draft', { className: 'button quiet small', async onclick() {
      if (busy || !confirm('Discard the draft and all current edits?')) return
      busy = true
      clearTimeout(timer)
      try {
        await queue
        if (draftVersion) await send(options, { action: 'discardDraft', draftVersion }, 'Draft discarded.')
        else await refresh()
      } finally { busy = false }
    } }), status)
  const agentStatus = help(agentId ? 'You are reviewing a proposal prepared on your behalf.' : '')
  const editor = form(async data => {
    if (busy) return
    busy = true
    clearTimeout(timer)
    try {
      await queue
      await action(() => {
        const input = values(data)
        return api('apply', {
          ...metadata(), role: 'speaker', ...input, draftVersion,
          coSpeakers: input.coSpeakers.split(/[\s,;]+/).filter(Boolean),
        })
      }, async () => {
        await refresh()
        notify('Session submitted.')
      })
    } finally {
      busy = false
    }
  }, agentStatus, proposalFields(draft),
  cfp.maxCoSpeakers ? field('Co-speaker emails', 'coSpeakers', {
    value: draft.coSpeakers, maxLength: 3000,
    help: 'Optional. Separate up to ' + cfp.maxCoSpeakers + ' emails with commas. Each invitee receives a link to review this session and confirm participation.',
  }) : null, questions.content,
  help('Your proposal and verified email go to the organizers. Drafts are private and expire after 30 days of inactivity.'),
  draftActions, submit('Submit a session'))
  editor.classList.add('cfp-form')
  editor.style.setProperty('--cfp-accent', cfp.color)
  editor.addEventListener('input', change)
  function prefill(talk, byAgent = false) {
    if (busy) return
    if (['title', 'details'].some(key => editor.elements.namedItem(key).value) &&
        !confirm('Replace the current title, track and abstract with this proposal?')) return
    for (const key of ['title', 'track', 'details']) editor.elements.namedItem(key).value = talk[key] || ''
    if (talk.name) editor.elements.namedItem('name').value = talk.name
    agentId = byAgent ? talk.id : ''
    agentStatus.textContent = byAgent ? 'Prepared by ' + talk.by + '. Check the details before submitting.' : ''
    editor.elements.namedItem('title').focus()
    change()
  }
  let library = null
  if (cfp.talks?.length) {
    const picker = field('Reuse a saved talk', 'libraryTalk', {
      type: 'select', items: cfp.talks.map((talk, index) => [String(index), talk.title]), value: '0',
    })
    library = stack(picker, row(button('Copy into draft', { className: 'button secondary small',
      onclick: () => prefill(cfp.talks[Number(picker.querySelector('select').value)]) })))
  }
  const offers = cfp.prepared.map(item => node('article', { className: 'record stack compact' },
    node('h3', {}, item.title), help('Prepared by ' + item.by), paragraph(item.details, 'multiline'),
    row(button('Review in draft', { className: 'button secondary small', onclick: () => prefill(item, true) }),
      button('Dismiss invitation', { className: 'button quiet small', onclick: () =>
        send(options, { action: 'dismiss', agentId: item.id }, 'Invitation dismissed.') }))))
  const copier = copyProposal(options, async ({ id, version }, fields) => {
    if (busy) return
    if ((draftVersion || timer || agentId) && !confirm('Replace your current draft and all edits with the selected proposal?')) return
    busy = true
    clearTimeout(timer)
    try {
      await queue
      await send(options, { action: 'copyDraft', id, version, fields, draftVersion, late: token() },
        'Draft copied. Review answers and consents and upload any files again.')
    } finally { busy = false }
  })
  return stack(offers, library, copier, editor,
    more('Prepare a session for someone else',
      form(data => send(options, { action: 'agent', ...core(data, 'agent.'), late: token(), email: value(data, 'email') },
        'Invitation saved. The speaker must sign in and submit the proposal.'),
      help('Prepare a draft on behalf of a speaker. They receive an invitation to review it, answer event questions and submit before the deadline.'),
      field('Speaker email', 'email', { type: 'email', required: true, maxLength: 254 }),
      proposalFields({}, true), submit('Invite speaker to review'))))
}

function coInvitations(options) {
  return options.workspace.cfp.coSessions.map(item => {
    const { me, slot } = item
    const closed = item.withdrawnAt || item.status === 'declined'
    const chat = externalUrl(item.portal?.chatUrl)
    const scope = { id: item.id, version: item.version }
    const response = form(data => send(options, {
      ...scope, action: 'acceptCo', name: value(data, 'co.name'), title: value(data, 'co.title'),
      bio: value(data, 'co.bio'), consent: data.has('co.consent'),
    }, 'Co-speaker profile saved.'),
    pair(field('Public name', 'co.name', { value: me.name, maxLength: 100, required: true }),
      field('Role and organization', 'co.title', { value: me.title, maxLength: 180 })),
    field('Public biography', 'co.bio', { value: me.bio, type: 'textarea', maxLength: 1000, required: true }),
    checkbox('I will present this session and agree to publish my profile when the session is confirmed.', 'co.consent'),
    submit(me.acceptedAt ? 'Save co-speaker profile' : 'Accept invitation'))
    response.elements.namedItem('co.consent').required = true
    return panel(item.title, help('Co-speaker invitation from ' + item.name + ' · ' + (item.withdrawnAt ? 'withdrawn' : item.status)),
      paragraph(item.details, 'multiline'),
      slot ? paragraph([slot.date, slot.start + '–' + slot.end, options.workspace.event.timezone, slot.room].join(' · ')) : null,
      item.portal?.instructions ? paragraph(item.portal.instructions, 'multiline') : null,
      chat ? link('Join the group chat', chat) : null,
      closed ? null : me.acceptedAt ? more('Edit co-speaker profile', response) : response,
      row(button(me.acceptedAt ? 'Withdraw as co-speaker' : 'Decline co-speaker invitation', {
        className: 'button quiet small', onclick() {
          if (confirm('Leave this session?')) send(options, { ...scope, action: 'declineCo' }, 'You have left the session.')
        },
      })))
  })
}

export function speakerApplication(options) {
  const { workspace, api } = options
  const { cfp, city } = workspace
  if (!cfp || workspace.archived) return null
  const canApply = cfp.open || token()
  return stack(coInvitations(options),
    panel(canApply ? 'Submit a session' : 'Call for speakers',
      cfp.instructions ? paragraph(cfp.instructions, 'multiline') : null,
      deadline(workspace),
      cfp.share && cfp.open ? publicProposals({ api, slug: city.slug }) : null,
      canApply ? newProposal(options) : help('Applications are closed.')))
}

export function cfpPanel(options) {
  const { record, workspace, manager } = options
  const settings = workspace.cfp
  if (!settings || record.role !== 'speaker') return null
  const ctx = { id: record.id, version: record.version }
  const active = !manager && !workspace.archived && record.email === options.email &&
    !record.withdrawnAt && !record.spam && record.status !== 'declined'
  const edit = active && settings.editable
  const extra = active && record.status === 'approved' && settings.fields.some(field => field.scope === 'followup')
  const questions = edit && answerFields(options)
  const followup = extra && answerFields(options, true)
  function saveAnswers(fields, action, message, proposal = {}) {
    try {
      return send(options, { ...ctx, action, ...proposal, ...fields.values() }, message)
    } catch (error) {
      options.notify(error.message, true)
    }
  }
  const invited = record.coSpeakers || []
  const available = edit && invited.filter(co => !co.declinedAt).length < settings.maxCoSpeakers
  return stack(record.agentEmail ? help('Prepared by ' + record.agentEmail) : null,
    invited.length || available ? more('Co-speakers · ' + invited.length,
      invited.map(co => stack(paragraph((co.name || co.email) + ' · ' +
        (co.acceptedAt ? 'Accepted' : co.declinedAt ? 'Declined' : 'Invited')),
      edit && !co.acceptedAt && !co.declinedAt ? row(
        button('Resend invitation', { className: 'button quiet small',
          onclick: () => send(options, { ...ctx, action: 'inviteCo', email: co.email }, 'Invitation saved.') }),
        button('Cancel invitation', { className: 'button quiet small',
          onclick: () => {
            if (confirm('Cancel the invitation for ' + co.email + '?')) {
              send(options, { ...ctx, action: 'removeCo', email: co.email }, 'Invitation cancelled.')
            }
          } })) : null)),
      available ? form(data => send(options, { ...ctx, action: 'inviteCo', email: value(data, 'inviteEmail') }, 'Invitation saved.'),
        field('Co-speaker email', 'inviteEmail', { type: 'email', maxLength: 254, required: true }), submit('Invite co-speaker')) : null) : null,
    answerSummary(options),
    extra ? more('Additional information requested by the organizers',
      form(() => saveAnswers(followup, 'followup', 'Additional information saved.'),
        help('Only the speaker committee sees your responses.'), followup.content, submit('Save additional information'))) : null,
    edit ? more('Edit proposal',
      form(data => saveAnswers(questions, 'edit', 'Proposal updated.', core(data)),
        proposalFields(record), questions.content, submit('Save proposal'))) : null,
    active && record.status !== 'approved' ? row(button('Withdraw proposal', {
      className: 'button quiet small', onclick() {
        if (confirm('Withdraw this proposal from review? This cannot be undone.')) {
          send(options, { ...ctx, action: 'withdraw', confirm: true }, 'Proposal withdrawn.')
        }
      },
    })) : null)
}
