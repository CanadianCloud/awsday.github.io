import { button, checkbox, field, form, node, paragraph, roles, value } from './dom.js'

const lists = {
  schedule: {
    label: 'Schedule', item: 'session',
    fields: [
      ['Title', 'title', { required: true, maxLength: 180, full: true }],
      ['Date', 'date', { type: 'date' }],
      ['Track or room', 'track', { maxLength: 80 }],
      ['Start time', 'start', { type: 'time', required: true }],
      ['End time', 'end', { type: 'time' }],
      ['Speaker names', 'speaker', { maxLength: 160, full: true }],
    ],
  },
  speakers: {
    label: 'Public speaker profiles', item: 'speaker',
    fields: [
      ['Name', 'name', { required: true, maxLength: 160 }],
      ['Role and organization', 'title', { maxLength: 180 }],
      ['Public photo URL', 'photoUrl', { type: 'url', maxLength: 700, full: true }],
      ['Biography', 'bio', { type: 'textarea', maxLength: 1000, full: true }],
    ],
  },
  sponsors: {
    label: 'Public sponsor listings', item: 'sponsor',
    fields: [
      ['Organization', 'name', { required: true, maxLength: 160 }],
      ['Sponsorship tier', 'tier', { maxLength: 80 }],
      ['Website', 'url', { type: 'url', maxLength: 700 }],
      ['Public logo URL', 'logoUrl', { type: 'url', maxLength: 700 }],
    ],
  },
}

function editList(key, items) {
  const config = lists[key]
  const rows = node('div', { className: 'stack' })
  let index = 0
  function addRow(item = {}, focus = false) {
    const row = node('div', { className: 'edit-row stack' })
    row.dataset.row = String(index)
    const fields = config.fields.map(([label, property, options]) =>
      field(label, key + '.' + index + '.' + property, { ...options, value: item[property] ?? '' }))
    row.append(
      node('div', { className: 'fields two' }, fields),
      node('div', { className: 'row end' }, button('Remove ' + config.item, {
        className: 'button quiet small',
        onclick() {
          const next = row.nextElementSibling?.querySelector('input')
          row.remove()
          const focusTarget = next || addButton
          focusTarget.focus()
        },
      })),
    )
    index += 1
    rows.append(row)
    if (focus) row.querySelector('input')?.focus()
  }
  const addButton = button('Add ' + config.item, { className: 'button secondary small', onclick: () => addRow({}, true) })
  items.forEach(item => addRow(item))
  return node('fieldset', { className: 'stack' }, node('legend', {}, config.label), rows, node('div', { className: 'row' }, addButton))
}

export function eventEditor(city, event, save, scheduleDrafts = []) {
  const settings = event || {}
  const dateFields = node('div', { className: 'fields two' },
    field('Event title', 'title', { value: settings.title ?? 'AWS Community Day ' + city.name, required: true, maxLength: 120, full: true }),
    field('Event description', 'summary', { type: 'textarea', value: settings.summary, maxLength: 2500, full: true }),
    field('Start date', 'startDate', { type: 'date', value: settings.startDate }),
    field('End date', 'endDate', { type: 'date', value: settings.endDate }),
    field('Event timezone', 'timezone', { value: settings.timezone, list: 'timezones', help: 'Use a timezone like America/Vancouver or Europe/London.', maxLength: 80, full: true }),
    field('RSVP link', 'rsvpUrl', { type: 'url', value: settings.rsvpUrl, help: 'Use your event’s Luma or Meetup link.', maxLength: 700, full: true }),
    field('Venue name', 'venue', { value: settings.venue, maxLength: 160 }),
    field('Street address', 'address', { value: settings.address, maxLength: 250 }),
    field('Venue map link', 'mapUrl', { type: 'url', value: settings.mapUrl, maxLength: 700, full: true }),
  )
  const timezones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const timeZoneOptions = node('datalist', { id: 'timezones' }, ['UTC', ...timezones].map(value => node('option', { value })))
  const roleSettings = node('fieldset', { className: 'stack' },
    node('legend', {}, 'Participant portals'),
    paragraph('Instructions and chat links are visible only to approved participants in that role.', 'subtle'),
    Object.entries(roles).map(([role, { plural }]) => node('div', { className: 'edit-row stack compact' },
      node('h3', {}, plural),
      checkbox('Accept applications', role + '.open', settings.applicationOpen?.[role]),
      field('Portal instructions', role + '.instructions', { type: 'textarea', value: settings.roleInfo?.[role]?.instructions, maxLength: 4000 }),
      field('Private chat invite link', role + '.chatUrl', { type: 'url', value: settings.roleInfo?.[role]?.chatUrl, maxLength: 700 }),
    )),
  )

  const eventForm = form(async (data, element, submitter) => {
    const eventUpdate = Object.fromEntries(
      ['title', 'summary', 'startDate', 'endDate', 'timezone', 'venue', 'address', 'mapUrl', 'rsvpUrl']
        .map(key => [key, value(data, key)]),
    )
    const date = eventUpdate.startDate
    if (date && !eventUpdate.timezone) {
      const input = element.elements.namedItem('timezone')
      input.setCustomValidity('Enter the event timezone when you set a date.')
      input.reportValidity()
      return
    }
    if (eventUpdate.endDate && (!date || eventUpdate.endDate < date)) {
      const input = element.elements.namedItem('endDate')
      input.setCustomValidity('Set a start date on or before the end date.')
      input.reportValidity()
      return
    }
    eventUpdate.published = submitter?.value === 'publish' || (settings.published === true && submitter?.value !== 'draft')
    eventUpdate.applicationOpen = Object.fromEntries(Object.keys(roles).map(role => [role, data.has(role + '.open')]))
    eventUpdate.roleInfo = Object.fromEntries(Object.keys(roles).map(role => [role, {
      instructions: value(data, role + '.instructions'),
      chatUrl: value(data, role + '.chatUrl'),
    }]))
    for (const [key, config] of Object.entries(lists)) {
      const indices = new Set([...data.keys()].filter(name => name.startsWith(key + '.')).map(name => name.split('.')[1]))
      eventUpdate[key] = [...indices].map(index => Object.fromEntries(config.fields.map(([, property]) =>
        [property, value(data, key + '.' + index + '.' + property)])))
    }
    await save(eventUpdate)
  },
  dateFields,
  timeZoneOptions,
  editList('schedule', [...(settings.schedule || []), ...scheduleDrafts]),
  editList('speakers', settings.speakers || []),
  editList('sponsors', settings.sponsors || []),
  roleSettings,
  node('div', { className: 'row line' },
    button(settings.published ? 'Update public site' : 'Publish city site', { type: 'submit', value: 'publish' }),
    button(settings.published ? 'Unpublish and save draft' : 'Save draft', { type: 'submit', value: 'draft', className: 'button secondary' }),
  ))
  eventForm.addEventListener('input', event => {
    if (['startDate', 'endDate', 'timezone'].includes(event.target.name)) {
      eventForm.elements.namedItem('endDate').setCustomValidity('')
      eventForm.elements.namedItem('timezone').setCustomValidity('')
    }
  })
  return eventForm
}
