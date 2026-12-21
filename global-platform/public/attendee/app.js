import { mountAgenda } from './attendee-view.js'
const page = document.getElementById('agenda')
const embedded = !!document.body.dataset.embed
const snapshot = 'awsday:schedule:' + new URL('./', location.href).pathname
function read(key) {
  try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch { return false }
}

if (!embedded && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {})
let current
let pending
let suggestedInstall
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault()
  suggestedInstall = event
})

function show(agenda, offline) {
  document.title = agenda.title + ' · AWS Day'
  document.querySelector('meta[name=theme-color]').content = agenda.color
  const prefix = 'awsday:' + agenda.key + ':'
  const settings = read(prefix + 'settings') || {}
  const ratings = read(prefix + 'ratings') || {}
  const token = read(prefix + 'viewer') || [...crypto.getRandomValues(new Uint8Array(16))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('')
  const nextChange = agenda.sessions.reduce((next, session) => {
    if (!session.startAt) return next
    const start = Date.parse(session.startAt)
    const end = session.endAt ? Date.parse(session.endAt) : start + 1800000
    return Math.min(next, start > Date.now() ? start : Infinity, end > Date.now() ? end : Infinity)
  }, Infinity)
  current = { agenda, offline, nextChange }
  mountAgenda(page, agenda, {
    embedded, offline, settings, ratings, query: new URLSearchParams(location.search),
    save: () => write(prefix + 'settings', settings),
    setOffline: enabled => {
      if (enabled && !('serviceWorker' in navigator)) return false
      return write(snapshot, enabled ? agenda : null)
    },
    install: async () => {
      if (!suggestedInstall) return false
      const event = suggestedInstall
      suggestedInstall = null
      await event.prompt()
      return true
    },
    submit: async (session, rating, reaction) => {
      write(prefix + 'viewer', token)
      const response = await fetch('./feedback', {
        method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: agenda.key, session, token, rating, reaction }),
      })
      if (!response.ok) throw new Error((await response.json()).error || 'Try again later.')
      ratings[session] = { rating, reaction }
      write(prefix + 'ratings', ratings)
    },
  })
}

function unavailable(message) {
  current = null
  const title = document.createElement('h1')
  title.textContent = message
  const back = document.createElement('a')
  back.href = '../'
  back.textContent = 'Back to the event'
  page.replaceChildren(title, back)
}

async function refresh() {
  if (pending) return
  pending = true
  try {
    const result = await fetch('./agenda.json', { cache: 'no-store', credentials: 'omit' })
    if (!result.ok) {
      if ([403, 404, 410].includes(result.status)) write(snapshot, null)
      unavailable('The live schedule is unavailable.')
      return
    }
    const data = await result.json()
    const previous = read(snapshot)
    if (previous) write(snapshot, previous.key === data.key ? data : null)
    if (!current || current.offline || Date.now() >= current.nextChange ||
      JSON.stringify({ ...current.agenda, generatedAt: '' }) !== JSON.stringify({ ...data, generatedAt: '' })) {
      show(data, false)
    }
  } catch {
    const cached = !embedded && read(snapshot)
    if (!navigator.onLine && cached) show(cached, true)
    else unavailable('Reconnect to load this schedule.')
  } finally { pending = false }
}
window.addEventListener('online', refresh)
window.addEventListener('offline', () => { if (current) show(current.agenda, true) })
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
setInterval(() => {
  if (document.hidden) return
  if (navigator.onLine) refresh()
  else if (current && Date.now() >= current.nextChange) show(current.agenda, true)
}, 60000)
refresh()
