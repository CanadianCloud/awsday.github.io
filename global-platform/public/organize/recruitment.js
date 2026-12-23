import { button, field, form, node, paragraph, roles, value } from './dom.js'

const statuses = {
  pending: 'Invitation pending', accepted: 'Accepted · sent for review',
  declined: 'Invitation declined', applied: 'Already applied', failed: 'Email delivery failed',
}

export function recruitmentPanel({ workspace, api }, role) {
  const label = roles[role].label.toLowerCase()
  const summary = node('summary', {}, 'Find ' + roles[role].plural.toLowerCase() + ' for ' + workspace.city.name)
  if (!workspace.event?.published) {
    return node('details', { className: 'editor-options' }, summary,
      paragraph('Publish your event to find and invite matching applicants.', 'subtle'))
  }
  const context = { slug: workspace.city.slug, edition: workspace.edition, role }
  const request = values => api('recruitment', { ...context, ...values })
  const list = node('div', { className: 'record-list' })
  const message = node('p', { role: 'status', className: 'helper' })
  const search = form(data => load(value(data, 'search')),
    field('Search ' + label + ' applications', 'search', { type: 'search', maxLength: 120, placeholder: 'Name, topic or keywords' }),
    button('Search', { type: 'submit', className: 'button small secondary' }))
  const more = button('Show more applicants', { hidden: true, className: 'button small secondary' })
  let revision = 0

  function card(profile) {
    const state = node('span', { role: 'status', className: 'helper' }, statuses[profile.status] || '')
    const invite = button(profile.status === 'failed' ? 'Retry invitation' : 'Invite ' + label,
      { className: 'button small', hidden: !['available', 'failed'].includes(profile.status) })
    const controls = node('div', { className: 'row' }, state, invite)
    invite.onclick = () => {
      const cancel = button('Cancel', { className: 'button small quiet',
        onclick: () => controls.replaceChildren(state, invite) })
      const send = button('Send invitation', { className: 'button small', onclick: async () => {
        send.disabled = cancel.disabled = true
        try {
          await request({ action: 'invite', id: profile.id })
          state.textContent = statuses.pending
          controls.replaceChildren(state)
        } catch (error) {
          state.textContent = error.message
          controls.replaceChildren(state, invite)
        }
      } })
      controls.replaceChildren(paragraph('Email ' + profile.name + ' an invitation to apply as a ' + label +
        ' in ' + workspace.city.name + '? If they accept, their application goes to your review queue.'), send, cancel)
      send.focus()
    }
    return node('article', { className: 'record stack compact' },
      node('h3', {}, profile.name),
      profile.title ? node('strong', {}, profile.title) : null,
      profile.track ? paragraph(profile.track, 'helper') : null,
      profile.details ? node('details', {}, node('summary', {}, role === 'speaker' ? 'Talk abstract' : 'Application details'),
        paragraph(profile.details, 'multiline')) : null,
      controls)
  }

  async function load(query, cursor) {
    const current = ++revision
    if (!cursor) list.replaceChildren()
    message.textContent = 'Finding matching applicants…'
    more.hidden = true
    try {
      const { items, next } = await request({ action: 'list', search: query, cursor })
      if (current !== revision) return
      list.append(...items.map(card))
      message.textContent = list.childElementCount ? '' : next ? 'No matches on this page.' : 'No matching applicants yet.'
      more.hidden = !next
      more.onclick = () => load(query, next)
    } catch (error) {
      if (current === revision) message.textContent = error.message
    }
  }

  const box = node('details', { className: 'editor-options' }, summary, node('div', { className: 'stack compact' },
    paragraph('These applicants chose locations that include your city. They decide whether to share their contact details by accepting your invitation.', 'subtle'),
    search, list, message, more))
  box.ontoggle = () => { if (box.open && !revision) load('') }
  return box
}
