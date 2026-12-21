import { button, checkbox, externalUrl, field, form, link, node, panel, paragraph, portalUrl, value } from './dom.js'

const stack = (...content) => node('div', { className: 'stack' }, content)
const row = (...content) => node('div', { className: 'row' }, content)
const quiet = (label, onclick) => button(label, { className: 'button small quiet', onclick })
const hint = message => paragraph(message, 'subtle')
const submit = label => row(button(label, { type: 'submit' }))
const directory = '/organize/?directory=1'
const profileLink = id => directory + '&id=' + encodeURIComponent(id)

function profileEditor(profile, save) {
  const copies = stack()
  let counter = 0
  function addTranslation(copy = {}) {
    const suffix = String(counter++)
    const holder = node('fieldset', { className: 'stack compact' },
      node('legend', {}, 'Biography'),
      field('Language', 'language' + suffix, { required: true, maxLength: 60, value: copy.language, placeholder: 'English' }),
      field('Tagline', 'title' + suffix, { maxLength: 180, value: copy.title }),
      field('Biography', 'bio' + suffix, { type: 'textarea', maxLength: 1500, value: copy.bio, required: true }),
      row(quiet('Remove biography', () => {
        if (copies.children.length > 1) holder.remove()
        else holder.querySelector('input').focus()
      })))
    copies.append(holder)
    return holder
  }
  for (const item of profile?.translations || [{}]) addTranslation(item)
  const editor = form(values => {
    const translations = []
    for (let i = 0; i < counter; i++) {
      if (values.has('language' + i)) translations.push({
        language: value(values, 'language' + i), title: value(values, 'title' + i), bio: value(values, 'bio' + i),
      })
    }
    const published = values.has('published')
    return save({
      action: 'profile', version: profile?.version, name: value(values, 'name'), translations,
      photoUrl: value(values, 'photoUrl'), url: value(values, 'url'), published, consent: published,
    }, published ? 'Your public speaker profile is live.' : 'Profile saved privately.')
  },
  field('Public speaker name', 'name', { value: profile?.name, required: true, maxLength: 160 }),
  field('Public photo URL', 'photoUrl', { value: profile?.photoUrl, type: 'url', placeholder: 'https://…', maxLength: 700 }),
  field('Website', 'url', { value: profile?.url, type: 'url', placeholder: 'https://…', maxLength: 700 }),
  copies,
  row(quiet('Add language', () => addTranslation().querySelector('input').focus())),
  checkbox('I agree to publish this name, photo, website and all biographies in the public speaker directory.', 'published', profile?.published),
  hint('Leave this unchecked to keep the profile private. Changes here do not edit the speaker information you provided for individual events.'),
  submit('Save profile'))
  return panel('Directory profile',
    profile?.published ? row(link('View public profile', profileLink(profile.id)), quiet('Unpublish profile', () =>
      save({ action: 'unpublish', version: profile.version }, 'Your profile has been removed from the directory.'))) : hint('Your profile is private.'),
    editor)
}

function calendar(subscription, save) {
  const url = subscription && new URL('/api/sessions.ics?key=' + encodeURIComponent(subscription.key), location.origin).href
  return node('details', { className: 'editor-options' }, node('summary', {}, 'Personal speaker calendar'),
    stack(hint('Subscribe in your calendar app for confirmed sessions with a time slot. Updates appear when your app refreshes the feed.'),
      url ? [
        paragraph('Keep this address private. Anyone with it can read your confirmed schedule, including sessions that have not yet been announced.', 'helper'),
        field('Private calendar address', 'calendarUrl', { readOnly: true, value: url, onclick: e => e.target.select() }),
        row(link('Download calendar', url, 'button small secondary'),
          quiet('Replace link', () => {
            if (confirm('Replace your subscription address? Existing subscriptions will stop updating.')) {
              save({ action: 'subscribe', version: subscription.version }, 'Calendar link replaced.', true)
            }
          }),
          quiet('Revoke access', () => {
            if (confirm('Stop future updates for this link? Previously downloaded events may remain in calendar apps.')) {
              save({ action: 'revoke', version: subscription.version }, 'Calendar access revoked.', true)
            }
          })),
      ] : row(quiet('Create subscription link', () => save({ action: 'subscribe' }, 'Private calendar link created.', true)))))
}

function sessionList(data, save) {
  return panel('Current sessions', calendar(data.subscription, save),
    data.sessions.length ? data.sessions.map(session => {
      const { city, event, slot, status, confirmed, slug, title, track, details, co } = session
      const statusText = confirmed ? 'Confirmed' : status[0].toUpperCase() + status.slice(1)
      return node('article', { className: 'record stack compact' },
        row(node('span', { className: 'badge' }, statusText), node('span', {}, city + (co ? ' · Co-speaker' : ''))),
        node('h3', {}, title), hint(event),
        slot ? paragraph([slot.date, slot.start + '–' + slot.end, slot.timezone, slot.room].filter(Boolean).join(' · ')) : null,
        row(link('Open speaker portal', portalUrl(slug, 'speaker')),
          quiet('Copy to library', () => save({ action: 'talk', title, track, details }, 'A copy has been added to your talk library.'))))
    }) : hint('Your submitted talks and accepted co-speaker invitations will appear here.'))
}

function talkEditor(save, item = {}) {
  return form(data => save({ action: 'talk', id: item.id, version: item.version, title: value(data, 'title'),
    track: value(data, 'track'), details: value(data, 'details') }, 'Talk saved to your library.'),
  field('Session title', 'title', { maxLength: 180, required: true, value: item.title }),
  field('Track or topic', 'track', { maxLength: 80, value: item.track }),
  field('Session abstract', 'details', { type: 'textarea', required: true, maxLength: 3500, value: item.details }),
  submit('Save talk'))
}

function talkList(talks, save) {
  return panel('Talk library',
    hint('Reuse these private talks in open calls for speakers. Updates here leave existing submissions unchanged.'),
    node('details', { className: 'editor-options' }, node('summary', {}, 'Add a talk'), talkEditor(save)),
    talks.map(item => node('details', { className: 'editor-options' }, node('summary', {}, item.title),
      stack(talkEditor(save, item), row(
        quiet('Duplicate', () => save({ action: 'talk', title: 'Copy of ' + item.title.slice(0, 172), track: item.track, details: item.details }, 'Talk copied.')),
        quiet('Delete talk', () => {
          if (confirm('Delete this private copy from your library?')) save({ action: 'deleteTalk', id: item.id, version: item.version }, 'Talk removed.')
        }))))))
}

function discovery(open) {
  return panel('Open calls for speakers', open.length
    ? open.map(item => node('article', { className: 'record stack compact' },
      node('h3', {}, item.title), hint([item.name, item.country, item.startDate].filter(Boolean).join(' · ')),
      row(link('Submit a session', portalUrl(item.slug, 'speaker'), 'button secondary small'))))
    : hint('There are no open calls for speakers right now.'))
}

function loading(api, path, render) {
  const body = node('div', { className: 'speaker-library stack' })
  async function reload(...args) {
    try {
      const data = await api(path)
      body.replaceChildren(render(data, reload, ...args))
    } catch (error) {
      body.replaceChildren(panel('Unable to load', paragraph(error.message), row(quiet('Try again', () => reload()))))
    }
  }
  body.append(hint('Loading…'))
  reload()
  return body
}

export function libraryPanel({ api, action, notify }) {
  let active = 'Sessions'
  return loading(api, 'library', (data, reload, openCalendar) => {
    const save = (body, message, calendar) => action(() => api('library', body), async () => {
      await reload(calendar)
      notify(message)
    })
    const controls = node('div', { className: 'row', role: 'group', 'aria-label': 'Speaker dashboard' })
    const views = {
      Sessions: sessionList(data, save),
      'Talk library': talkList(data.talks, save),
      'Find events': discovery(data.open),
      'My profile': profileEditor(data.profile, save),
    }
    if (openCalendar) views.Sessions.querySelector('details').open = true
    function select(title) {
      active = title
      for (const [key, section] of Object.entries(views)) section.hidden = key !== title
      for (const child of controls.children) child.setAttribute('aria-pressed', String(child.textContent === title))
    }
    for (const title of Object.keys(views)) controls.append(quiet(title, () => select(title)))
    select(active)
    return stack(controls, ...Object.values(views), row(link('Browse the speaker directory', directory)))
  })
}

function speakerCard(profile) {
  const url = externalUrl(profile.url)
  const photo = externalUrl(profile.photoUrl)
  const bio = node('div', { className: 'stack compact' })
  const picker = field('Language for ' + profile.name, 'language', {
    type: 'select', value: '0', items: profile.translations.map((entry, i) => [String(i), entry.language]),
  })
  function change(index) {
    const item = profile.translations[index]
    bio.replaceChildren(node('strong', {}, item.title), paragraph(item.bio, 'multiline'))
  }
  change(0)
  picker.addEventListener('change', event => change(event.target.value))
  return node('article', { className: 'record stack' },
    row(photo ? node('img', { className: 'library-avatar', src: photo, alt: '', referrerPolicy: 'no-referrer', loading: 'lazy' }) : null,
      node('h3', {}, profile.name)),
    profile.translations.length > 1 ? picker : hint(profile.translations[0].language), bio,
    row(link('Profile link', profileLink(profile.id)), url ? node('a', { href: url, rel: 'noopener noreferrer', target: '_blank' }, 'Website ↗') : null))
}

export function directoryPanel({ api }) {
  const id = new URL(location.href).searchParams.get('id')
  return loading(api, id ? 'directory?id=' + encodeURIComponent(id) : 'directory', data => {
    const navigation = row(link('Speaker dashboard', '/organize/?library=1'), id ? link('All speakers', directory) : null)
    if (id) return panel('Speaker profile', speakerCard(data), navigation)
    const output = node('div', { className: 'library-results' })
    const search = field('Find speakers by name, language or topic', 'search', { type: 'search' })
    function list(term) {
      output.replaceChildren(...data.filter(item => [item.name, ...item.translations.flatMap(t => [t.language, t.title, t.bio])]
        .some(value => value.toLowerCase().includes(term))).map(speakerCard))
      if (!output.children.length) output.append(hint(data.length ? 'No matching profiles.' : 'No public profiles yet.'))
    }
    search.addEventListener('input', e => list(e.target.value.trim().toLowerCase()))
    list('')
    return panel('Speaker directory', navigation, search, output)
  })
}
