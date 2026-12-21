import { node, panel, paragraph, button, checkbox, field, value, form, link, viewCityUrl } from './dom.js'
import { csv, download } from './downloads.js'
import { mountAgenda } from './attendee-view.js'

const row = (...children) => node('div', { className: 'row' }, children)
const stack = (...children) => node('div', { className: 'stack' }, children)
const helper = text => paragraph(text, 'helper')
const disclosure = (label, ...children) => node('details', { className: 'editor-options' }, node('summary', {}, label), stack(children))
const secondary = (label, onclick) => button(label, { className: 'button secondary', onclick })

async function prepareIcon(file) {
  if (!file?.size) return undefined
  if (file.size > 8000000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG or WebP up to 8 MB.')
  }
  const image = await createImageBitmap(file)
  try {
    const canvas = node('canvas', { width: 512, height: 512 })
    const context = canvas.getContext('2d')
    const size = Math.min(image.width, image.height)
    context.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, 512, 512)
    const data = canvas.toDataURL('image/png').split(',')[1]
    if (data.length > 96000) throw new Error('Choose a simpler logo with fewer colors.')
    return data
  } finally { image.close() }
}

function settingsPanel({ workspace, action, refresh, notify }, request) {
  const { color, feedback, title, customIcon, version } = workspace.attendee
  return disclosure('Branding and anonymous feedback',
    form(data => action(async () => request('configure', {
      version, title: value(data, 'title'), color: value(data, 'color'), feedback: data.has('feedback'),
      icon: data.has('removeIcon') ? '' : await prepareIcon(data.get('icon')),
    }), async () => { await refresh(); notify('Attendee app updated.') }),
    node('div', { className: 'fields two att-icon' },
      field('App name', 'title', { maxLength: 80, value: title, placeholder: workspace.event?.title }),
      field('Theme color', 'color', { type: 'color', value: color })),
    field('App icon', 'icon', { type: 'file', accept: 'image/png,image/jpeg,image/webp',
      help: 'Use a simple logo up to 8 MB. The app crops it to a square. Leave empty to keep the current icon.' }),
    customIcon ? checkbox('Restore the calendar icon', 'removeIcon') : null,
    checkbox('Collect session ratings and reactions', 'feedback', feedback),
    helper('Each browser gets a random code for this event. No account, attendee name or email is required. Attendees can update their scores while feedback is open.'),
    row(button('Save app settings', { type: 'submit' }))))
}

function testPanel({ workspace, action }, request) {
  const output = node('div', { className: 'att-sim' })
  return disclosure('Test app and simulate event time',
    helper('Preview saved content at a chosen time, including scheduled visibility changes. The preview works for drafts. It does not save ratings or personal schedules.'),
    form(data => action(() => request('preview', { at: value(data, 'at') }), agenda => {
      mountAgenda(output, agenda, { preview: true })
    }), field('Test time in ' + (workspace.event?.timezone || 'the event time zone'), 'at', {
      type: 'datetime-local', help: 'Leave blank to use the current time.',
    }), row(button('Run preview', { type: 'submit' }))), output)
}

async function codes(agenda, byRoom, output) {
  const { QRCode, QRErrorCorrectLevel } = await import('./attendee-qr.js')
  const targets = new Map()
  for (const item of agenda.sessions) {
    if (byRoom && !item.roomId) continue
    const suffix = byRoom ? '?room=' + item.roomId : '?session=' + item.id
    targets.set(agenda.url + suffix, {
      title: byRoom ? item.room : item.title,
      detail: byRoom ? 'Room schedule' : [item.date, item.start, item.room].filter(Boolean).join(' · '),
    })
  }
  if (!targets.size) {
    output.replaceChildren(helper(byRoom ? 'No rooms are visible.' : 'Publish a visible schedule first.'))
    return
  }
  const grid = node('div', { className: 'att-codes' })
  const print = button('Print QR codes', { onclick() {
    document.body.classList.add('att-print-codes')
    grid.classList.add('att-print-page')
    const parent = grid.parentElement
    document.body.append(grid)
    try { window.print() } finally {
      document.body.classList.remove('att-print-codes')
      grid.classList.remove('att-print-page')
      parent.append(grid)
    }
  } })
  output.replaceChildren(row(print), grid)
  for (const [url, { title, detail }] of targets) {
    const qr = new QRCode(-1, QRErrorCorrectLevel.M)
    qr.addData(url)
    qr.make()
    const size = qr.getModuleCount()
    const side = (size + 8) * 8
    const canvas = node('canvas', { width: side, height: side, role: 'img', 'aria-label': title + ' QR code' })
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, side, side)
    context.fillStyle = '#000'
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (qr.isDark(y, x)) context.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8)
    }
    grid.append(node('article', { className: 'att-code' }, helper(agenda.title), node('h3', {}, title), paragraph(detail),
      canvas, paragraph(agenda.feedback ? 'Scan to rate' : 'Scan for the schedule'),
      link('Open page', url)))
  }
}

function codePanel({ action }, request) {
  const output = stack()
  const load = byRoom => action(async () => codes(await request('publicAgenda'), byRoom, output))
  return disclosure('Printable QR codes',
    helper('Use these codes on signage and session slides. They open the live public schedule with the session or room selected. Enable feedback in app settings to let attendees rate talks.'),
    row(secondary('Session codes', () => load(false)), secondary('Room codes', () => load(true))), output)
}

function resultsPanel({ workspace, action }, request) {
  const output = node('div', { className: 'att-results stack' })
  async function show() {
    const rows = []
    let after
    do {
      const page = await request('results', { after })
      rows.push(...page.rows)
      after = page.after
    } while (after)
    if (!rows.length) { output.replaceChildren(helper('No session ratings received yet.')); return }
    const list = node('div', { className: 'record-list' })
    const csvButton = secondary('Download ratings CSV', () => download(workspace.city.slug + '-feedback.csv', csv([
      ['Session', 'Session ID', 'Anonymous browser', 'Score', 'Reaction', 'Updated UTC'],
      ...rows.map(r => [r.title, r.session, r.person, r.rating, r.reaction, r.at]),
    ]), 'text/csv;charset=utf-8'))
    function group(key) {
      const groups = new Map()
      for (const item of rows) {
        if (!groups.has(item[key])) groups.set(item[key], [])
        groups.get(item[key]).push(item)
      }
      list.replaceChildren(...[...groups].map(([id, items]) => {
        const average = items.reduce((total, r) => total + r.rating, 0) / items.length
        const title = key === 'person' ? 'Browser ' + id.slice(0, 8) : items[0].title
        return disclosure(title + ' · ' + average.toFixed(1) + ' / 5 · ' + items.length + ' ratings',
          items.map(r => paragraph([key === 'person' ? r.title : 'Browser ' + r.person.slice(0, 8),
            r.rating + ' / 5', r.reaction].filter(Boolean).join(' · '))))
      }))
    }
    output.replaceChildren(row(secondary('By session', () => group('session')),
      secondary('By browser', () => group('person')), csvButton), list)
    group('session')
  }
  return disclosure('Feedback results', helper('Review scores by session or anonymous browser. The latest rating replaces a previous rating from the same browser for that session.'),
    row(secondary('Load feedback', () => action(show))), output)
}

export function attendeePanel(context) {
  const { workspace, api } = context
  const slug = workspace.city.slug
  const base = viewCityUrl(slug) + 'attend/'
  const request = (action, details = {}) => api('attendee', {
    slug, edition: workspace.edition, year: workspace.archived ? workspace.year : undefined, action, ...details,
  })
  const { manage, feedback } = workspace.attendee
  if (workspace.archived) return panel('Attendee feedback · ' + workspace.year, resultsPanel(context, request))
  const embed = '<iframe title="Event schedule" src="' + base + 'embed" width="100%" height="750" loading="lazy"></iframe>'
  return panel('Attendee app',
    paragraph('The app follows the public schedule and speaker visibility settings. Attendees can save talks, use their own time zone and keep a copy for offline use.', 'subtle'),
    row(link('Open attendee app ↗', base, 'button'), node('strong', {}, feedback ? 'Feedback open' : 'Feedback closed')),
    manage ? settingsPanel(context, request) : null,
    manage ? testPanel(context, request) : null,
    codePanel(context, request),
    resultsPanel(context, request),
    disclosure('Share and export the schedule',
      row(link('Embed preview', base + 'embed'), link('JSON', base + 'agenda.json'), link('XML', base + 'agenda.xml'),
        link('Plain text', base + 'agenda.txt'), link('Calendar', base + 'agenda.ics')),
      field('Website embed code', 'embed', { value: embed, type: 'textarea', readOnly: true }),
      helper('Open the attendee app and select Print or save PDF for a paper copy. Append ?view=rooms or ?view=speakers to choose a different starting view.')))
}
