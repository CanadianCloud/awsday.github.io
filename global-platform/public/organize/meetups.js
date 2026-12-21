import { button, checkbox, field, form, node, panel, paragraph, value } from './dom.js'

const pair = (...children) => node('div', { className: 'fields two' }, children)
const row = (...children) => node('div', { className: 'row' }, children)
const helper = text => paragraph(text, 'helper')
const recurring = [['once', 'Once'], ['weekly', 'Weekly'], ['fortnightly', 'Every two weeks'], ['monthly', 'Monthly']]

function editor(state, item) {
  const { plan, save } = state
  const timezone = item?.timezone || plan.timezone
  const repeat = field('Repeat', 'repeat', { type: 'select', value: 'once', items: recurring })
  const count = field('Number of meetings', 'count', { type: 'number', min: 2, max: 24, value: 4, required: true })
  count.hidden = true
  count.querySelector('input').disabled = true
  repeat.addEventListener('change', () => {
    count.hidden = repeat.querySelector('select').value === 'once'
    count.querySelector('input').disabled = count.hidden
  })
  const talks = plan.talks.map(talk => {
    const selection = checkbox(talk.title + ' · ' + talk.speaker, 'talks', item?.talks.includes(talk.id))
    selection.querySelector('input').value = talk.id
    return selection
  })
  return form(data => save({
    action: 'save', id: item?.id, title: value(data, 'title'), timezone, start: value(data, 'start'), end: value(data, 'end'),
    venue: value(data, 'venue'), url: value(data, 'url'), notes: value(data, 'notes'), talks: data.getAll('talks'),
    repeat: value(data, 'repeat'), count: Number(data.get('count')), visible: data.has('visible'),
  }, item ? 'Meetup updated.' : 'Meetup dates saved.'),
  field('Meetup title', 'title', { required: true, maxLength: 140, value: item?.title }),
  helper('All times are local to ' + timezone + '.'),
  pair(field('Meetup start', 'start', { type: 'datetime-local', value: item?.start, required: true }),
    field('Meetup end', 'end', { type: 'datetime-local', value: item?.end, required: true })),
  item ? null : [pair(repeat, count), helper('The number includes the first date. Monthly meetings use the last available day for shorter months. Each date can be edited separately.')],
  pair(field('Venue or online platform', 'venue', { maxLength: 180, value: item?.venue }),
    field('Public event or RSVP link', 'url', { type: 'url', placeholder: 'https://…', maxLength: 700, value: item?.url })),
  field('Public notes', 'notes', { type: 'textarea', maxLength: 1000, value: item?.notes }),
  talks.length ? node('fieldset', { className: 'stack compact' },
    node('legend', {}, 'Featured talks'),
    helper('Select up to 12 confirmed sessions. Talks appear when the speakers and schedule sections are visible. Confirm dates with presenters separately.'),
    talks) : helper('When speakers confirm, you can feature their talks on a meetup.'),
  checkbox('Show on the published site when the series is visible', 'visible', item?.visible ?? true),
  row(button(item ? 'Save this meetup' : 'Save meetup dates', { type: 'submit' })))
}

function entry(state, item) {
  const { plan, save, archived } = state
  const sessions = item.talks.map(id => plan.talks.find(talk => talk.id === id)).filter(Boolean)
  const edit = node('details', { className: 'editor-options' }, node('summary', {}, 'Edit this meetup'))
  edit.addEventListener('toggle', () => {
    if (edit.open && !edit.querySelector('form')) edit.append(editor(state, item))
  })
  return node('article', { className: 'record stack compact' },
    node('div', { className: 'row spread' }, node('h3', {}, item.title),
      node('span', { className: 'badge' }, item.visible ? 'Included in series' : 'Hidden')),
    paragraph(item.start.replace('T', ' ') + ' – ' + item.end.replace('T', ' ') + ' · ' + item.timezone),
    item.venue ? paragraph(item.venue) : null,
    item.url ? node('a', { href: item.url, rel: 'noopener noreferrer', target: '_blank' }, 'Open event link ↗') : null,
    item.notes ? paragraph(item.notes, 'multiline') : null,
    sessions.length ? node('ul', {}, sessions.map(talk => node('li', {}, talk.title + ' · ' + talk.speaker))) : null,
    item.talks.length !== sessions.length ? helper('A selected talk is no longer confirmed and will be omitted.') : null,
    archived ? null : [edit, row(button('Delete this meetup', {
      className: 'button quiet small', onclick() {
        if (confirm('Delete this meetup on ' + item.start.slice(0, 10) + '? Other dates will stay in place.')) {
          save({ action: 'delete', id: item.id }, 'Meetup removed.')
        }
      },
    }))])
}

export function meetupsPanel({ workspace, api, action, refresh, notify }) {
  const plan = workspace.meetups
  if (!plan || !workspace.event) return panel('Meetups', helper('Save an event website before scheduling a meetup.'))
  function save(payload, message) {
    return action(() => api('meetups', {
      slug: workspace.city.slug, edition: workspace.edition, version: plan.version, ...payload,
    }), async () => {
      await refresh()
      notify(message)
    })
  }
  const state = { save, plan, archived: workspace.archived }
  const upcoming = plan.items.filter(item => !item.past)
  const previous = plan.items.filter(item => item.past)
  return panel('Meetups',
    paragraph('Plan a recurring user group series alongside this Community Day. Finished dates move automatically to past meetups.', 'subtle'),
    workspace.archived ? helper('This series is archived.') : node('div', { className: 'visibility' },
      node('strong', {}, !plan.enabled ? 'Series hidden' : workspace.event.published ? 'Series visible' : 'Waiting for website publication'),
      button(plan.enabled ? 'Hide series' : 'Show series', {
        className: 'button secondary small',
        onclick: () => save({ action: 'mode', enabled: !plan.enabled }, plan.enabled ? 'Series hidden.' : 'Series enabled.'),
      })),
    workspace.archived ? null : !plan.timezone
      ? helper('Set an event time zone under Event website to add meetings.')
      : node('details', { className: 'editor-options', open: !plan.items.length },
        node('summary', {}, 'Add meetup dates'), editor(state)),
    node('h3', {}, 'Upcoming meetups · ' + upcoming.length),
    upcoming.length ? upcoming.map(item => entry(state, item)) : helper('No upcoming meetings.'),
    previous.length ? node('details', { className: 'editor-options' },
      node('summary', {}, 'Past meetups · ' + previous.length),
      node('div', { className: 'record-list' }, previous.map(item => entry(state, item)))) : null)
}
