import { agendaCalendar } from './attendee-calendar.js'

function h(tag, props = {}, ...children) {
  const item = document.createElement(tag)
  for (const [key, val] of Object.entries(props)) {
    if (val == null) continue
    if (key.startsWith('on')) item.addEventListener(key.slice(2), val)
    else if (key in item && key !== 'list') item[key] = val
    else item.setAttribute(key, val)
  }
  item.append(...children.flat(Infinity).filter(child => child != null))
  return item
}
const row = (...items) => h('div', { className: 'att-row' }, items)
const text = (label, className = '') => h('p', { className }, label)
const button = (label, onclick, props) => h('button', { type: 'button', onclick, ...props }, label)
const link = (label, href) => h('a', { href, rel: 'noopener noreferrer', target: '_blank' }, label)
const pack = entries => [...new Set(entries.filter(Boolean))].sort()
function select(label, options, selected, change) {
  const input = h('select', { 'aria-label': label, onchange: e => change(e.target.value) },
    options.map(([value, label]) => h('option', { value }, label)))
  input.value = selected
  return input
}
function contrast(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(v => {
    const channel = parseInt(v, 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return .2126 * r + .7152 * g + .0722 * b > .18 ? '#081611' : '#ffffff'
}
function openCalendar(agenda, sessions) {
  const url = URL.createObjectURL(new Blob([agendaCalendar(agenda, sessions)], { type: 'text/calendar' }))
  h('a', { href: url, download: 'awsday-schedule.ics' }).click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function feedback(item, { ratings, submit, offline, query, preview }) {
  const previous = ratings?.[item.id]
  const summary = h('summary', {}, previous ? 'Your rating · ' + previous.rating + ' / 5' : 'Rate session')
  const message = h('p', { role: 'status' })
  const reaction = select('Reaction', [['', 'Add a reaction'], ['useful', 'Useful'], ['inspired', 'Inspired'], ['curious', 'Curious']],
    previous?.reaction || '', () => {})
  const score = select('Rating', [['', 'Score out of 5'], ...[1, 2, 3, 4, 5].map(n => [String(n), n + ' / 5'])],
    String(previous?.rating || ''), () => {})
  const send = button('Save rating', async () => {
    if (!score.value) { message.textContent = 'Choose a score first.'; return }
    send.disabled = true
    try {
      if (preview) { message.textContent = 'Preview only. Ratings are not recorded.'; return }
      await submit(item.id, Number(score.value), reaction.value)
      summary.textContent = 'Your rating · ' + score.value + ' / 5'
      message.textContent = 'Thanks. You can update your rating on this device.'
    } catch (error) {
      message.textContent = error.message || 'Please try again later.'
    } finally { send.disabled = offline }
  }, { disabled: offline })
  return h('details', { className: 'att-feedback', open: query?.get('session') === item.id }, summary,
    text(offline ? 'Reconnect to send feedback.' : 'No sign-in. A random code groups ratings from this browser for this event.'),
    row(score, reaction, send), message)
}

export function mountAgenda(container, agenda, options = {}) {
  const { embedded, preview, offline, settings = {}, query = new URLSearchParams() } = options
  const main = h('div', { className: 'att-shell' + (embedded ? ' att-embed' : '') })
  main.style.setProperty('--att-theme', agenda.color)
  main.style.setProperty('--att-contrast', contrast(agenda.color))
  const now = preview ? Date.parse(agenda.generatedAt) : Date.now()
  const pinned = new Set(settings.favorites || [])
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  let zone = settings.local ? browserZone : agenda.timezone
  const days = pack(agenda.sessions.map(s => s.date))
  const rooms = pack(agenda.sessions.map(s => s.room))
  const validViews = ['list', 'rooms', 'speakers', 'now', 'mine']
  let mode = validViews.includes(query.get('view')) ? query.get('view') : 'list'
  let sessionId = query.get('session')
  let room = agenda.sessions.find(s => s.roomId && s.roomId === query.get('room'))?.room || ''
  let day = ''
  const status = h('p', { className: 'att-status', role: 'status' })
  const body = h('div', { className: 'att-content' })
  const search = h('input', { type: 'search', 'aria-label': 'Search schedule', placeholder: 'Session, track or speaker', oninput: draw })
  const daySelect = select('Event day', [['', 'All event days'], ...days.map(day => [day, day])], '', value => { day = value; draw() })
  const roomSelect = select('Room', [['', 'All rooms'], ...rooms.map(room => [room, room])], room, value => { room = value; draw() })
  const timezone = select('Time zone', [['event', 'Event time · ' + (agenda.timezone || 'Local')], ['local', 'My time · ' + browserZone]],
    settings.local ? 'local' : 'event', key => {
      settings.local = key === 'local'
      zone = settings.local ? browserZone : agenda.timezone
      save()
      draw()
    })
  const tabs = new Map()
  const actions = h('div', { className: 'att-row att-actions' })
  const overview = h('p', { className: 'att-overview', role: 'status' })
  const matches = item => [item.title, item.track, item.room, item.speaker, item.name, item.bio]
    .some(value => value?.toLowerCase().includes(search.value.trim().toLowerCase()))
  function save() {
    if (options.save && !options.save()) status.textContent = 'This browser is blocking saved preferences.'
  }
  function live(item) {
    return !!item.startAt && Date.parse(item.startAt) <= now &&
      now < (item.endAt ? Date.parse(item.endAt) : Date.parse(item.startAt) + 1800000)
  }
  function dayLabel(item) {
    if (!item.startAt || !zone) return item.date
    return new Date(item.startAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone })
  }
  function clock(item) {
    if (!zone || !item.startAt || (item.end && !item.endAt)) return [item.start, item.end].filter(Boolean).join('–')
    const fmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: zone })
    return [item.startAt, item.endAt].filter(Boolean).map(value => fmt.format(new Date(value))).join('–')
  }
  function card(item) {
    const pin = button('', () => {
      if (pinned.has(item.id)) pinned.delete(item.id)
      else pinned.add(item.id)
      settings.favorites = [...pinned]
      save()
      if (mode === 'mine') draw()
      else {
        label()
        tabs.get('mine').textContent = mineLabel()
        status.textContent = pinned.has(item.id) ? 'Added to My schedule.' : 'Removed from My schedule.'
      }
    }, { className: 'att-pin', 'aria-label': 'Save ' + item.title })
    function label() {
      const selected = pinned.has(item.id)
      pin.textContent = selected ? '★ Saved' : '☆ Save'
      pin.setAttribute('aria-pressed', String(selected))
    }
    label()
    const track = item.track && item.track !== item.room && !item.track.endsWith(' · ' + item.room)
      ? item.track : item.track && item.track.endsWith(' · ' + item.room) ? item.track.slice(0, -item.room.length - 3) : ''
    const links = [item.streamUrl ? link('Watch live ↗', item.streamUrl) : null,
      item.recordingUrl ? link('Recording ↗', item.recordingUrl) : null,
      item.startAt ? button('Add to calendar', () => openCalendar(agenda, [item])) : null,
      embedded ? link('Open in app ↗', agenda.url + '?session=' + item.id) : null].filter(Boolean)
    const article = h('article', { className: 'att-card' },
      row(h('strong', { className: 'att-time' }, clock(item)),
        mode === 'rooms' ? text(dayLabel(item)) : item.room ? text(item.room) : null,
        live(item) ? h('span', { className: 'att-live' }, 'On now') : null, embedded ? null : pin),
      h('h3', {}, item.title),
      item.speaker || track ? text([item.speaker, track].filter(Boolean).join(' · ')) : null,
      item.fields.map(field => text(field.label + ' · ' + field.value)),
      links.length ? row(links) : null,
      agenda.feedback && !embedded ? feedback(item, options) : null)
    if (item.color) article.style.setProperty('--att-session', item.color)
    return article
  }

  function mineLabel() { return 'My schedule (' + agenda.sessions.filter(s => pinned.has(s.id)).length + ')' }
  function draw() {
    for (const [view, tab] of tabs) tab.setAttribute('aria-pressed', String(mode === view))
    if (!embedded) tabs.get('mine').textContent = mineLabel()
    daySelect.hidden = mode === 'speakers' || days.length < 2
    roomSelect.hidden = mode === 'speakers' || !rooms.length
    timezone.hidden = mode === 'speakers' || !agenda.timezone || browserZone === agenda.timezone
    actions.replaceChildren()
    if (mode === 'speakers') {
      const people = agenda.speakers.filter(matches)
      overview.textContent = people.length + (people.length === 1 ? ' speaker' : ' speakers')
      body.className = 'att-content att-people'
      body.replaceChildren(...people.map(person => h('article', { className: 'att-card' },
        person.photoUrl ? h('img', { src: person.photoUrl, loading: 'lazy', referrerPolicy: 'no-referrer', alt: '' }) : null,
        h('h3', {}, person.name), text(person.title), text(person.bio))))
      return
    }
    const visible = agenda.sessions.filter(s => (!sessionId || s.id === sessionId) && (!day || day === s.date) &&
      (!room || s.room === room) && (mode !== 'mine' || pinned.has(s.id)) && (mode !== 'now' || live(s)) && matches(s))
    overview.textContent = [visible.length + (visible.length === 1 ? ' session' : ' sessions'), zone, room].filter(Boolean).join(' · ')
    if (sessionId || room || day || search.value) actions.append(button('Clear filters', () => {
      sessionId = null
      daySelect.value = day = roomSelect.value = room = search.value = ''
      draw()
    }))
    if (visible.length && !embedded && !preview) {
      actions.append(button('Print or save PDF', () => window.print()))
      if (visible.some(item => item.startAt)) actions.append(button('Download calendar', () => openCalendar(agenda, visible)))
    }
    const grouped = new Map()
    for (const item of visible) {
      const name = mode === 'rooms' ? item.room || 'General' : dayLabel(item) || 'Event schedule'
      if (!grouped.has(name)) grouped.set(name, [])
      grouped.get(name).push(item)
    }
    body.className = 'att-content' + (mode === 'rooms' ? ' att-rooms' : '')
    body.replaceChildren(...[...grouped].map(([heading, items]) => h('section', {},
      h('h2', {}, heading), items.map(card))))
    if (!visible.length) body.append(text(!agenda.sessions.length ? 'The schedule has not been published yet.' :
      mode === 'mine' ? 'Save sessions in the schedule to see them here.' :
        mode === 'now' ? 'No matching sessions are in progress.' : 'No matching sessions.'))
  }

  for (const [id, label] of [['list', 'Schedule'], ['rooms', 'By room'], ['now', 'On now'], ['mine', 'My schedule'], ['speakers', 'Speakers']]) {
    if ((id === 'speakers' && !agenda.speakers.length) || (id === 'mine' && embedded)) continue
    tabs.set(id, button(label, () => { mode = id; sessionId = null; draw() }))
  }
  if (!tabs.has(mode)) mode = 'list'
  const offlineControl = h('input', { type: 'checkbox', checked: !!settings.offline, onchange: e => {
    const input = e.target
    if (!options.setOffline?.(input.checked)) {
      input.checked = false
      status.textContent = 'Offline storage is unavailable on this browser.'
      return
    }
    settings.offline = input.checked
    save()
    status.textContent = input.checked ? 'Saved on this device. Reconnect for the latest changes.' : 'Offline copy removed.'
  } })
  main.append(h('header', {},
    row(h('strong', {}, 'AWS COMMUNITY DAY'),
      preview ? text('Test app · ' + new Date(now).toLocaleString()) : link(embedded ? 'Open full agenda ↗' : 'Event website ↗', embedded ? './' : '../')),
    h('h1', {}, agenda.title), agenda.venue ? text(agenda.venue) : null,
    offline ? text('Offline · Last updated ' + new Date(agenda.generatedAt).toLocaleString()) : null),
  h('div', { className: 'att-body' },
    h('nav', { className: 'att-row', 'aria-label': 'Agenda views' }, [...tabs.values()]),
    h('div', { className: 'att-row att-filters' }, search, daySelect, roomSelect, timezone),
    !preview && !embedded ? row(h('label', {}, offlineControl, ' Save schedule offline'),
      button('Install app', async () => {
        if (!await options.install()) status.textContent = 'Choose Install app or Add to Home Screen in your browser menu.'
      })) : null,
    status, row(overview, actions), body,
    !preview && !embedded ? row(link('Plain text', './agenda.txt'), link('Subscribe to calendar', './agenda.ics')) : null))
  draw()
  container.replaceChildren(main)
}
