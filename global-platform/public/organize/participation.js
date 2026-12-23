import { badge, button, link, node, paragraph, portalUrl, roles } from './dom.js'
import { conversation } from './conversation.js'

export const roleOrder = ['sponsor', 'speaker', 'volunteer']
const roleActivities = {
  sponsor: 'Company logo, billing and agreements',
  speaker: 'Talk details and presentation materials',
  volunteer: 'Shift details and agreements',
}
const places = new Intl.DisplayNames('en', { type: 'region' })

function locationLabel(place) {
  if (place.type === 'any') return 'Worldwide'
  if (place.type === 'country') return places.of(place.id)
  if (place.type === 'city') return [place.name, place.country && places.of(place.country)].filter(Boolean).join(', ')
  return place.id === 'emea' ? 'EMEA' : place.id.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ')
}

export function roleNavigation(keys) {
  if (keys.length < 2) return null
  return node('nav', { className: 'role-jumps', 'aria-label': 'Your roles' },
    keys.map(key => link(roles[key].label, '#my-' + key, 'button quiet small role-' + key)))
}

export function roleSection(key, ...content) {
  return node('section', {
    id: 'my-' + key, className: 'personal-role stack role-' + key, 'aria-label': roles[key].label, tabIndex: -1,
  }, node('h2', { className: 'role-heading' }, roles[key].label), content)
}

function generalCard(application) {
  const { role, title, name, track, details, locations, alertsEnabled } = application
  return node('article', { className: 'stack compact general-card' },
    node('div', { className: 'row spread' },
      node('strong', {}, 'General application'),
      link('Edit ' + role + ' application', '/#apply/' + role)),
    node('h3', {}, title || name),
    paragraph(locations.map(locationLabel).join(' · ')),
    node('details', {}, node('summary', {}, 'Application details'),
      title ? paragraph(name) : null, track ? paragraph(track) : null, details ? paragraph(details, 'multiline') : null,
      paragraph('Opportunity emails ' + (alertsEnabled ? 'on' : 'off'), 'helper')))
}

function invitationCard(invite, { api, action, refresh, notify }) {
  const place = [invite.cityName, invite.country].filter(Boolean).join(', ')
  const controls = node('div', { className: 'row' })
  async function respond(reply) {
    for (const child of controls.children) child.disabled = true
    await action(() => api('recruitment', { action: reply, id: invite.id }), async () => {
      await refresh()
      notify(reply === 'accept'
        ? 'Your ' + invite.role + ' application for ' + invite.cityName + ' is awaiting committee approval.'
        : 'You declined the ' + invite.role + ' invitation for ' + invite.cityName + '.')
    })
    for (const child of controls.children) child.disabled = false
  }
  controls.append(button('Accept invitation', { onclick: () => respond('accept') }),
    button('Decline', { className: 'button quiet', onclick: () => respond('decline') }))
  return node('article', { className: 'record stack compact invitation-card' },
    node('h3', {}, [place, invite.startDate].filter(Boolean).join(' · ')),
    invite.title ? paragraph(invite.title) : null,
    paragraph('You’ve been invited to participate as a ' + invite.role +
      '. Accepting sends your application and email address to this committee for review.'),
    controls)
}

function eventCard(entry, { api, email, renderActions }) {
  const { id, slug, edition, name, country, title, role, status } = entry
  const workspace = { city: { slug }, edition }
  const details = node('div', { className: 'stack', 'aria-live': 'polite' })
  const canAddLogo = role === 'sponsor' && ['submitted', 'shortlisted'].includes(status) && !entry.withdrawnAt
  const summary = status === 'approved' && !entry.withdrawnAt ? roleActivities[role]
    : canAddLogo ? 'Application details and logo' : 'Application details'
  const disclosure = node('details', { className: 'editor-options' }, node('summary', {}, summary), details)
  // Only load the full event when requested. An organizer may manage other
  // people's applications here too. Match the exact owner, edition and role.
  async function load() {
    if (!disclosure.open || details.childElementCount) return
    details.append(paragraph('Loading…', 'helper'))
    try {
      const data = await api('workspace?slug=' + encodeURIComponent(slug))
      const record = data.applications.find(item => item.id === id && item.role === role && item.email === email)
      if (!record || data.city.slug !== slug || data.edition !== edition || data.archived) {
        throw new Error('This event changed. Refresh to see your current applications.')
      }
      details.replaceChildren(renderActions(record, data))
    } catch (error) {
      details.replaceChildren(paragraph(error.message, 'error'),
        button('Try again', { className: 'button quiet small', onclick() {
          details.replaceChildren()
          load()
        } }))
    }
  }
  disclosure.addEventListener('toggle', load)
  return node('article', { className: 'record stack compact', 'aria-label': name + ' ' + role },
    node('div', { className: 'row spread' },
      node('h3', {}, [name, country].filter(Boolean).join(', ')),
      entry.withdrawnAt ? node('span', { className: 'badge' }, 'Withdrawn') : badge(status)),
    title ? node('strong', {}, title) : null,
    conversation({ record: entry, workspace, manager: false, api }),
    disclosure, node('div', { className: 'row' }, link('Open ' + name + ' event', portalUrl(slug, role))))
}

export function participation(options) {
  const { generalApplications = [], participations = [], invitations = [] } = options.me
  const keys = roleOrder.filter(key => [...generalApplications, ...participations, ...invitations].some(item => item.role === key))
  const missing = roleOrder.filter(key => !generalApplications.some(item => item.role === key))
  return node('div', { className: 'stack' },
    roleNavigation(keys),
    keys.map(key => roleSection(key,
      invitations.filter(invite => invite.role === key).map(invite => invitationCard(invite, options)),
      generalApplications.filter(app => app.role === key).map(generalCard),
      participations.filter(app => app.role === key).map(app => eventCard(app, options)))),
    missing.length ? node('section', { className: 'panel stack compact' },
      node('h2', {}, 'General applications'),
      paragraph('Choose where you’d like to take part. Matching organizers can invite you to their event.', 'subtle'),
      node('div', { className: 'row' }, missing.map(key =>
        link('Apply as a ' + key, '/#apply/' + key, 'button secondary small')))) : null)
}
