// Normal views fit in one response. For large queues, keep the original city
// and year on every request and render only after receiving a coherent view.
export async function readView(request, path) {
  let page = await request(path)
  if (!page?.snapshot || typeof page.fragment !== 'string') return page
  const snapshot = page.snapshot
  const prefix = path + (path.includes('?') ? '&' : '?') + 'snapshot=' + encodeURIComponent(snapshot)
  const fragments = [page.fragment]
  let offset = 0
  while (page.next !== null) {
    if (!Number.isSafeInteger(page.next) || page.next <= offset) throw new Error('Refresh to load this view.')
    offset = page.next
    page = await request(prefix + '&offset=' + offset)
    if (page?.snapshot !== snapshot || typeof page.fragment !== 'string') throw new Error('Refresh to load this view.')
    fragments.push(page.fragment)
  }
  return JSON.parse(fragments.join(''))
}
