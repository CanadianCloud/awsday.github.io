import { button, checkbox, field, form, node, paragraph, value } from './dom.js'

function threadItem(entry, manager) {
  const mine = (entry.from === 'committee') === manager
  const who = manager ? entry.email : mine ? 'You' : 'Organizing committee'
  const at = new Date(entry.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return node('li', { className: 'thread-item stack compact' + (mine ? ' mine' : '') },
    node('div', { className: 'row spread' }, node('strong', {}, who), node('time', { dateTime: entry.at }, at)),
    paragraph(entry.message, 'multiline'))
}

export function conversation({ record, workspace, manager, api }) {
  const { archived, city, edition, year } = workspace
  const { id, conversation } = record
  if (archived && !conversation) return null
  const scope = { slug: city.slug, edition, id }
  const list = node('ol', { className: 'thread-list stack compact', 'aria-label': 'Conversation history' })
  const feedback = paragraph('', 'helper')
  feedback.setAttribute('role', 'status')
  const title = node('summary')
  function label(latest) {
    const incoming = latest && (latest.from === 'applicant') === manager
    title.textContent = 'Private messages' + (latest ? ' · ' + latest.count + (incoming ? ' · Latest reply from ' +
      (manager ? 'applicant' : 'committee') : '') : '')
  }
  label(conversation)
  let cursor
  const earlier = button('Load earlier messages', {
    className: 'button small quiet', hidden: true, onclick: () => load(cursor),
  })
  async function load(before) {
    earlier.disabled = true
    const query = new URLSearchParams(scope)
    if (archived) query.set('year', year)
    if (before) query.set('before', before)
    try {
      const page = await api('thread?' + query)
      if (!before) list.replaceChildren()
      list.prepend(...page.messages.map(message => threadItem(message, manager)))
      cursor = page.before
      earlier.hidden = !cursor
      if (!before) list.scrollTop = list.scrollHeight
    } catch (error) {
      feedback.className = 'error'
      feedback.textContent = error.message + ' Reopen this conversation to retry.'
    } finally {
      earlier.disabled = false
    }
  }
  const compose = archived ? null : form(async (data, element) => {
    const notify = data.has('notify')
    try {
      const result = await api('message', { ...scope, message: value(data, 'message'), notify })
      element.reset()
      label({ count: result.count, from: manager ? 'committee' : 'applicant' })
      feedback.className = 'helper'
      feedback.textContent = result.emailSent === false ? 'Message posted. The email notification failed.' :
        result.emailSent ? 'Message posted and email notification sent.' : 'Message posted.'
      await load()
    } catch (error) {
      feedback.className = 'error'
      feedback.textContent = error.message
    }
  }, field(manager ? 'Message to applicant' : 'Message to the committee', 'message', {
    type: 'textarea', maxLength: 3500, required: true, rows: 3,
  }),
  manager ? checkbox('Email a link to this portal', 'notify') : null,
  node('div', { className: 'row' }, button('Send message', { type: 'submit', className: 'button secondary' })))
  const details = node('details', { className: 'editor-options' }, title,
    node('div', { className: 'stack compact' },
      paragraph('Only the applicant and the committee members managing this group can read this conversation.', 'helper'),
      earlier, list, compose, feedback))
  details.addEventListener('toggle', () => {
    if (details.open) {
      feedback.textContent = ''
      load()
    }
  })
  return details
}
