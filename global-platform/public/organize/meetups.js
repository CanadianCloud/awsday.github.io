import { button, field, form, node, panel, paragraph, value } from './dom.js'

const helper = message => paragraph(message, 'helper')
const link = (label, url) => node('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, label + ' ↗')
const small = (label, onclick) => button(label, { className: 'button secondary small', onclick })
const row = (...children) => node('div', { className: 'row spread' }, children)

function connect(plan, save) {
  return form(data => save({
    action: 'connect', url: value(data, 'url'), label: value(data, 'label'), filter: value(data, 'filter'),
  }, 'Source added. Check its status and upcoming events below.'),
  field('Calendar or organizer URL', 'url', {
    type: 'url', maxLength: 700, required: true, value: plan.suggestedUrl, placeholder: 'https://luma.com/awsvan',
    help: 'Use a public Luma calendar, Meetup group or Eventbrite organizer page. Keep personal calendar links and API keys private.',
  }),
  node('details', { className: 'editor-options' },
    node('summary', {}, 'Link label and title filter'),
    field('Link label', 'label', { maxLength: 80, placeholder: 'Vancouver AWS User Group' }),
    field('Only include titles containing', 'filter', {
      maxLength: 80, placeholder: 'AWS', help: 'Optional for mixed calendars. This filters imported events, not the original organizer page.',
    })),
  row(button('Add source', { type: 'submit' }), helper(plan.enabled
    ? 'New sources appear on your city page immediately.' : 'Review the results before showing them on your city page.')))
}

function sourceView(source, save, clock) {
  const { id, label, provider, linkOnly, failed, successAt } = source
  const status = failed ? 'Refresh failed' : linkOnly ? 'Link only' : 'Connected'
  const message = failed
    ? (provider === 'Eventbrite' ? 'Ask the AWS Day administrator to check the Eventbrite connection.' : 'Check the public calendar link or retry later.') +
      (successAt ? ' The last successful listings stay visible for up to 24 hours.' : ' Only the source link is available.')
    : linkOnly && provider === 'Eventbrite'
      ? 'Visitors can open the organizer page. Automatic listings require an Eventbrite connection from the AWS Day administrator.'
      : linkOnly ? 'Visitors can open the organizer page. This site does not provide automatic listings here.' : ''
  return node('article', { className: 'record stack compact' },
    row(node('strong', {}, link(label || provider, source.url)),
      node('span', { className: 'badge' + (failed || linkOnly ? ' pending' : '') }, status)),
    helper(source.url),
    source.filter && !linkOnly ? helper('Title contains “' + source.filter + '”') : null,
    message ? paragraph(message) : null,
    successAt ? helper('Last updated ' + clock.format(successAt)) : null,
    source.truncated ? helper('This calendar is large. Only the earliest events appear. The source link shows the full calendar.') : null,
    node('div', { className: 'row' },
      !linkOnly || provider === 'Eventbrite' ? small('Refresh now', () => save({ action: 'refresh', id }, 'Calendar checked.')) : null,
      button('Remove source', { className: 'button quiet small', onclick() {
        if (confirm('Remove this link and its listings from AWS Day? Events on ' + provider + ' will stay unchanged.')) {
          save({ action: 'remove', id }, 'Source removed.')
        }
      } })))
}

export function meetupsPanel({ workspace, api, action, refresh, notify }) {
  const plan = workspace.meetups
  const old = plan?.legacy?.length ? node('details', { className: 'editor-options' },
    node('summary', {}, 'Previously entered dates · ' + plan.legacy.length),
    helper('These records are read-only and do not appear on the community calendar.'),
    node('ul', {}, plan.legacy.map(item => node('li', {}, item.start.replace('T', ' ') + ' · ',
      item.url ? link(item.title, item.url) : item.title)))) : null
  if (!plan || workspace.archived) return panel('Community events',
    helper('Manage calendars in the current workspace. Archived Community Days keep their original program.'), old)
  const clock = new Intl.DateTimeFormat('en', {
    timeZone: plan.timezone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
  function save(payload, message) {
    return action(() => api('meetups', {
      slug: workspace.city.slug, edition: workspace.edition, version: plan.version, ...payload,
    }), async () => {
      await refresh()
      notify(message)
    })
  }
  const live = plan.enabled
  const count = plan.sources.length
  const add = count < 6 ? connect(plan, save) : null
  const visible = plan.items.filter(item => !item.hidden)
  return panel('Community events',
    paragraph('Publish events on your usual platform. Your city page can list them all year, and visitors RSVP on the original site.', 'subtle'),
    count ? node('div', { className: 'visibility' },
      node('strong', {}, live ? 'Visible on your city page' : 'Hidden from visitors'),
      small(live ? 'Hide community events' : 'Show on city page', () => save({ action: 'mode', enabled: !live },
        live ? 'Community events hidden.' : 'Community events are now visible.'))) : null,
    count ? helper('This setting also applies while the next Community Day is being planned. Calendars carry over to the next year.') : null,
    count ? node('div', { className: 'record-list' }, plan.sources.map(source => sourceView(source, save, clock))) : null,
    count && add ? node('details', { className: 'editor-options' }, node('summary', {}, 'Add another source'), add) : add,
    node('details', { className: 'editor-options' },
      node('summary', {}, 'Which sites can I connect?'),
      node('ul', {},
        node('li', {}, 'Luma and Meetup calendars refresh about once an hour. You can also paste a public Luma calendar subscription link.'),
        node('li', {}, 'Eventbrite shows an organizer link until the AWS Day administrator connects the authorized account.'),
        node('li', {}, 'Humanitix, Ticket Tailor, Partiful, AWS User Groups, Bevy, pretix, Zeffy, Peatix, connpass and Doorkeeper support links only.')),
      helper('For the annual event, paste its individual registration URL in Event website under RSVP link.')),
    count ? node('h3', {}, 'Upcoming events · ' + visible.length + ' selected') : null,
    count && !plan.items.length ? helper('No upcoming events to show. Visitors can still open your connected pages when this section is visible.') : null,
    plan.items.length ? node('div', { className: 'record-list' }, plan.items.map(item =>
      node('article', { className: 'record stack compact' },
        row(node('strong', {}, link(item.title, item.url)), item.hidden ? node('span', { className: 'badge pending' }, 'Hidden') : null),
        row(helper((item.allDay ? item.allDay + ' · All day' : clock.format(item.startAt)) + ' · ' + item.provider),
          small(item.hidden ? 'Include event' : 'Hide event', () => save({ action: 'visibility', id: item.id, hidden: !item.hidden },
            item.hidden ? 'Event included.' : 'Event hidden.')))))) : null,
    old)
}
