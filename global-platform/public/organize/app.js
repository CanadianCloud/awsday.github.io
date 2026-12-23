import {
  badge, button, checkbox, externalUrl, field, form, labeledValue, link, node,
  panel, paragraph, portalUrl, roles, value, viewCityUrl,
} from './dom.js'
import { speakerPanel, speakerTools } from './speakers.js'
import { agreementPanel } from './agreements.js'
import { operationsPanel } from './operations.js'
import { libraryPanel, directoryPanel } from './library.js'
import { cfpSettings, cfpPanel, speakerApplication, publicProposals } from './cfp.js'
import { evaluationPanel } from './evaluations.js'
import { attendeePanel } from './attendee.js'
import { deskPanel, editProposal, bulkControl, publishingPanel, speakerAlert } from './desk.js'
import { schedulePanel } from './schedule.js'
import { passwordLogin, passwordSettings } from './password.js'
import { federationPanel } from './federation.js'
import { readView } from './api.js'
import { meetupsPanel } from './meetups.js'
import { demoPanel } from './demo.js'
import { conversation } from './conversation.js'
import { mailboxPanel } from './mailbox.js'
import { eventEditor, portalEditor, profileImage } from './event-editor.js'
import { githubPanel } from './github.js'
import { archivedEvent, yearsPanel } from './years.js'

const params = new URLSearchParams(location.search)
const slug = params.get('city') || ''
const archiveYear = /^\d{4}$/.test(params.get('year')) ? params.get('year') : ''
const cityPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const role = Object.hasOwn(roles, params.get('role')) ? params.get('role') : ''
// Only this tab can be requested by URL. The authorized workspace sections
// below still determine whether the person can actually open it.
const initialTab = cityPattern.test(slug) && !role && params.get('tab') === 'mailbox' ? 'mailbox' : 'event'
const reviewSlug = params.get('review') || ''
const requestedPage = ['directory', 'library', 'request', 'admin', 'profile'].find(page => params.has(page))
  || (reviewSlug ? 'admin' : params.get('federation') === 'linked' ? 'profile' : 'home')
const permissions = {
  website: ['Event website', 'Edit and publish the public page, schedule, speaker profiles, sponsor logos and photos.'],
  speaker: ['Speakers', 'Manage session submissions, reviews and speaker communications.'],
  sponsor: ['Sponsors', 'Manage sponsorship applications and sponsor communications.'],
  volunteer: ['Volunteers', 'Manage volunteer applications and volunteer communications.'],
  operations: ['Committee operations', 'Plan tasks, meetings and event-day duties. All committee members can see the plan and update their assigned tasks.'],
  communications: ['Communications', 'Read and send shared city mail, manage drafts and templates, and email groups of approved participants. Private portal conversations require the relevant group permission.'],
}
const exclusive = {
  evaluator: ['Evaluator', 'Vote in assigned review plans without access to applications or committee records.'],
  reader: ['Read-only committee', 'Read the committee plan without making changes or seeing participant records.'],
  developer: ['Developer', 'Read public agenda data, export formats and embed instructions.'],
}
const roleLabels = { ...permissions, ...exclusive }
function toolsFor(workspace) {
  return { workspace, me: state.me, email: state.me?.email, api, action, notify, refresh }
}
function can(workspace, permission) {
  return workspace.organizer && (workspace.canManageTeam || (workspace.permissions ?? Object.keys(permissions)).includes(permission))
}
const statusOptions = [
  ['submitted', 'Submitted'],
  ['shortlisted', 'Shortlisted'],
  ['approved', 'Approved'],
  ['declined', 'Declined'],
]
const content = document.getElementById('content')
const notices = document.getElementById('notices')
const context = document.getElementById('context').firstElementChild
const account = document.getElementById('account')
const portalNav = document.getElementById('portal-nav')
const state = {
  me: null,
  cities: [],
  workspace: null,
  publicInfo: null,
  admin: null,
  reviewFocused: false,
  codeEmail: '',
  workspaceTab: initialTab,
}

async function requestData(path, payload) {
  const options = payload === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
  const response = await fetch('/api/' + path, options)
  const result = await response.json().catch(() => null)
  if (!response.ok || !result || Object.hasOwn(result, 'error')) {
    throw new Error(typeof result?.error === 'string' ? result.error : 'The portal could not complete this request.')
  }
  return result.data
}

function api(path, payload) {
  return payload === undefined ? readView(requestData, path) : requestData(path, payload)
}

// Provider sign-in returns to /organize/. Remember only known portal
// destinations in this tab and consume them once, before choosing a workspace.
const pendingPortal = 'awsday.pendingPortal'
async function loginApi(path, payload) {
  const result = await api(path, payload)
  if (path === 'federation' && payload?.action === 'login' && result?.url) {
    try {
      sessionStorage.setItem(pendingPortal, JSON.stringify({
        slug, role, year: archiveYear, tab: initialTab, page: requestedPage,
        chat: Boolean(role && location.hash === '#chat'), until: Date.now() + 600000,
      }))
    } catch { /* Provider sign-in can still finish on the portal home page. */ }
  }
  return result
}

function resumePortal(me) {
  try {
    const saved = sessionStorage.getItem(pendingPortal)
    if (!saved) return false
    sessionStorage.removeItem(pendingPortal)
    const next = JSON.parse(saved)
    if (!me || location.search || !(next.until > Date.now())) return false
    const query = new URLSearchParams()
    if (next.slug && cityPattern.test(next.slug)) {
      query.set('city', next.slug)
      if (Object.hasOwn(roles, next.role)) query.set('role', next.role)
      else if (next.tab === 'mailbox') {
        if (!me.cities.some(city => city.organizer && city.slug === next.slug)) return false
        query.set('tab', 'mailbox')
      }
      if (/^\d{4}$/.test(next.year)) query.set('year', next.year)
    } else if (['profile', 'library', 'request'].includes(next.page)) query.set(next.page, '1')
    else return false
    location.replace('/organize/?' + query + (next.chat && query.has('role') ? '#chat' : ''))
    return true
  } catch { return false }
}

function notify(message, error = false) {
  notices.replaceChildren(paragraph(message, error ? 'error' : ''))
  notices.scrollIntoView({ block: 'nearest' })
}

function mayLeaveEditor() {
  return !content.querySelector('.website-form[data-unsaved], .mailbox [data-unsaved]') || window.confirm('Discard unsaved changes and leave this page?')
}

async function action(promise, success) {
  try {
    const result = await promise()
    if (success) await success(result)
  } catch (error) {
    notify(error.message || 'The portal could not complete this request.', true)
  }
}

function dateLabel(iso) {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.valueOf())) return null
  return node('time', { dateTime: iso }, parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))
}

function labelAndHeading(kicker, title, lead) {
  context.replaceChildren(
    paragraph(kicker, 'eyebrow'),
    node('h1', {}, title),
    lead ? paragraph(lead, 'lead') : node('span'),
  )
}

function empty(message) {
  return paragraph(message, 'empty')
}

// The Master Admin's city list is platform-wide, not a personal assignment list.
function managedCities(me) {
  return me && !me.masterAdmin ? me.cities.filter(city => city.organizer) : []
}

function profileMenu() {
  const item = (page, title) => node('a', {
    href: '/organize/?' + page + '=1',
    'aria-current': !slug && requestedPage === page ? 'page' : null,
  }, title)
  const summary = node('summary', {}, 'Profiles')
  const menu = node('details', { className: 'profile-menu' }, summary,
    node('nav', { 'aria-label': 'Profiles' },
      node('span', { className: 'account-email' }, state.me.email),
      item('profile', 'Your Community Days'),
      item('library', 'My talks and profile'),
      item('request', 'Request a city site'),
    ))
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      menu.open = false
      summary.focus()
    }
  })
  return menu
}

function closeProfilesOutside(event) {
  const menu = account.querySelector('details[open]')
  if (menu && !menu.contains(event.target)) menu.open = false
}
document.addEventListener('click', closeProfilesOutside)
document.addEventListener('focusin', closeProfilesOutside)

function renderAccount() {
  if (!state.me) {
    portalNav.replaceChildren(link('Portal home', '/organize/'))
    account.replaceChildren()
    return
  }
  const workspaces = managedCities(state.me)
  portalNav.replaceChildren()
  if (state.me.masterAdmin && (slug || requestedPage !== 'home')) {
    portalNav.append(link('All city workspaces', '/organize/'))
  } else if (workspaces.length > 1 && (slug || requestedPage !== 'home')) {
    portalNav.append(link('Switch workspace', '/organize/'))
  } else if (workspaces.length === 1 && (slug !== workspaces[0].slug || role || archiveYear)) {
    portalNav.append(link('Event workspace', portalUrl(workspaces[0].slug)))
  }
  if (state.me.admin && requestedPage !== 'admin') {
    portalNav.append(link('Review city requests', '/organize/?admin=1'))
  }
  if (state.me.masterAdmin && !slug) portalNav.append(link('All subdomain applications', 'https://app.awsday.org/'))
  account.replaceChildren(
    profileMenu(),
    button('Sign out', {
      className: 'button quiet small',
      onclick: async event => {
        if (!mayLeaveEditor()) return
        const control = event.currentTarget
        control.disabled = true
        await action(() => api('logout', {}), () => {
          // The user already confirmed discarding any edits before sign-out.
          content.replaceChildren()
          location.replace('/organize/')
        })
        control.disabled = false
      },
    }),
  )
}

function render(contentNode) {
  renderAccount()
  content.replaceChildren(contentNode)
  openLinkedChat()
  content.setAttribute('aria-busy', 'false')
}

function openLinkedChat() {
  // Summary links contain only the event and role. Choose among the signed-in
  // applicant's own chats after the portal has loaded.
  if (role && location.hash === '#chat') {
    const recent = [...content.querySelectorAll('details[data-chat-at]')]
      .sort((a, b) => b.dataset.chatAt.localeCompare(a.dataset.chatAt))[0]
    if (recent) {
      recent.open = true
      recent.querySelector('summary').focus()
      recent.scrollIntoView({ block: 'start' })
      history.replaceState(history.state, '', location.pathname + location.search)
    }
  }
}

window.addEventListener('hashchange', openLinkedChat)

function loginForm() {
  if (state.codeEmail) {
    const email = state.codeEmail
    return panel('Enter your sign-in code',
      paragraph('Check ' + email + ' for your one-time code.', 'subtle'),
      form(data => action(() => api('verify', { email, code: value(data, 'code') }), async () => {
        state.codeEmail = ''
        notices.replaceChildren()
        await refresh()
      }),
      field('Email code', 'code', {
        required: true, autocomplete: 'one-time-code', inputMode: 'numeric', pattern: '[0-9]{8}', maxLength: 8,
      }),
      node('div', { className: 'row' },
        button('Verify and sign in', { type: 'submit' }),
        button('Use another email', {
          className: 'button quiet',
          onclick() {
            state.codeEmail = ''
            notices.replaceChildren()
            view()
            content.querySelector('[name=email]')?.focus()
          },
        }),
      )),
      button('Send another code', {
        className: 'button quiet small',
        onclick: async event => {
          const control = event.currentTarget
          control.disabled = true
          await action(() => api('login', { email }), () => notify('A new sign-in code has been requested.'))
          control.disabled = false
        },
      }),
    )
  }
  return panel('Sign in with email',
    paragraph('We’ll send a one-time code to verify your email address.', 'subtle'),
    form(data => {
      const email = value(data, 'email')
      return action(() => api('login', { email }), () => {
        state.codeEmail = email
        notices.replaceChildren()
        view()
        content.querySelector('[name=code]')?.focus()
      })
    },
    field('Email address', 'email', { type: 'email', required: true, autocomplete: 'email', placeholder: 'you@example.com', maxLength: 254 }),
    node('div', { className: 'row' }, button('Send sign-in code', { type: 'submit' }))),
    passwordLogin(toolsFor()),
    federationPanel({ ...toolsFor(), api: loginApi }),
  )
}

function cityRole(city) {
  if (city.owner) return 'City Owner'
  if (state.me?.masterAdmin) return 'Master Admin'
  return city.organizer ? 'Co-organizer' : ''
}

function cityList(cities, signedIn) {
  if (!cities.length) return null
  return node('ul', { className: 'city-list' }, cities.map(city =>
    node('li', {}, node('a', { href: signedIn ? portalUrl(city.slug) : viewCityUrl(city.slug) },
      node('strong', {}, city.name),
      node('span', { className: 'subtle' }, [
        city.country,
        signedIn && state.me.masterAdmin && city.slug + '.awsday.org',
        signedIn && cityRole(city),
      ].filter(Boolean).join(' · ')),
    ))))
}

function workspaceChooser(cities) {
  labelAndHeading('AWS Community Day', 'Choose an event workspace')
  return node('ul', { className: 'workspace-choices' }, cities.map(city =>
    node('li', {}, node('a', { href: portalUrl(city.slug) },
      node('span', { className: 'eyebrow' }, cityRole(city)),
      node('strong', {}, [city.name, city.country].filter(Boolean).join(', ')),
      node('span', { className: 'subtle' }, city.slug + '.' + (city.domain || 'awsday.org')),
    ))))
}

function roleCards(city, applications = [], applicationOpen = {}) {
  return node('div', { className: 'role-cards' }, Object.entries(roles).map(([key, spec]) => {
    const hasApplied = applications.some(app => app.role === key)
    const available = applicationOpen[key]
    return node('section', { className: 'tile' },
      node('h3', {}, spec.plural),
      paragraph(hasApplied ? 'View your application and portal.' : available ? spec.apply + '.' : 'Applications are closed.', 'subtle'),
      available || hasApplied ? link(hasApplied ? 'Open portal' : spec.apply, portalUrl(city.slug, key), 'button secondary small') : null,
    )
  }))
}

function requestForm() {
  const preview = node('p', { className: 'slug-preview', 'aria-live': 'polite' }, 'your-city.awsday.org')
  const cityRequest = form(data => action(() => api('city-request', {
    slug: value(data, 'slug').toLowerCase(),
    name: value(data, 'name'),
    country: value(data, 'country'),
    groupUrl: value(data, 'groupUrl'),
    leadershipNotes: value(data, 'leadershipNotes'),
  }), async request => {
    await refresh()
    notify(request.status === 'approved'
      ? 'This city has already been approved. Check your workspaces below.'
      : 'City request submitted and pending review. Check this portal for the decision.')
  }),
  node('div', { className: 'fields two' },
    field('City name', 'name', { required: true, maxLength: 100 }),
    field('Country or region', 'country', { required: true, maxLength: 100 }),
    field('City address prefix', 'slug', {
      pattern: '[a-z0-9][a-z0-9\\-]{0,61}[a-z0-9]', minLength: 2, maxLength: 63, required: true, full: true,
      autocapitalize: 'off', spellcheck: false, help: 'Use lowercase letters, numbers or hyphens.',
    }),
  ),
  preview,
  field('User group URL', 'groupUrl', {
    type: 'url', required: true, maxLength: 2048, autocomplete: 'url', spellcheck: false,
    help: 'Use the HTTPS link to your current AWS User Group page on Meetup, Luma, or another public site.',
  }),
  field('Leadership verification notes', 'leadershipNotes', {
    type: 'textarea', required: true, maxLength: 2000,
    help: 'Tell us how we can confirm you lead or co-organize the group, such as where your name is listed on its page.',
  }),
  node('div', { className: 'row' }, button('Request city site', { type: 'submit' })))
  cityRequest.elements.namedItem('slug').addEventListener('input', event => {
    const draft = event.target.value.trim().toLowerCase()
    preview.textContent = (cityPattern.test(draft) ? draft : 'your-city') + '.awsday.org'
  })
  return cityRequest
}

function requestList(requests = []) {
  return requests.length ? node('div', { className: 'record-list' }, requests.map(item =>
    node('article', { className: 'record stack compact' },
      node('div', { className: 'row spread' },
        node('h3', {}, [item.name, item.country].filter(Boolean).join(', ')),
        badge(item.status),
      ),
      paragraph(item.slug + '.awsday.org', 'subtle'),
      item.status === 'pending' ? paragraph('A reviewer will verify your group leadership. After approval, you’ll get an email with a link to your new website and workspace.', 'subtle') : null,
      item.status === 'approved' && state.me.cities.some(city => city.slug === item.slug && city.organizer)
        ? link('Open city workspace', portalUrl(item.slug)) : null,
    ))) : null
}

function portalGuide(requesting) {
  const guide = requesting
    ? panel('How to get your city site',
      node('ol', { className: 'request-steps', role: 'list' },
        node('li', {}, node('strong', {}, 'Choose your address'), paragraph('After signing in, pick a name like your-city.awsday.org.')),
        node('li', {}, node('strong', {}, 'Share your group link'), paragraph('Include your AWS User Group URL and a short note on how we can verify your role.')),
        node('li', {}, node('strong', {}, 'Open your workspace'), paragraph('Once approved, you’ll receive an email with links to your site and workspace.')),
      ))
    : panel('Organizing a Community Day?',
      paragraph('Request a website for your city and a workspace for your team. You’ll get access once your request is approved.'),
      node('div', { className: 'row' }, link('Request a city site', '/organize/?request=1', 'button secondary')))
  return node('aside', { className: 'stack portal-guide' },
    guide,
    panel('Speaking at a Community Day',
      paragraph('Sign in to manage your talks and find open calls.'),
      link('Explore the speaker directory', '/organize/?directory=1')),
    state.cities.length ? panel('Find your city', cityList(state.cities, false)) : null,
  )
}

function globalView() {
  if (requestedPage === 'directory') {
    labelAndHeading('AWS Community Day', 'Speaker directory')
    return directoryPanel(toolsFor())
  }
  const requesting = requestedPage === 'request'
  const administering = requestedPage === 'admin'
  if (!state.me) {
    labelAndHeading('AWS Day', requesting ? 'Bring Community Day to your city' : administering ? 'Review city requests' : 'Community Day portal',
      requesting ? 'Sign in to request your city address. You can manage your entire site here without a GitHub account.'
        : administering ? 'Sign in as a platform administrator to review city requests.'
          : 'Work on your event, submit a session, or find information your organizers have shared.')
    return node('div', { className: 'login-layout' },
      loginForm(),
      administering ? null : portalGuide(requesting),
    )
  }
  const { masterAdmin, admin, cities, requests, workspaceCount, workspaceLimit } = state.me
  const workspaces = managedCities(state.me)
  if (requestedPage === 'home' && workspaces.length > 1) return workspaceChooser(workspaces)
  const atLimit = workspaceCount >= workspaceLimit
  const contents = node('div', { className: 'stack portal-content' })
  if (requestedPage === 'library') {
    labelAndHeading('Profiles', 'My talks and profile')
    contents.append(libraryPanel(toolsFor()))
  } else if (requesting) {
    labelAndHeading('Profiles', 'Request your city site',
      atLimit ? null : 'Choose your city address and show us how to verify that you lead the local AWS User Group.')
    contents.append(atLimit
      ? panel('Workspace limit reached',
        paragraph('You can manage up to ' + workspaceLimit + ' event workspaces. Ask a city owner to remove you from a team before requesting another site. If you own the city, transfer ownership first.'),
        link('Your Community Days', '/organize/?profile=1'))
      : panel('Your city and community',
        paragraph('Once approved, your city gets a coming-soon page. Follow the email link to edit and publish the event here.', 'subtle'),
        requestForm()))
  } else if (administering) {
    labelAndHeading('AWS Day', 'City requests')
    contents.append(adminPanel())
  } else if (masterAdmin && requestedPage === 'home') {
    labelAndHeading('AWS Day · Master Admin', 'All city workspaces')
    contents.append(panel('Approved cities', cityList(cities, true) || empty('No city sites have been approved yet.')))
  } else {
    labelAndHeading('Profiles', 'Your Community Days')
    const events = state.me.personalCities ?? cities
    const managed = events.filter(city => city.organizer)
    const participating = events.filter(city => !city.organizer)
    if (managed.length) contents.append(panel('Your event workspaces', cityList(managed, true)))
    if (participating.length) contents.append(panel('Events you’ve joined', cityList(participating, true)))
    if (!events.length) contents.append(panel('Your events',
      empty('Once you’ve joined a city as an organizer or participant, it will appear here.'),
      node('div', { className: 'row' }, link('Request a city site', '/organize/?request=1', 'button'))))
    if (!admin) contents.append(passwordSettings(toolsFor()), federationPanel(toolsFor()))
    if (state.cities.length) contents.append(panel('Find a Community Day', cityList(state.cities, false)))
  }
  if (!administering && requestedPage !== 'library' && requests?.length) {
    contents.append(panel('Your city requests', requestList(requests)))
  }
  return contents
}

function adminPanel() {
  if (!state.me.admin) {
    return panel('City review', empty('This page requires platform administrator access.'))
  }
  const requests = state.admin?.requests || []
  const selected = requests.find(item => item.slug === reviewSlug)
  const pending = requests.filter(item => item.status === 'pending')
  const reviewed = requests.filter(item => item.status !== 'pending')
  function requestRecord(item) {
    const groupUrl = externalUrl(item.groupUrl)
    const failedWelcome = item.status === 'approved' && item.ownerNotificationStatus === 'failed'
    return node('article', {
      className: 'record stack compact',
      id: item === selected ? 'selected-city-request' : null,
      tabIndex: item === selected ? -1 : null,
    },
      node('div', { className: 'row spread' }, node('h3', {}, [item.name, item.country].filter(Boolean).join(', ')), badge(item.status)),
      paragraph(item.slug + '.awsday.org', 'subtle'),
      labeledValue('Requested by', item.email),
      dateLabel(item.createdAt),
      groupUrl ? node('p', {}, labeledValue('User group URL',
        node('a', { href: groupUrl, target: '_blank', rel: 'noopener noreferrer' }, item.groupUrl))) : null,
      item.leadershipNotes ? node('p', { className: 'multiline' }, node('strong', {}, 'Leadership verification notes'), '\n', item.leadershipNotes) : null,
      item.details ? node('p', { className: 'multiline' }, node('strong', {}, 'Older request notes'), '\n', item.details) : null,
      item.reviewNotificationStatus === 'failed' ? paragraph('The reviewer notification email could not be sent.', 'subtle') : null,
      failedWelcome ? node('div', { className: 'row' },
        paragraph('The City Owner’s welcome email failed to send.', 'subtle'),
        button('Retry welcome email', {
          className: 'button secondary small',
          onclick: event => {
            const control = event.currentTarget
            control.disabled = true
            action(() => api('approve-city', { slug: item.slug }), async result => {
              await refresh()
              const failed = result.ownerNotificationStatus !== 'sent'
              notify(failed ? 'Email delivery is still unconfirmed.' : 'Welcome email sent.', failed)
            }).finally(() => { control.disabled = false })
          },
        })) : null,
      state.me.masterAdmin && item.status === 'approved' ? link('Manage ' + item.name, portalUrl(item.slug)) : null,
      item.status === 'pending' ? form((data, element, submitter) => {
        const approving = submitter?.value !== 'decline'
        return action(() => api(approving ? 'approve-city' : 'decline-city', { slug: item.slug }), async result => {
          await refresh()
          const failed = result.ownerNotificationStatus === 'failed'
          notify(approving
            ? item.slug + '.awsday.org has been approved. ' + (failed ? 'Retry the welcome email under Reviewed requests.' : 'The City Owner can now edit their website.')
            : 'Request for ' + item.slug + '.awsday.org declined.', failed)
        })
      }, node('div', { className: 'row' },
        button('Approve ' + item.name, { type: 'submit', value: 'approve' }),
        button('Decline ' + item.name, { type: 'submit', value: 'decline', className: 'button danger' }),
      )) : null,
    )
  }
  return node('div', { className: 'stack' },
    reviewSlug && !selected ? empty('The linked city request could not be found.') : null,
    panel(pending.length + ' awaiting approval',
      pending.length ? node('div', { className: 'record-list' }, pending.map(requestRecord)) : empty('All caught up. No requests are waiting for review.')),
    reviewed.length ? panel('Reviewed requests', node('div', { className: 'record-list' }, reviewed.map(requestRecord))) : null,
  )
}

function participantApplication(selectedRole) {
  const info = roles[selectedRole]
  return form(data => action(() => api('apply', {
    slug, edition: state.workspace.edition,
    role: selectedRole,
    name: value(data, 'name'),
    details: value(data, 'details'),
    title: value(data, 'title'),
    track: value(data, 'track'),
  }), async () => {
    await refresh()
    notify(selectedRole === 'speaker' ? 'Session submitted.' : 'Your application is with the organizers.')
  }),
  field('Your name', 'name', { required: true, maxLength: 160, autocomplete: 'name' }),
  selectedRole === 'sponsor' ? field('Organization', 'title', { required: true, maxLength: 180, autocomplete: 'organization' }) : null,
  field(info.detail, 'details', { type: 'textarea', maxLength: 3500 }),
  paragraph('The organizers for this event will see your name, verified email address and application details. They may contact you about the event.', 'helper'),
  node('div', { className: 'row' }, button(info.apply, { type: 'submit' })))
}

function saveFor(record, payload, message) {
  return action(() => api('participant', {
    ...payload, slug, edition: state.workspace.edition, id: record.id, version: record.version,
  }), async result => {
    await refresh()
    const failed = result.emailSent === false
    const delivery = failed ? ' The email notification failed.' : result.emailSent ? ' Email notification sent.' : ''
    notify(message + delivery, failed)
  })
}

function workflow(record, workspace, manager) {
  const options = {
    record, workspace, manager, archived: workspace.archived, email: state.me.email,
    save: (payload, message) => saveFor(record, payload, message),
    imageField: (label, name, url) => profileImage(label, name, url, {
      slug, upload: data => api('photo', { slug, edition: workspace.edition, id: record.id, data }),
    }),
  }
  return [
    record.role === 'speaker' && manager ? editProposal({ ...toolsFor(workspace), record }) : null,
    record.role === 'speaker' ? cfpPanel({ ...toolsFor(workspace), record, manager }) : null,
    record.role === 'speaker' ? speakerPanel(options) : agreementPanel(options),
    conversation({ record, workspace, manager, api }),
  ]
}

function participantPanel(selectedRole, workspace) {
  const info = roles[selectedRole]
  const applications = (workspace.applications || []).filter(application => application.role === selectedRole)
  const eligible = applications.some(application => application.status === 'approved' && !application.withdrawnAt) ||
    (selectedRole === 'speaker' && workspace.cfp.coSessions?.some(item => item.me?.acceptedAt && !item.withdrawnAt && item.status === 'approved'))
  const resources = workspace.event?.roleInfo?.[selectedRole]
  const announcements = (workspace.announcements || []).filter(announcement => announcement.role === selectedRole)
  const chat = externalUrl(resources?.chatUrl)
  const open = workspace.event?.applicationOpen?.[selectedRole] === true
  const existing = applications.map(application => node('article', { className: 'record stack compact' },
    node('div', { className: 'row spread' },
      node('h3', {}, application.title || 'Your application'),
      badge(application.status),
    ),
    dateLabel(application.createdAt),
    application.track ? paragraph(application.track, 'subtle') : null,
    application.details ? paragraph(application.details, 'multiline') : null,
    application.feedback ? paragraph('Committee feedback · ' + application.feedback, 'multiline') : null,
    workflow(application, workspace, false),
  ))
  const apply = open && (selectedRole === 'speaker' || !existing.length)
  return node('div', { className: 'stack' },
    node('div', { className: 'row' }, link('All event roles', portalUrl(slug)), link('View event site', viewCityUrl(slug))),
    paragraph('When the committee messages you in private chat, we email one summary to ' + state.me.email +
      ' after the day ends in the event’s time zone. No new messages means no summary. Direct emails arrive separately.', 'helper'),
    selectedRole === 'speaker' ? speakerAlert(workspace) : null,
    existing.length ? panel(selectedRole === 'speaker' ? 'Your sessions' : 'Your application', existing) : null,
    eligible ? panel(info.label + ' information',
      resources?.instructions ? paragraph(resources.instructions, 'multiline') : empty('Organizers will add details here as the event approaches.'),
      chat ? node('div', { className: 'row' }, link('Join the group chat', chat, 'button secondary')) : null,
    ) : null,
    eligible && announcements.length ? panel('Organizer updates', announcementList(announcements)) : null,
    selectedRole === 'speaker' ? speakerApplication(toolsFor(workspace)) :
    apply ? panel(info.apply, participantApplication(selectedRole)) : !existing.length ? panel(info.plural, empty('Applications are closed.')) : null,
  )
}

function reviewList(selected, records) {
  const list = node('div', { className: 'record-list' }, records.map(applicationReview))
  if (records.length < 2) return list
  const choices = [
    ['All applications', () => true],
    ['Awaiting decision', r => !r.spam && ['submitted', 'shortlisted'].includes(r.status)],
    ['Latest message from applicant', r => r.conversation?.from === 'applicant'],
    ['Approved', r => r.status === 'approved'],
  ]
  if (selected === 'speaker') {
    choices.push(['Waitlist', r => r.status === 'waitlisted'], ['Flagged', r => !!r.flag],
      ['Awaiting confirmation', r => r.status === 'approved' && !r.confirmedAt && !r.withdrawnAt],
      ['Needs a time slot', r => r.status === 'approved' && !r.slot && !r.withdrawnAt],
      ['Confirmed', r => !!r.confirmedAt], ['Withdrawn', r => !!r.withdrawnAt])
  } else {
    choices.push(['Agreement outstanding', r => r.status === 'approved' && !r.agreements?.at(-1)?.signedBy])
    if (selected === 'sponsor') choices.push(
      ['Needs a company profile', r => r.status === 'approved' && !r.profile],
      ['Awaiting payment', r => r.status === 'approved' && r.sponsorship && !r.sponsorship.paid])
    else choices.push(['Needs a shift', r => r.status === 'approved' && !r.assignment])
  }
  const filter = field('Show applications', 'viewFilter', {
    type: 'select', value: '0',
    items: choices.map(([label, test], index) => [String(index), label + ' (' + records.filter(test).length + ')']),
  })
  const search = field('Search by name, email or title', 'applicationSearch', { type: 'search' })
  const count = node('p', { className: 'helper', role: 'status' })
  const select = filter.querySelector('select')
  const input = search.querySelector('input')
  function apply() {
    const term = input.value.trim().toLowerCase()
    const test = choices[select.selectedIndex][1]
    let shown = 0
    records.forEach((record, index) => {
      const match = test(record) && [record.email, record.name, record.title, record.profile?.name, record.assignment?.duty, record.track, ...(record.tags || [])]
        .some(value => value?.toLowerCase().includes(term))
      list.children[index].hidden = !match
      if (match) shown++
    })
    count.textContent = shown + ' of ' + records.length + ' applications'
  }
  select.addEventListener('change', apply)
  input.addEventListener('input', apply)
  // Opening a ranked proposal can jump outside the current filters.
  list.addEventListener('reveal-proposal', () => { select.selectedIndex = 0; input.value = ''; apply() })
  return node('div', { className: 'stack compact' }, node('div', { className: 'fields two' }, search, filter), count, list)
}

function applicationReview(record) {
  const isSpeaker = record.role === 'speaker'
  const mine = state.me.email === record.email
  return node('article', { className: 'record stack' },
    node('div', { className: 'row spread' },
      node('h3', {}, record.title || record.name),
      isSpeaker && !mine && !state.workspace.archived && !record.spam
        ? checkbox('Select for bulk decision', 'select-' + record.id) : null,
      badge(record.status),
    ),
    node('div', { className: 'row start' },
      record.title ? node('span', {}, record.name) : null,
      link(record.email, 'mailto:' + record.email),
      dateLabel(record.createdAt),
    ),
    record.track ? paragraph(record.track, 'subtle') : null,
    record.details ? paragraph(record.details, 'multiline') : null,
    mine ? paragraph('Another committee member must review your application.', 'helper')
      : state.workspace.archived ? node('div', { className: 'line' },
      isSpeaker && record.score != null ? labeledValue('Score', record.score) : null,
      record.notes ? paragraph(record.notes, 'multiline') : null,
    ) : form(data => action(() => api('review', {
      slug, edition: state.workspace.edition,
      id: record.id, version: record.version,
      status: value(data, 'status'),
      score: value(data, 'score') ? Number(value(data, 'score')) : null,
      notes: value(data, 'notes'), feedback: value(data, 'feedback'),
      email: data.has('email'),
    }), async result => {
      await refresh()
      if (result.emailSent === false) {
        notify('Review saved. The status email could not be sent.', true)
      } else {
        notify(result.emailSent ? 'Review saved and status email sent.' : 'Review saved.')
      }
    }),
    node('div', { className: 'fields two review-form' },
      field('Status', 'status', { type: 'select', items: isSpeaker ? [...statusOptions, ['waitlisted', 'Waitlisted']] : statusOptions, value: record.status, full: !isSpeaker }),
      isSpeaker ? field('Committee score', 'score', { type: 'number', min: 0, max: 5, step: 'any', value: record.score ?? '', help: 'Use 0 to 5.' }) : null,
      field('Private review notes', 'notes', { type: 'textarea', value: record.notes, maxLength: 2500, full: true }),
    ),
    isSpeaker ? field('Feedback to share on a new decision', 'feedback', { type: 'textarea', maxLength: 2500,
      help: 'The speaker can read this in their portal. It also appears in a decision email.' }) : null,
    checkbox('Email the decision now if the status changes', 'email'),
    node('div', { className: 'row' },
      button('Save review', { type: 'submit', className: 'button secondary' }),
    )),
    mine && !state.workspace.archived
      ? link('Open your participant portal', portalUrl(slug, record.role), 'button secondary')
      : workflow(record, state.workspace, !mine),
  )
}

function deliverySummary(delivery) {
  const { sent = 0, failed = 0, pending = 0, sending = 0, unknown = 0 } = delivery || {}
  return sent + ' sent, ' + failed + ' failed' + (pending ? ', ' + pending + ' pending' : '') +
    (sending ? ', ' + sending + ' in progress' : '') + (unknown ? ', ' + unknown + ' unconfirmed' : '') + '.'
}

async function sendBatches(body) {
  let result = await api('announcement', body)
  while (result.delivery?.pending && !result.delivery.sending) {
    notify('Sending emails. ' + deliverySummary(result.delivery))
    result = await api('announcement', { slug, edition: state.workspace.edition, action: 'resume', role: result.role, id: result.id })
  }
  return result
}

function announcementList(items) {
  return node('div', { className: 'record-list' }, items.map(item =>
    node('article', { className: 'record stack compact' },
      node('div', { className: 'row spread' }, node('h3', {}, item.subject), dateLabel(item.createdAt)),
      paragraph(item.body, 'multiline'),
      item.delivery ? paragraph('Email delivery: ' + deliverySummary(item.delivery), 'subtle') : null,
      item.delivery?.pending && !item.delivery.sending && !state.workspace.archived ?
        button('Resume email delivery', { className:'button secondary', onclick:()=>action(
          () => sendBatches({ slug, edition:state.workspace.edition, action:'resume', role:item.role, id:item.id }), refresh) }) : null,
    )))
}

function communicationPanel(workspace) {
  if (workspace.archived) return panel('Organizer updates',
    workspace.announcements?.length ? announcementList(workspace.announcements) : empty('No updates were posted that year.'))
  const audiences = Object.keys(roles).filter(role => can(workspace, role) || can(workspace, 'communications'))
  return panel('Message approved participants',
    paragraph('Approved participants see the update in their portal. Select the email option to send it to them directly.', 'subtle'),
    form(data => action(() => sendBatches({
      slug, edition: workspace.edition,
      role: value(data, 'role'),
      subject: value(data, 'subject'),
      body: value(data, 'body'),
      email: data.has('email'),
    }), async item => {
      await refresh()
      notify('Update posted.' + (data.has('email') ? ' Email: ' + deliverySummary(item?.delivery) : ''), item?.delivery?.failed > 0)
    }),
    field('Audience', 'role', {
      type: 'select',
      items: audiences.map(key => [key, roles[key].plural]),
      value: audiences[0],
    }),
    field('Subject', 'subject', { required: true, maxLength: 150 }),
    field('Message', 'body', { type: 'textarea', required: true, maxLength: 5000 }),
    checkbox('Also email approved participants in this role', 'email'),
    node('div', { className: 'row' }, button('Post update', { type: 'submit' }))),
    workspace.announcements?.length ? node('div', { className: 'stack line' },
      node('h3', {}, 'Previous updates'),
      announcementList(workspace.announcements),
    ) : null,
  )
}

function confirmTransfer(workspace, owner, recipient) {
  const dialog = node('dialog', {
    className: 'transfer-dialog panel',
    'aria-labelledby': 'transfer-title',
    'aria-describedby': 'transfer-description',
    onclose() { dialog.remove() },
  })
  const cancel = button('Cancel', { className: 'button quiet', autofocus: true, onclick: () => dialog.close() })
  const confirm = button('Confirm transfer', { type: 'submit' })
  dialog.append(form(async () => {
    cancel.disabled = true
    dialog.oncancel = event => event.preventDefault()
    await action(async () => {
      try {
        await api('team', { slug, action: 'transfer', email: recipient.email, ownershipVersion: workspace.ownershipVersion })
      } finally {
        dialog.close()
        await refresh()
      }
    }, () => notify(recipient.email + ' is now the City Owner of ' + workspace.city.name + '.'))
  },
  node('h2', { id: 'transfer-title' }, 'Transfer ownership of ' + workspace.city.name + '?'),
  node('p', { id: 'transfer-description' },
    node('strong', {}, recipient.email), ' will become the sole City Owner of ', workspace.city.slug, '.awsday.org. ',
    node('strong', {}, owner.email), ' will become a Co-organizer with all committee responsibilities.',
    workspace.github ? ' The GitHub publishing connection will be removed.' : null,
  ),
  node('div', { className: 'row end' }, cancel, confirm)))
  content.append(dialog)
  dialog.showModal()
}

function accessForm(member) {
  const selected = member ? member.permissions ?? Object.keys(permissions) : ['website']
  const options = node('fieldset', { className: 'stack compact' },
    node('legend', {}, 'Committee responsibilities'),
    Object.entries(roleLabels).map(([key, [title, help]]) =>
      node('div', { className: 'permission' }, checkbox(title, key, selected.includes(key)), paragraph(help, 'helper'))),
  )
  options.addEventListener('change', event => {
    const chosen = event.target
    if (chosen.checked) for (const input of options.querySelectorAll('input')) {
      if (input !== chosen && (exclusive[chosen.name] || exclusive[input.name])) input.checked = false
    }
  })
  const editor = form(data => {
    const grants = Object.keys(roleLabels).filter(key => data.has(key))
    const email = member?.email || value(data, 'email').toLowerCase()
    if (!member && state.workspace.team.some(person => person.email === email)) {
      notify('This person already belongs to the team. Manage their existing access above.', true)
      return
    }
    if (!grants.length) {
      notify('Choose at least one committee responsibility.', true)
      return
    }
    return action(() => api('team', {
      slug,
      email,
      action: member ? 'permissions' : 'add',
      permissions: grants,
    }), async () => {
      await refresh()
      notify(member ? 'Committee responsibilities updated.' : 'Co-organizer access granted.')
    })
  },
  member ? null : field('Co-organizer email address', 'email', { type: 'email', required: true, maxLength: 254 }),
  options,
  node('div', { className: 'row' }, button(member ? 'Save responsibilities' : 'Add Co-organizer', { type: 'submit' })))
  return member ? node('details', { className: 'editor-options' },
    node('summary', {}, 'Edit responsibilities'), editor) : editor
}

function teamPanel(workspace) {
  const team = workspace.team || []
  const owner = team.find(member => member.role === 'owner')
  const canManage = workspace.canManageTeam ?? workspace.owner
  const members = team.map(member => node('article', { className: 'record stack compact' },
    node('div', { className: 'team-member' },
      node('strong', {}, member.email),
      paragraph(member.role === 'owner' ? 'City Owner' : 'Co-organizer', 'subtle'),
      member.role === 'owner' ? paragraph('All responsibilities and team management', 'helper')
        : paragraph((member.permissions ?? Object.keys(permissions)).map(key => roleLabels[key][0]).join(' · '), 'helper'),
    ),
    canManage && member.role === 'organizer' ? accessForm(member) : null,
    canManage && member.role === 'organizer' ? node('div', { className: 'row' },
      owner && workspace.ownershipVersion ? button('Transfer ownership', {
        className: 'button secondary small',
        'aria-label': 'Transfer ownership to ' + member.email,
        onclick: () => confirmTransfer(workspace, owner, member),
      }) : null,
      button('Remove access', {
        className: 'button danger small',
        'aria-label': 'Remove Co-organizer access for ' + member.email,
        onclick: event => {
          if (!window.confirm('Remove committee access for ' + member.email + ' in ' + workspace.city.name + '?')) return
          const control = event.currentTarget
          control.disabled = true
          action(() => api('team', { slug, email: member.email, action: 'remove' }), async () => {
            await refresh()
            notify('Co-organizer access removed.')
          }).finally(() => { control.disabled = false })
        },
      }),
    ) : null,
  ))
  return panel('Permissions',
    members.length ? node('div', { className: 'record-list' }, members) : empty('There are no team members to show.'),
    canManage && !team.some(member => member.role === 'organizer')
      ? paragraph('Add a Co-organizer before transferring ownership of this city.', 'subtle') : null,
    canManage ? node('div', { className: 'stack line' },
      node('h3', {}, 'Add a Co-organizer'),
      paragraph('Choose what this person can manage, then share the workspace link. They sign in with the email you add. Responsibilities carry over into the next event year.', 'subtle'),
      link('Workspace link', portalUrl(slug)),
      accessForm(),
    ) : null,
    canManage ? githubPanel(workspace, api, action, notify) : null,
  )
}

const collapsedGroups = new Set()

function workspaceMenu(sections) {
  // Group only the authorized pages. Keep the original order for the default page.
  const remaining = new Map(sections)
  function takePage(key) {
    const title = remaining.get(key)
    if (!title) return null
    remaining.delete(key)
    return button(title, {
      id: key === 'mailbox' ? 'nav-mailbox' : null,
      'aria-current': state.workspaceTab === key ? 'page' : null,
      onclick() {
        if (key === state.workspaceTab || !mayLeaveEditor()) return
        state.workspaceTab = key
        notices.replaceChildren()
        view()
        content.querySelector('[aria-current="page"]')?.focus()
      },
    })
  }

  function group(label, ...keys) {
    const pages = keys.map(takePage).filter(Boolean)
    if (!pages.length) return null
    return node('details', {
      className: 'nav-group',
      open: keys.includes(state.workspaceTab) || !collapsedGroups.has(label),
      ontoggle({ currentTarget }) {
        if (!currentTarget.isConnected) return
        if (currentTarget.open) collapsedGroups.delete(label)
        else collapsedGroups.add(label)
      },
    }, node('summary', {}, label), node('div', { className: 'nav-children' }, pages))
  }

  return [
    group('Public Facing', 'event', 'schedule', 'meetups', 'years'),
    takePage('mailbox'),
    group('Operations', 'volunteer', 'sponsor', 'operations'),
    group('Speakers', 'speaker', 'desk'),
    ...Array.from(remaining.keys(), takePage),
  ]
}

function organizerView(workspace) {
  const archive = workspace.archived
  const mailLabel = count => archive ? 'Archived mail' : 'Communications' + (count ? ' (' + count + ')' : '')
  const allowedRoles = Object.keys(roles).filter(key => can(workspace, key))
  const limited = workspace.permissions?.find(key => exclusive[key])
  const tools = toolsFor(workspace)
  const sections = [
    can(workspace, 'website') && ['event', archive ? 'Event archive' : 'Event website'],
    workspace.mailbox && ['mailbox', mailLabel(workspace.mailbox.unread)],
    ...allowedRoles.map(role => [role, role === 'speaker' ? 'Speaker proposals' : roles[role].plural]),
    (allowedRoles.length || can(workspace, 'communications')) && ['updates', archive ? 'Past updates' : 'Updates and email'],
    (can(workspace, 'speaker') || limited === 'evaluator') && ['evaluations', 'Evaluations'],
    can(workspace, 'speaker') && ['desk', 'Speaker tools'],
    can(workspace, 'speaker') && !archive && ['schedule', 'Schedule builder'],
    (can(workspace, 'speaker') || can(workspace, 'website')) && ['attendee', 'Attendee app'],
    can(workspace, 'website') && ['meetups', 'Meetups'],
    (!limited || limited === 'reader') && ['operations', 'Committee'],
    (can(workspace, 'website') || limited === 'developer') && ['publish', 'Feeds and embeds'],
    !archive && workspace.canManageTeam && ['years', 'Event years'],
    !limited && !archive && ['team', 'Permissions'],
  ].filter(Boolean)
  if (!sections.some(([key]) => key === state.workspaceTab)) state.workspaceTab = sections[0][0]
  const navigation = node('aside', { className: 'panel nav-panel' },
    node('div', { className: 'nav-year' }, archive ? workspace.year + ' · Read only' : workspace.year ? workspace.year + ' · Current' : 'Current event'),
    node('nav', { 'aria-label': 'Event management' },
      archive ? link('Back to current event', portalUrl(slug)) : null,
      workspaceMenu(sections),
    ),
  )
  let page
  const selected = state.workspaceTab
  const context = { slug, edition: workspace.edition, revision: workspace.revision }
  if (archive && selected === 'event') {
    page = archivedEvent(workspace)
  } else if (selected === 'years') {
    page = yearsPanel(workspace, values => action(() => api('edition', { ...context, ...values }), async result => {
      state.workspaceTab = 'event'
      await refresh()
      notify(result.year + ' archived. You can now prepare the ' + result.nextYear + ' event.')
    }))
  } else if (selected === 'event') {
    const event = workspace.event
    const editor = eventEditor(workspace.city, event, update => action(() => api('event', { ...context, event: update }), async () => {
      await refresh()
      notify(update.published ? 'City website updated.' : 'Draft saved.')
    }), allowedRoles, data => api('photo', { slug, edition: workspace.edition, data }))
    editor.addEventListener('input', () => { editor.dataset.unsaved = 'true' })
    if (workspace.edition !== 'initial' && workspace.year) {
      const start = editor.elements.namedItem('startDate')
      start.min = workspace.year + '-01-01'
      start.max = workspace.year + '-12-31'
    }
    page = panel('Event website',
      node('div', { className: 'row' },
        node('span', { className: 'slug-preview' }, workspace.city.slug + '.awsday.org'),
        node('span', { className: 'badge' }, event?.published ? 'Published' : 'Draft'),
        node('a', { href: viewCityUrl(slug), target: '_blank', rel: 'noopener noreferrer' }, 'View city site ↗'),
      ),
      !event && workspace.owner ? demoPanel(tools) : null,
      !event ? paragraph('Add the details you have now. Save a draft or publish the first version here. You can update the site as plans change.', 'subtle') : null,
      editor,
    )
  } else if (selected === 'mailbox') {
    workspace.onMailUnread = count => {
      if (!Number.isInteger(count)) return
      workspace.mailbox.unread = count
      navigation.querySelector('#nav-mailbox').textContent = mailLabel(count)
    }
    page = mailboxPanel(tools)
  } else if (selected === 'desk') {
    page = deskPanel(tools)
  } else if (selected === 'schedule') {
    page = schedulePanel({ ...tools, saveFor })
  } else if (selected === 'publish') {
    page = publishingPanel(tools)
  } else if (selected === 'evaluations') {
    page = evaluationPanel(tools)
  } else if (selected === 'meetups') {
    page = meetupsPanel(tools)
  } else if (selected === 'attendee') {
    page = attendeePanel(tools)
  } else if (selected === 'operations') {
    page = operationsPanel({ workspace, email: state.me.email, save: (payload, message) =>
      action(() => api('operations', { slug, edition: workspace.edition, ...payload }), async () => {
        await refresh()
        notify(message)
      }) })
  } else if (selected === 'updates') {
    page = communicationPanel(workspace)
  } else if (selected === 'team') {
    page = teamPanel(workspace)
  } else {
    const all = (workspace.applications || []).filter(application => application.role === selected)
    const records = all.filter(record => !record.spam)
    const spam = all.filter(record => record.spam)
    const spec = roles[selected]
    page = panel(selected === 'speaker' ? 'Speaker proposals' : spec.plural,
      archive ? paragraph('Applications from ' + workspace.year + ' are read only.', 'subtle')
        : workspace.event ? portalEditor(workspace.event, selected, values => action(() => api('role-settings', { ...context, ...values }), async () => {
          await refresh()
          notify(spec.label + ' settings saved.')
        })) : paragraph('A website editor must save event details before you can set up applications.', 'subtle'),
      archive ? null : paragraph(selected === 'speaker' ? 'Review proposals, invite speakers and reserve times. Confirmed talks with a time slot join the agenda automatically.' : 'Review applications and approve people to give them portal access.', 'subtle'),
      selected === 'speaker' ? cfpSettings(tools) : null,
      selected === 'speaker' && !archive && records.length ? bulkControl({ ...tools, records }) : null,
      spam.length ? node('details', { className: 'editor-options' },
        node('summary', {}, 'Possible spam · ' + spam.length), spam.map(applicationReview)) : null,
      selected === 'speaker' ? speakerTools({ workspace, records, saveFor, archived: archive, email: state.me.email }) : null,
      records.length ? reviewList(selected, records) : empty('There are no submissions yet.'),
    )
  }
  return node('div', { className: 'layout' }, navigation, page)
}

function cityView() {
  if (!cityPattern.test(slug)) {
    labelAndHeading('AWS Day', 'City workspace unavailable')
    return panel('Choose a city', link('Return to the portal home', '/organize/'))
  }
  const city = state.workspace?.city || state.publicInfo?.city
  const selected = role ? roles[role] : null
  if (!city) {
    labelAndHeading('AWS Day', 'City workspace')
    return state.me
      ? panel('City workspace unavailable', empty('This city may still be preparing its website.'), link('Return to your portal', '/organize/'))
      : node('div', { className: 'login-layout' }, loginForm(), panel('Opening your city workspace', paragraph('Sign in to access any workspace that belongs to you.', 'subtle')))
  }
  labelAndHeading('AWS Community Day · ' + city.name,
    state.workspace?.archived ? state.workspace.year + ' archive'
      : selected ? selected.label + ' portal' : state.workspace?.organizer ? cityRole(state.workspace) + ' workspace' : 'Event portal',
    selected && !state.me ? 'Verify your email to continue.' : null)
  if (!state.me) {
    return node('div', { className: 'login-layout' },
      loginForm(),
      panel('AWS Community Day ' + city.name,
        role === 'speaker' ? publicProposals({ slug, api }) : null,
        paragraph(selected ? 'Use this portal to connect with the event organizers and see your application.' : 'Access the volunteer, sponsor and speaker portals after signing in.', 'subtle'),
        link('View event site', viewCityUrl(slug)),
      ),
    )
  }
  const workspace = state.workspace
  if (!workspace) return panel('City workspace unavailable', link('Return to your portal', '/organize/'))
  if (workspace.organizer && (!selected || workspace.archived)) return organizerView(workspace)
  if (selected) {
    const ownApplications = workspace.organizer
      ? (workspace.applications || []).filter(application => application.email === state.me.email)
      : workspace.applications
    return participantPanel(role, { ...workspace, applications: ownApplications })
  }
  return panel('Find your event role',
    link('View event site', viewCityUrl(slug)),
    roleCards(city, workspace.applications || [], workspace.event?.applicationOpen),
  )
}

function view() {
  render(slug ? cityView() : globalView())
}

async function refresh() {
  content.setAttribute('aria-busy', 'true')
  try {
    const me = await api('me')
    if (resumePortal(me)) return
    const workspaces = managedCities(me)
    if (!slug && requestedPage === 'home' && workspaces.length === 1) {
      location.replace(portalUrl(workspaces[0].slug))
      return
    }
    state.me = me
    // The public directory is optional and must never block the event editor.
    const discover = !slug && (requestedPage === 'profile' || (requestedPage === 'home' && !workspaces.length && !me?.masterAdmin))
    state.cities = discover ? await api('cities').catch(() => []) : []
    state.workspace = null
    state.publicInfo = null
    state.admin = null
    if (slug && cityPattern.test(slug)) {
      const cityQuery = '?slug=' + encodeURIComponent(slug)
      if (me) {
        state.workspace = await api('workspace' + cityQuery + (archiveYear ? '&year=' + archiveYear : ''))
      } else {
        try {
          state.publicInfo = await api('city' + cityQuery)
        } catch {
          // An organizer can use a private workspace before publishing the city site.
        }
      }
    }
    if (me?.admin && requestedPage === 'admin' && !slug) state.admin = await api('admin')
    view()
    if (reviewSlug && me?.admin && !state.reviewFocused) {
      const request = document.getElementById('selected-city-request')
      if (request) {
        request.focus()
        state.reviewFocused = true
      }
    }
  } catch (error) {
    if (state.me && slug) {
      view()
      notify(error.message, true)
    } else {
      labelAndHeading('AWS Day', 'Community Day portal')
      render(panel('The portal is temporarily unavailable',
        paragraph(error.message, 'subtle'),
        node('div', { className: 'row' }, button('Try again', { onclick: refresh })),
      ))
    }
  }
}

window.addEventListener('beforeunload', event => {
  if (content.querySelector('.website-form[data-unsaved], .mailbox [data-unsaved]')) {
    event.preventDefault()
    event.returnValue = true
  }
})

refresh()
