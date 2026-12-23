export function node(tag, properties = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(properties)) {
    if (value == null) continue
    if (name.startsWith('on')) {
      element.addEventListener(name.slice(2), value)
    } else if (name in element && !name.startsWith('aria')) {
      element[name] = value
    } else {
      element.setAttribute(name, value)
    }
  }
  element.append(...children.flat(Infinity).filter(child => child != null))
  return element
}

export function button(label, properties = {}) {
  return node('button', { type: 'button', className: 'button', ...properties }, label)
}

export function link(label, href, className) {
  return node('a', { href, className }, label)
}

export function paragraph(text, className) {
  return node('p', { className }, text)
}

export function panel(title, ...children) {
  return node('section', { className: 'panel stack' }, node('h2', {}, title), children)
}

let helpId = 0

export function field(labelText, name, options = {}) {
  const {
    type = 'text',
    value = '',
    items = [],
    help,
    full,
    list,
    ...attributes
  } = options
  let control
  if (type === 'select') {
    control = node('select', { name, ...attributes }, items.map(([id, text]) =>
      node('option', { value: id }, text)))
    control.value = value
  } else if (type === 'textarea') {
    control = node('textarea', { name, value, ...attributes })
  } else {
    control = node('input', { type, name, value, ...attributes })
  }
  if (list) control.setAttribute('list', list)
  const caption = node('span', { className: 'field-label' }, labelText)
  const label = node('label', { className: 'stack compact' }, caption, control)
  let description = null
  if (help) {
    const id = 'field-help-' + ++helpId
    control.setAttribute('aria-describedby', id)
    description = node('span', { className: 'helper', id }, help)
  }
  return node('div', { className: full ? 'field full' : 'field' }, label, description)
}

export function checkbox(labelText, name, checked = false) {
  return node('label', { className: 'field-check' }, node('input', { type: 'checkbox', name, checked }), labelText)
}

export function labeledValue(label, value) {
  return node('span', {}, node('strong', {}, label), ' ', value)
}

export function form(handler, ...children) {
  const element = node('form', { className: 'stack' }, children)
  element.addEventListener('submit', async event => {
    event.preventDefault()
    const data = new FormData(element)
    const submit = event.submitter
    if (submit) submit.disabled = true
    try {
      await handler(data, element, submit)
    } finally {
      if (submit) submit.disabled = false
    }
  })
  return element
}

export function value(data, name) {
  return String(data.get(name) || '').trim()
}

export const roles = {
  volunteer: { label: 'Volunteer', plural: 'Volunteers', apply: 'Apply to volunteer', detail: 'How would you like to help?' },
  sponsor: { label: 'Sponsor', plural: 'Sponsors', apply: 'Express sponsor interest', detail: 'What kind of sponsorship are you interested in?' },
  speaker: { label: 'Speaker', plural: 'Speakers', apply: 'Submit a session', detail: 'Session abstract' },
}

export function portalUrl(slug, role) {
  const query = new URLSearchParams()
  if (slug) query.set('city', slug)
  if (role) query.set('role', role)
  return '/organize/' + (query.size ? '?' + query : '')
}

export function viewCityUrl(slug) {
  const host = location.hostname
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    return '/city/' + encodeURIComponent(slug) + '/'
  }
  return 'https://' + slug + '.awsday.org/'
}

export function badge(status, role) {
  const allowed = new Set(['approved', 'submitted', 'declined', 'pending', 'shortlisted', 'waitlisted'])
  const safeStatus = allowed.has(status) ? status : 'submitted'
  const label = role === 'volunteer' && safeStatus === 'declined' ? 'Rejected' : safeStatus[0].toUpperCase() + safeStatus.slice(1)
  return node('span', { className: 'badge ' + safeStatus }, label)
}

export function participantImage(raw, workspace) {
  const href = externalUrl(raw)
  const photo = href && new URL(href)
  const slug = workspace.city.slug
  const match = photo && photo.hostname === slug + '.awsday.org' && /^\/photos\/([a-f0-9-]+)\.jpg$/.exec(photo.pathname)
  if (!match) return href
  const query = new URLSearchParams({ slug, id: match[1] })
  if (workspace.archived) query.set('year', workspace.year)
  return '/api/photo?' + query
}

export function externalUrl(raw) {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}
