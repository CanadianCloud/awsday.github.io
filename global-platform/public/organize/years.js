import { button, checkbox, field, form, labeledValue, link, node, panel, paragraph, portalUrl, roles, value, viewCityUrl } from './dom.js'

export function archiveUrl(slug, year) {
  return viewCityUrl(slug) + 'past-events/' + encodeURIComponent(year) + '/'
}

function newYear(workspace, start) {
  const { year, event } = workspace
  const current = year || String(new Date().getFullYear())
  const nextYear = String(Number(current) + 1)
  const confirmation = node('dialog', { className: 'transfer-dialog panel', 'aria-labelledby': 'year-confirm' })
  const description = paragraph('')
  const cancel = button('Cancel', { autofocus: true, className: 'button quiet', onclick: () => confirmation.close() })
  const confirm = button('Archive and start new year')
  confirmation.append(node('div', { className: 'stack' },
    node('h2', { id: 'year-confirm' }, 'Start a new event year?'),
    description,
    paragraph(event.published
      ? 'Only content visible now will appear on the public archive. Tickets and new applications will close.'
      : 'Your unpublished draft will stay private in the archive.'),
    paragraph('The new year starts with a coming-soon page and empty participant lists. This cannot be undone.'),
    node('div', { className: 'row end' }, cancel, confirm)))
  const setup = form(data => {
    const from = value(data, 'year')
    const to = value(data, 'nextYear')
    description.textContent = '“' + event.title + '” will become a read-only ' + from + ' archive. Your team will keep its responsibilities for ' + to + '.'
    confirm.onclick = async () => {
      confirmation.close()
      const submit = setup.querySelector('[type="submit"]')
      submit.disabled = true
      try {
        await start({ year: from, nextYear: to, copySetup: data.has('copySetup') })
      } finally {
        submit.disabled = false
      }
    }
    confirmation.showModal()
  },
  node('div', { className: 'fields two' },
    field('Year to archive', 'year', { type: 'number', required: true, min: 2000, max: 2098, value: current, readOnly: Boolean(year) }),
    field('New event year', 'nextYear', { type: 'number', required: true, min: Number(current) + 1, max: 2099, value: nextYear })),
  checkbox('Copy event setup into a private draft for the new year', 'copySetup'),
  paragraph('Reuse the description, venue, time zone, room names, manual time slots, section switches and submission questions. Review them before publishing. Dates, private records, participant details and late links stay in the previous edition.', 'helper'),
  node('div', { className: 'row' }, button('Review year change', { type: 'submit', className: 'button secondary' })))
  const archiveInput = setup.elements.namedItem('year')
  const nextInput = setup.elements.namedItem('nextYear')
  archiveInput.addEventListener('input', () => {
    nextInput.min = String(Number(archiveInput.value) + 1)
  })
  return node('section', { className: 'stack' },
    node('h3', {}, 'Archive this event and start a new year'),
    paragraph('Finish signing agreements and ask participants to download their copies first. Applications, private messages, agreements and committee plans remain in the archive for the owner and Master Admin. Any connected GitHub workflow will be disconnected.', 'subtle'),
    setup, confirmation)
}

export function yearsPanel(workspace, start) {
  const { city, archives = [], event } = workspace
  return panel('Event years',
    node('div', { className: 'row spread' },
      node('strong', {}, event?.title || 'Current event'),
      node('span', { className: 'badge' }, workspace.year || 'Current')),
    event ? newYear(workspace, start) : paragraph('Save the event website before archiving this year.', 'subtle'),
    node('section', { className: 'stack line' },
      node('h3', {}, 'Past events'),
      archives.length ? archives.map(({ year, title, published }) => node('article', { className: 'record stack compact' },
        node('strong', {}, year + ' · ' + title),
        node('div', { className: 'row' },
          link('View records', portalUrl(city.slug) + '&year=' + encodeURIComponent(year)),
          published ? link('Public archive', archiveUrl(city.slug, year)) : paragraph('Private archive', 'subtle')),
      )) : paragraph('Your past events will appear here.', 'subtle')))
}

function archivedList(title, entries = [], describe) {
  return !entries.length ? null : node('details', { className: 'editor-options' },
    node('summary', {}, title + ' · ' + entries.length),
    node('div', { className: 'record-list' }, entries.map(entry => node('article', { className: 'record stack compact' }, describe(entry)))))
}

export function archivedEvent(workspace) {
  const { event, city, applications, year } = workspace
  return panel('Event archive',
    node('h3', {}, event.title),
    paragraph([event.startDate, event.endDate, event.timezone, event.venue, event.address].filter(Boolean).join(' · '), 'subtle'),
    event.summary ? paragraph(event.summary, 'multiline') : null,
    event.published ? link('View public archive', archiveUrl(city.slug, year)) : paragraph('This event was archived as a private draft.', 'subtle'),
    node('div', { className: 'stack line' },
      node('h3', {}, 'Saved website content'),
      paragraph('These private records include sections that were hidden on the public site.', 'subtle'),
      event.rsvpUrl ? paragraph(labeledValue('RSVP link', event.rsvpUrl)) : null,
      event.mapUrl ? paragraph(labeledValue('Venue map', event.mapUrl)) : null,
      archivedList('Schedule', event.schedule, entry => [
        node('strong', {}, entry.title),
        paragraph([entry.date, entry.start, entry.end, entry.track, entry.speaker].filter(Boolean).join(' · ')),
      ]),
      archivedList('Speaker profiles', event.speakers, entry => [
        node('strong', {}, entry.name), paragraph(entry.title), paragraph(entry.bio, 'multiline'),
        entry.photoUrl ? paragraph(entry.photoUrl, 'helper') : null,
      ]),
      archivedList('Sponsor listings', event.sponsors, entry => [
        node('strong', {}, entry.name), paragraph([entry.tier, entry.url].filter(Boolean).join(' · ')),
        entry.logoUrl ? paragraph(entry.logoUrl, 'helper') : null,
      ]),
      archivedList('Photos', event.photos, entry => [
        node('strong', {}, entry.alt), entry.caption ? paragraph(entry.caption) : null, paragraph(entry.url, 'helper'),
      ])),
    ...Object.entries(roles).map(([role, { plural }]) => node('div', { className: 'stack compact line' },
      node('h3', {}, plural),
      paragraph('Applications received · ' + applications.filter(record => record.role === role).length, 'subtle'),
      event.roleInfo?.[role]?.instructions ? paragraph(event.roleInfo[role].instructions, 'multiline') : null)))
}
