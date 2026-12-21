// Cache the public UI only. Schedule snapshots are kept by explicit opt-in
// in the attendee app, and are never used as fallback for an HTTP response.
const root = new URL(self.registration.scope)
const prefix = 'awsday-app-' + root.pathname + '-'
const version = prefix + 'v1'
const assets = ['', 'app.js', 'attendee.css', 'attendee-view.js', 'attendee-calendar.js']
  .map(name => new URL(name, root).href)
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(assets)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key.startsWith(prefix) && key !== version).map(key => caches.delete(key))))
    .then(() => self.clients.claim()))
})
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  url.search = ''
  if (!assets.includes(url.href)) return
  event.respondWith((async () => {
    const cache = await caches.open(version)
    try {
      const result = await fetch(request)
      if (result.ok && !result.redirected) await cache.put(url.href, result.clone())
      return result
    } catch {
      return await cache.match(url.href) || Response.error()
    }
  })())
})
