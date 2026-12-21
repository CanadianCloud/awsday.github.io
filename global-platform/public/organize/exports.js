import { node, button, paragraph, form, checkbox } from './dom.js'
import { csv, download, downloadZip } from './downloads.js'

// Keep the archive explicit. It does not include pending co-speaker identities,
// file links, reviewer notes, private agreements or IP addresses.
export function programFiles(workspace) {
  const records = workspace.applications.filter(item => item.role === 'speaker' && !item.spam)
  const event = workspace.event || {}
  const plans = workspace.evaluations?.plans || []
  const files = [
    { name: 'event.csv', data: csv([
      ['Event', 'City', 'Year', 'Time zone', 'Start', 'End', 'Venue', 'Published'],
      [event.title, workspace.city.name, workspace.year, event.timezone, event.startDate, event.endDate, event.venue, event.published],
    ]) },
    { name: 'proposals.csv', data: csv([
      ['Title', 'Abstract', 'Track', 'Speaker', 'Accepted co-speakers', 'Submitted UTC', 'Status', 'Response', 'Date', 'Start', 'End', 'Room', 'Mean rating', 'Ratings'],
      ...records.map(item => [
        item.title, item.details, item.track, item.profile?.name || item.name,
        (item.coSpeakers || []).filter(person => person.acceptedAt && !person.declinedAt).map(person => person.name).join(', '),
        item.createdAt, item.status, item.withdrawnAt ? 'Withdrawn' : item.confirmedAt ? 'Confirmed' : '',
        item.slot?.date, item.slot?.start, item.slot?.end, item.slot?.room, item.averageRating, item.ratingCount,
      ]),
    ]) },
    { name: 'evaluations.csv', data: csv([
      ['Plan', 'Method', 'Session', 'Speaker', 'Assigned', 'Votes', 'Points', 'Mean'],
      ...plans.flatMap(plan => (plan.results?.ranking || []).map(item =>
        [plan.title, plan.mode, item.title, item.speaker, item.assigned, item.count, item.points, item.mean])),
    ]) },
  ]
  return files
}

export function exportsPanel({ workspace, api, refresh, action, notify }) {
  const settings = workspace.exports
  const slug = workspace.city.slug
  const name = [slug, workspace.year, 'program.zip'].filter(Boolean).join('-')
  return node('details', { className: 'editor-options' },
    node('summary', {}, 'Speaker data exports' + (settings?.enabled ? ' · Email on' : '')),
    node('div', { className: 'stack' },
      paragraph('Download event information, proposals, time slots and evaluation totals as CSV files. Keep these private. Spam, personal review notes and file links are excluded.', 'helper'),
      node('div', { className: 'row' },
        button('Download program ZIP', { className: 'button secondary', onclick: () => downloadZip(name, programFiles(workspace)) }),
        button('Proposals CSV', { className: 'button secondary', onclick: () =>
          download(slug + '-proposals.csv', programFiles(workspace)[1].data, 'text/csv;charset=utf-8') })),
      settings && !workspace.archived ? form(data => action(() => api('exports', {
        slug, edition: workspace.edition, action: 'configure', version: settings.version,
        enabled: !settings.enabled, consent: data.has('consent'),
      }), async result => {
        await refresh()
        notify(result.enabled ? 'Automatic program emails enabled.' : 'Automatic program emails stopped.')
      }),
      node('h3', {}, 'Email program changes'),
      paragraph('Each submission, decision or speaker update sends a CSV for that proposal to ' + settings.recipient +
        '. It includes names and schedule details. The attachment omits abstracts, contact addresses, private notes and presentation links.', 'helper'),
      paragraph('A new year or ownership transfer ends automatic exports. Delivery appears in the speaker email log.', 'helper'),
      !settings.enabled ? checkbox('I confirm my verified inbox is suitable for private speaker data.', 'consent') : null,
      node('div', { className: 'row' }, button(settings.enabled ? 'Stop automatic exports' : 'Enable automatic exports', { type: 'submit' }))) : null))
}
