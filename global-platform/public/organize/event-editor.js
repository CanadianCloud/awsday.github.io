import { button, checkbox, externalUrl, field, form, node, paragraph, roles, value } from './dom.js'

const sectionLabels = {
  summary: 'description', dates: 'event dates', rsvp: 'RSVP button', venue: 'venue and map',
  schedule: 'schedule', speakers: 'speaker profiles', sponsors: 'sponsor listings', photos: 'photo carousel',
}

function visibility(key, settings) {
  const role = roles[key]
  const section = settings.sections?.[key] || {}
  const enabled = section.enabled !== false && (!role || settings.applicationOpen?.[key] === true)
  const control = checkbox(role ? 'Accept ' + role.label.toLowerCase() + ' applications' : 'Show ' + sectionLabels[key],
    role ? key + '.open' : 'sections.' + key + '.enabled', enabled)
  const timing = node('div', { className: 'fields two' },
    field(role ? 'Open from' : 'Show from', 'sections.' + key + '.from', { type: 'datetime-local', value: section.from }),
    field(role ? 'Close at' : 'Hide at', 'sections.' + key + '.until', { type: 'datetime-local', value: section.until }),
  )
  const [from, until] = timing.querySelectorAll('input')
  const summary = node('summary')
  const details = node('details', { className: 'window' }, summary, timing,
    paragraph('Times use the event time zone. Leave either date blank for no limit.', 'helper'))
  const on = control.querySelector('input')
  function update() {
    const range = [from.value && 'From ' + from.value.replace('T', ' '), until.value && 'Until ' + until.value.replace('T', ' ')]
      .filter(Boolean).join(' · ')
    summary.textContent = range ? (on.checked ? range : 'Paused · ' + range) : 'Set dates'
    until.setCustomValidity(from.value && until.value && from.value >= until.value ? 'Choose an end time after the start.' : '')
  }
  for (const input of [on, from, until]) input.addEventListener('input', update)
  details.addEventListener('invalid', () => { details.open = true }, true)
  update()
  return node('div', { className: 'visibility' }, control, details)
}

function readSection(data, key) {
  return {
    enabled: data.has(roles[key] ? key + '.open' : 'sections.' + key + '.enabled'),
    from: value(data, 'sections.' + key + '.from'),
    until: value(data, 'sections.' + key + '.until'),
  }
}

function portalFields(settings, role) {
  return node('div', { className: 'stack compact' },
    visibility(role, settings),
    field('Portal instructions', role + '.instructions', { type: 'textarea', value: settings.roleInfo?.[role]?.instructions, maxLength: 4000 }),
    field('Private chat invite link', role + '.chatUrl', { type: 'url', value: settings.roleInfo?.[role]?.chatUrl, maxLength: 700 }),
  )
}

function readPortal(data, role) {
  return { instructions: value(data, role + '.instructions'), chatUrl: value(data, role + '.chatUrl') }
}

export function portalEditor(settings, role, save) {
  const info = roles[role]
  const fieldset = form(async data => {
    const section = readSection(data, role)
    await save({ role, roleInfo: readPortal(data, role), open: section.enabled, section })
  },
  paragraph(settings.timezone ? 'Application dates use ' + settings.timezone + '.' : 'A website editor must set the event time zone before you can schedule applications.', 'subtle'),
  paragraph('Only approved ' + info.plural.toLowerCase() + ' can see the instructions and chat link.', 'helper'),
  portalFields(settings, role),
  node('div', { className: 'row' }, button('Save ' + info.label.toLowerCase() + ' settings', { type: 'submit', className: 'button secondary' })))
  return node('details', { className: 'editor-options' },
    node('summary', {}, info.label + ' applications and portal settings'),
    fieldset)
}

const lists = {
  schedule: {
    label: 'Schedule', item: 'session',
    fields: [
      ['Title', 'title', { required: true, maxLength: 180, full: true }],
      ['Date', 'date', { type: 'date' }],
      ['Track or room', 'track', { maxLength: 80 }],
      ['Start time', 'start', { type: 'time', required: true }],
      ['End time', 'end', { type: 'time' }],
      ['Speaker names', 'speaker', { maxLength: 4000, full: true }],
      ['Live stream', 'streamUrl', { type: 'url', maxLength: 700 }],
      ['Recording', 'recordingUrl', { type: 'url', maxLength: 700 }],
      ['Session color', 'color', { type: 'color' }],
    ],
  },
  speakers: {
    label: 'Public speaker profiles', item: 'speaker', imageKey: 'photoUrl', uploadLabel: 'Upload speaker photo',
    fields: [
      ['Name', 'name', { required: true, maxLength: 160 }],
      ['Role and organization', 'title', { maxLength: 180 }],
      ['Public photo URL', 'photoUrl', { type: 'url', maxLength: 700, full: true }],
      ['Biography', 'bio', { type: 'textarea', maxLength: 1000, full: true }],
    ],
  },
  sponsors: {
    label: 'Public sponsor listings', item: 'sponsor', imageKey: 'logoUrl', uploadLabel: 'Upload sponsor logo',
    fields: [
      ['Organization', 'name', { required: true, maxLength: 160 }],
      ['Sponsorship tier', 'tier', { maxLength: 80 }],
      ['Website', 'url', { type: 'url', maxLength: 700 }],
      ['Public logo URL', 'logoUrl', { type: 'url', maxLength: 700 }],
    ],
  },
  photos: {
    label: 'Photo carousel', item: 'photo', imageKey: 'url', uploadLabel: 'Upload photo',
    fields: [
      ['Photo URL', 'url', { type: 'url', required: true, maxLength: 700, full: true, placeholder: 'https://…' }],
      ['Image description for screen readers', 'alt', { required: true, maxLength: 180, full: true }],
      ['Caption (optional)', 'caption', { maxLength: 280, full: true }],
    ],
  },
}

async function jpegData(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 24 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG or WebP file up to 24 MB.')
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('Unable to read this image. Try another file.')
  })
  try {
    const canvas = document.createElement('canvas')
    for (const size of [1920, 1536, 1280, 960, 720, 540]) {
      const scale = Math.min(1, size / Math.max(image.width, image.height))
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const context = canvas.getContext('2d')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', .84)
      if (data.startsWith('data:image/jpeg;base64,') && data.length < 346000) return data
    }
    throw new Error('This photo is too large to upload. Try a smaller image.')
  } finally {
    image.close()
  }
}

export function profileImage(label, name, value, media) {
  const row = node('div', { className: 'edit-row stack compact' },
    field(label + ' URL', name, { value, type: 'url', maxLength: 700, placeholder: 'https://…' }))
  row.append(photoPreview(row, media, { uploadLabel: 'Upload ' + label.toLowerCase() }))
  return row
}

function photoPreview(row, { slug, upload }, { imageKey, uploadLabel }) {
  const url = row.querySelector(imageKey ? 'input[name$=".' + imageKey + '"]' : 'input[type="url"]')
  const image = node('img', { className: 'photo-preview', alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', hidden: true })
  const warning = node('p', { className: 'helper', role: 'status' })
  image.addEventListener('error', () => {
    image.hidden = true
    warning.textContent = 'Preview unavailable. Check that the URL opens a public image.'
  })
  function preview() {
    const link = externalUrl(url.value)
    image.hidden = true
    warning.textContent = ''
    if (!link) {
      image.removeAttribute('src')
      return
    }
    const src = new URL(link)
    const match = /^\/photos\/([a-f0-9-]+)\.jpg$/i.exec(src.pathname)
    image.hidden = false
    image.src = match && src.hostname === slug + '.awsday.org'
      ? '/api/photo?' + new URLSearchParams({ slug, id: match[1] })
      : link
  }
  const picker = field(uploadLabel, url.name + '.file', {
    type: 'file', accept: 'image/jpeg,image/png,image/webp',
    help: 'Choose a JPEG, PNG or WebP up to 24 MB, or paste an image URL. Uploads are resized and saved as JPEGs on white.',
  })
  const input = picker.querySelector('input')
  input.addEventListener('change', async () => {
    const file = input.files[0]
    if (!file) return
    input.disabled = true
    url.readOnly = true
    row.setAttribute('aria-busy', 'true')
    const form = url.form
    const toggleSaving = () => {
      const pending = form.querySelector('.edit-row[aria-busy="true"]') != null
      for (const control of form.querySelectorAll('button[type="submit"]')) control.disabled = pending
    }
    toggleSaving()
    warning.textContent = 'Preparing photo…'
    try {
      const data = await jpegData(file)
      warning.textContent = 'Uploading photo…'
      const result = await upload(data)
      url.value = result.url
      preview()
    } catch (error) {
      warning.textContent = error.message || 'Upload failed. Choose another photo.'
    } finally {
      row.removeAttribute('aria-busy')
      input.value = ''
      input.disabled = false
      url.readOnly = false
      toggleSaving()
    }
  })
  url.addEventListener('change', preview)
  preview()
  return node('div', { className: 'preview-frame stack compact' }, image, picker, warning)
}

function editList(key, items, settings, media) {
  const config = lists[key]
  const rows = node('div', { className: 'stack' })
  const status = node('span', { className: 'helper', 'aria-live': 'polite' })
  function updateOrder() {
    const count = rows.children.length
    status.textContent = count + ' ' + config.item + (count === 1 ? '' : 's')
    addButton.disabled = count >= (key === 'photos' ? 40 : key === 'sponsors' ? 80 : 1000)
    for (const [i, row] of Array.from(rows.children).entries()) {
      row.querySelector('.row-index').textContent = String(i + 1).padStart(2, '0')
      row.querySelector('.earlier').disabled = i === 0
      row.querySelector('.later').disabled = i === count - 1
    }
    rows.dispatchEvent(new Event('input', { bubbles: true }))
  }
  let index = 0
  function addRow(item = {}, focus = false) {
    const row = node('div', { className: 'edit-row stack' })
    row.dataset.row = String(index)
    const fields = config.fields.map(([label, property, options]) =>
      field(label, key + '.' + index + '.' + property, { ...options, value: item[property] || (options.type === 'color' ? '#104633' : '') }))
    if (key === 'schedule') fields.push(node('input', { type: 'hidden', name: key + '.' + index + '.id', value: item.id || '' }))
    function move(direction) {
      const neighbor = direction === 'earlier' ? row.previousElementSibling : row.nextElementSibling
      if (!neighbor) return
      if (direction === 'earlier') neighbor.before(row)
      else neighbor.after(row)
      updateOrder()
      const target = row.querySelector('.' + direction)
      if (target.disabled) row.querySelector('input').focus()
      else target.focus()
    }
    row.append(
      node('div', { className: 'row spread' },
        node('strong', { className: 'row-index' }),
        node('div', { className: 'row' },
          button('Move up', { className: 'button quiet small earlier', onclick: () => move('earlier') }),
          button('Move down', { className: 'button quiet small later', onclick: () => move('later') }))),
      node('div', { className: 'fields two' }, fields),
      node('div', { className: 'row end' }, button('Remove ' + config.item, {
        className: 'button quiet small',
        onclick() {
          const next = row.nextElementSibling?.querySelector('input')
          row.remove()
          updateOrder()
          const focusTarget = next || addButton
          focusTarget.focus()
        },
      })),
    )
    if (config.imageKey) {
      const preview = photoPreview(row, media, config)
      const inputs = row.querySelector('.fields')
      if (key === 'photos') inputs.before(preview)
      else inputs.after(preview)
    }
    index += 1
    rows.append(row)
    if (focus) {
      updateOrder()
      row.querySelector('input')?.focus()
    }
  }
  const addButton = button('Add ' + config.item, { className: 'button secondary small', onclick: () => addRow({}, true) })
  items.forEach(item => addRow(item))
  updateOrder()
  return node('fieldset', { className: 'stack', id: 'edit-' + key },
    node('legend', {}, config.label), visibility(key, settings),
    key === 'photos' ? paragraph('Add up to 40 images. Save your changes to set the order on the site.', 'helper') : null,
    rows, node('div', { className: 'row' }, addButton, status))
}

export function eventEditor(city, event, save, allowedRoles, upload) {
  const settings = event || {}
  const media = { slug: city.slug, upload }
  const basics = node('fieldset', { className: 'stack', id: 'edit-overview' },
    node('legend', {}, 'Event details'),
    field('Event title', 'title', { value: settings.title ?? 'AWS Community Day ' + city.name, required: true, maxLength: 120, full: true }),
    field('Event timezone', 'timezone', { value: settings.timezone, list: 'timezones', help: 'All scheduled changes follow this time zone, for example America/Vancouver or Europe/London.', maxLength: 80, full: true }),
    visibility('summary', settings),
    field('Event description', 'summary', { type: 'textarea', value: settings.summary, maxLength: 2500, full: true }),
    visibility('dates', settings),
    node('div', { className: 'fields two' },
      field('Start date', 'startDate', { type: 'date', value: settings.startDate }),
      field('End date', 'endDate', { type: 'date', value: settings.endDate })),
  )
  const logistics = node('fieldset', { className: 'stack', id: 'edit-logistics' },
    node('legend', {}, 'Tickets and location'),
    visibility('rsvp', settings),
    field('RSVP link', 'rsvpUrl', { type: 'url', value: settings.rsvpUrl, help: 'Paste your Community Day registration page. RSVPs and tickets stay on Luma, Meetup, Eventbrite, Humanitix or another supported platform.', maxLength: 700, full: true }),
    visibility('venue', settings),
    node('div', { className: 'fields two' },
      field('Venue name', 'venue', { value: settings.venue, maxLength: 160 }),
      field('Street address', 'address', { value: settings.address, maxLength: 250 })),
    field('Venue map link', 'mapUrl', { type: 'url', value: settings.mapUrl, maxLength: 700, full: true }),
  )
  const timezones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const timeZoneOptions = node('datalist', { id: 'timezones' }, ['UTC', ...timezones].map(value => node('option', { value })))
  const roleSettings = allowedRoles.length ? node('fieldset', { className: 'stack', id: 'edit-portals' },
    node('legend', {}, 'Participant portals'),
    paragraph('Closing applications also removes the public sign-up link. Approved participants keep their private instructions and chat links.', 'subtle'),
    allowedRoles.map(role => node('div', { className: 'edit-row stack compact' },
      node('h3', {}, roles[role].plural),
      portalFields(settings, role),
    )),
  ) : null

  const eventForm = form(async (data, element, submitter) => {
    if (element.querySelector('.edit-row[aria-busy="true"]')) return
    const eventUpdate = Object.fromEntries(
      ['title', 'summary', 'startDate', 'endDate', 'timezone', 'venue', 'address', 'mapUrl', 'rsvpUrl']
        .map(key => [key, value(data, key)]),
    )
    const date = eventUpdate.startDate
    eventUpdate.sections = Object.fromEntries([...Object.keys(sectionLabels), ...allowedRoles]
      .map(key => [key, readSection(data, key)]))
    const scheduled = Object.values(eventUpdate.sections).some(section => section.from || section.until)
    if ((date || scheduled) && !eventUpdate.timezone) {
      const input = element.elements.namedItem('timezone')
      input.setCustomValidity('Enter an event time zone for dates and scheduled changes.')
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
    eventUpdate.applicationOpen = Object.fromEntries(allowedRoles.map(role => [role, data.has(role + '.open')]))
    eventUpdate.roleInfo = Object.fromEntries(allowedRoles.map(role => [role, readPortal(data, role)]))
    for (const [key, config] of Object.entries(lists)) {
      const indices = new Set([...data.keys()].filter(name => name.startsWith(key + '.')).map(name => name.split('.')[1]))
      const fields = key === 'schedule' ? [...config.fields, ['', 'id']] : config.fields
      eventUpdate[key] = [...indices].map(index => Object.fromEntries(fields.map(([, property]) =>
        [property, value(data, key + '.' + index + '.' + property)])))
    }
    if (settings.published && !eventUpdate.published &&
      !window.confirm('Unpublish this event and close public applications? Your edits will be saved as a draft.')) return
    await save(eventUpdate)
  },
  paragraph('Turn on each section when it is ready. Set dates to show or hide it automatically. A hidden section keeps your edits.', 'subtle'),
  node('nav', { className: 'section-links', 'aria-label': 'Jump to a website section' },
    [['overview', 'Event'], ['logistics', 'Tickets and venue'], ['schedule', 'Schedule'], ['speakers', 'Speakers'],
      ['sponsors', 'Sponsors'], ['photos', 'Photos'], ...(roleSettings ? [['portals', 'Applications']] : [])]
      .map(([key, name]) => node('a', { href: '#edit-' + key }, name))),
  basics,
  timeZoneOptions,
  logistics,
  paragraph('Confirmed talks, speaker profiles and approved sponsor listings update automatically from their portals. Use these lists for additional entries such as breaks and keynotes. Visibility settings apply to both.', 'helper'),
  editList('schedule', settings.schedule || [], settings),
  editList('speakers', settings.speakers || [], settings, media),
  editList('sponsors', settings.sponsors || [], settings, media),
  editList('photos', settings.photos || [], settings, media),
  roleSettings,
  node('div', { className: 'row publish-actions' },
    button(settings.published ? 'Update public site' : 'Publish city site', { type: 'submit', value: 'publish' }),
    button(settings.published ? 'Unpublish and save draft' : 'Save draft', { type: 'submit', value: 'draft', className: 'button ' + (settings.published ? 'quiet' : 'secondary') }),
  ))
  eventForm.classList.add('website-form')
  eventForm.addEventListener('input', event => {
    if (['startDate', 'endDate', 'timezone'].includes(event.target.name) || event.target.type === 'datetime-local') {
      eventForm.elements.namedItem('endDate').setCustomValidity('')
      eventForm.elements.namedItem('timezone').setCustomValidity('')
    }
  })
  return eventForm
}
