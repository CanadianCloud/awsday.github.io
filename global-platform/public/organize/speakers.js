import { button, checkbox, externalUrl, field, form, node, paragraph, participantImage, value } from './dom.js'

const group = (...children) => node('div', { className: 'stack compact' }, children)
const pair = (...children) => node('div', { className: 'fields two' }, children)
const row = (...children) => node('div', { className: 'row' }, children)
const helper = text => paragraph(text, 'helper')
const submit = label => button(label, { type: 'submit' })
const anchor = record => 'proposal-' + record.id.replace('#', '-')

function invitation(record) {
  if (record.status !== 'approved') return ''
  if (record.withdrawnAt) return 'Withdrawn'
  return record.confirmedAt ? 'Confirmed' : 'Awaiting confirmation'
}

function sessionStatus(record, event) {
  const slot = record.slot
  return group(
    row(node('span', { className: 'badge ' + (record.confirmedAt ? 'approved' : record.withdrawnAt ? 'declined' : 'pending') },
      invitation(record)),
      slot ? paragraph([slot.date, slot.start + '–' + slot.end, event?.timezone, slot.room].filter(Boolean).join(' · ')) : null),
    !slot && !record.withdrawnAt ? helper('The committee has yet to set a time and room.') : null,
  )
}

function materialsLink(label, url) {
  const href = externalUrl(url)
  return href ? node('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label + ' ↗') : null
}

function speakerDetails(record, workspace) {
  const { profile, materials } = record
  if (!profile) return null
  return node('details', { className: 'editor-options' },
    node('summary', {}, 'Speaker profile and materials'),
    group(
      node('p', {}, node('strong', {}, [profile.name, profile.title].filter(Boolean).join(' · '))),
      paragraph(profile.bio, 'multiline'),
      profile.photoUrl ? node('img', { className: 'photo-preview', alt: profile.name, loading: 'lazy',
        referrerPolicy: 'no-referrer', src: participantImage(profile.photoUrl, workspace) }) : null,
      row(materialsLink('Slides', materials?.slidesUrl), materialsLink('Demo', materials?.demoUrl)),
      materials?.needs ? group(node('strong', {}, 'Presentation requirements'), paragraph(materials.needs, 'multiline')) : null,
      helper('Slides, demos and presentation requirements are private to the speaker and the speaker committee.'),
    ))
}

function confirmationForm({ record, save, imageField }) {
  const { profile, materials, confirmedAt } = record
  const consent = checkbox('I will present this session and agree to publish my profile, session title, track and assigned time and room.', 'consent', Boolean(confirmedAt))
  consent.querySelector('input').required = true
  const editor = form(data => save({
    action: 'confirmSpeaker',
    name: value(data, 'name'), title: value(data, 'title'), bio: value(data, 'bio'),
    photoUrl: value(data, 'photoUrl'), consent: data.has('consent'),
    slidesUrl: value(data, 'slidesUrl'), demoUrl: value(data, 'demoUrl'), needs: value(data, 'needs'),
  }, confirmedAt ? 'Speaker profile and materials updated.' : 'Session confirmed. The organizers can now see your response.'),
  helper('Your profile will appear automatically when the organizers show speakers. Your talk will appear when the agenda is visible and you have a time slot.'),
  pair(
    field('Public speaker name', 'name', { value: profile?.name || record.name, required: true, maxLength: 160 }),
    field('Role and organization', 'title', { value: profile?.title, maxLength: 180 }),
  ),
  field('Public biography', 'bio', { type: 'textarea', value: profile?.bio, required: true, maxLength: 1000 }),
  imageField('Speaker photo', 'photoUrl', profile?.photoUrl || ''),
  node('fieldset', { className: 'stack compact' },
    node('legend', {}, 'Private presentation materials'),
    helper('Optional. Only you and the speaker committee can see these. Give the committee permission to open any links you add.'),
    pair(
      field('Slides link', 'slidesUrl', { type: 'url', placeholder: 'https://…', value: materials?.slidesUrl, maxLength: 700 }),
      field('Demo link', 'demoUrl', { type: 'url', placeholder: 'https://…', value: materials?.demoUrl, maxLength: 700 }),
    ),
    field('Presentation requirements', 'needs', {
      type: 'textarea', value: materials?.needs, maxLength: 1600, placeholder: 'Equipment, stage setup or accessibility requests',
    }),
  ),
  consent,
  row(submit(confirmedAt ? 'Save speaker details' : 'Confirm session')))
  const withdraw = form(async () => {
    if (window.confirm('Withdraw “' + record.title + '”? This removes your session from the public agenda and releases its time slot.')) {
      await save({ action: 'withdrawSpeaker', confirm: true }, 'Session withdrawn. The time slot has been released.')
    }
  }, row(button(confirmedAt ? 'Withdraw session' : 'Decline invitation', { type: 'submit', className: 'button quiet small' })))
  return group(
    node('details', { className: 'editor-options', open: !confirmedAt && !record.withdrawnAt },
      node('summary', {}, confirmedAt ? 'Edit profile and presentation materials' : 'Confirm your session'),
      editor,
    ),
    record.withdrawnAt ? helper('If you can attend after all, confirm here and ask the committee for a new slot.') : withdraw,
  )
}

function scheduleForm({ record, workspace, save }) {
  const { slot } = record
  const event = workspace.event
  const date = event?.startDate
  const clear = slot ? button('Release slot', {
    className: 'button quiet',
    async onclick(e) {
      if (!window.confirm('Release this room and time? This removes the session from the agenda.')) return
      const control = e.currentTarget
      control.disabled = true
      try {
        await save({ action: 'clearSpeakerSlot' }, 'Time slot released.')
      } finally {
        control.disabled = false
      }
    },
  }) : null
  return group(
    node('strong', {}, 'Session time and room'),
    helper('Reserve a slot before or after confirmation. A confirmed session appears automatically when the agenda is visible.'),
    form(data => save({
      action: 'scheduleSpeaker', date: value(data, 'date'), room: value(data, 'room'),
      streamUrl: value(data, 'streamUrl'), recordingUrl: value(data, 'recordingUrl'), color: value(data, 'color'),
      start: value(data, 'start'), end: value(data, 'end'),
    }, 'Time slot saved. The speaker can see it in their portal.'),
    pair(
      field('Session date', 'date', {
        type: 'date', value: slot?.date || date, required: true, min: date, max: event?.endDate || date,
      }),
      field('Room', 'room', { value: slot?.room, required: true, maxLength: 80 }),
      field('Start time', 'start', { type: 'time', value: slot?.start, required: true }),
      field('End time', 'end', { type: 'time', value: slot?.end, required: true }),
      field('Live stream', 'streamUrl', { type: 'url', maxLength: 700, value: slot?.streamUrl }),
      field('Recording', 'recordingUrl', { type: 'url', maxLength: 700, value: slot?.recordingUrl }),
      field('Session color', 'color', { type: 'color', value: slot?.color || '#104633' }),
    ),
    helper(event?.timezone ? 'Times use ' + event.timezone + '.' : 'Set the event date and time zone in Event website before booking a slot.'),
    row(submit('Save time slot'), clear)),
  )
}

function ratingSummary(record) {
  if (!record.ratingCount) return 'No ratings'
  return record.averageRating.toFixed(2) + ' / 5 · ' + record.ratingCount + (record.ratingCount === 1 ? ' rating' : ' ratings')
}

function ratingForm(record, save) {
  return form(data => save({
    action: 'rateSpeaker', rating: Number(value(data, 'rating')), comment: value(data, 'comment'),
  }, 'Your rating was saved.'),
  field('Your rating', 'rating', {
    type: 'select', required: true, value: record.myRating?.rating ?? '',
    items: [['', 'Choose a rating'], ...[5, 4, 3, 2, 1, 0].map(n => [String(n), n + ' / 5'])],
    help: 'One vote per reviewer. Your vote counts toward the proposal average. The shared committee score is separate.',
  }),
  field('Your personal review notes', 'comment', {
    type: 'textarea', maxLength: 800, value: record.myRating?.comment, help: 'Visible only to you.',
  }),
  row(submit('Save my rating')))
}

export function speakerPanel(options) {
  const { record, workspace, manager, save, archived, email } = options
  const approved = record.status === 'approved'
  if (!manager) {
    if (!approved) return null
    return group(sessionStatus(record, workspace.event), archived ? speakerDetails(record, workspace) : confirmationForm(options))
  }
  const own = record.email === email
  return node('div', { className: 'line stack compact', id: anchor(record), tabIndex: -1 },
    own ? helper('A different committee member must review and schedule your proposal.')
      : node('details', { className: 'editor-options' },
        node('summary', {}, 'Independent reviews · ' + ratingSummary(record)),
        archived ? record.myRating ? paragraph('Your rating was ' + record.myRating.rating + ' / 5. ' + record.myRating.comment, 'multiline') : null
          : ratingForm(record, save)),
    approved ? sessionStatus(record, workspace.event) : null,
    speakerDetails(record, workspace),
    approved && !own && !archived && !record.withdrawnAt ? scheduleForm(options) : null,
  )
}

// Quote every CSV cell and neutralize formula prefixes before opening the file
// in a spreadsheet. Private materials and reviewer comments are never exported.
function cell(input) {
  const raw = String(input ?? '').replace(/[\r\n\t]/g, ' ')
  const safe = /^\s*[=+@\-＝＋＠－]/u.test(raw) ? "'" + raw : raw
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function proposalCsv(records) {
  return [
    ['Session', 'Proposed track', 'Speaker', 'Decision', 'Mean rating', 'Ratings', 'Committee score', 'Response', 'Date', 'Start', 'End', 'Room'],
    ...records.map(item => [
      item.title, item.track, item.profile?.name || item.name, item.status, item.averageRating?.toFixed(2), item.ratingCount,
      item.score, invitation(item), item.slot?.date, item.slot?.start, item.slot?.end, item.slot?.room,
    ]),
  ].map(fields => fields.map(cell).join(',')).join('\r\n')
}

function download(records, city) {
  const url = URL.createObjectURL(new Blob(['\ufeff', proposalCsv(records)], { type: 'text/csv;charset=utf-8' }))
  const anchor = node('a', { href: url, download: city.slug + '-proposals.csv' })
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function readAbstract(record, saveFor) {
  const dialog = node('dialog', { className: 'panel transfer-dialog', 'aria-label': 'Review an abstract' },
    group(node('h3', {}, record.title),
      record.track ? paragraph(record.track, 'subtle') : null,
      paragraph(record.details, 'multiline'),
      ratingForm(record, async (payload, message) => {
        dialog.close()
        await saveFor(record, payload, message)
      }),
      row(button('Close', { className: 'button quiet', onclick: () => dialog.close() }))))
  dialog.addEventListener('close', () => dialog.remove())
  document.body.append(dialog)
  dialog.showModal()
}

export function speakerTools({ workspace, records, saveFor, archived, email }) {
  if (!records.length) return null
  const ranked = [...records].sort((a, b) => (b.averageRating ?? -1) - (a.averageRating ?? -1)
    || (b.ratingCount || 0) - (a.ratingCount || 0) || a.title.localeCompare(b.title))
  const pending = records.find(r => r.email !== email && !r.myRating && ['submitted', 'shortlisted'].includes(r.status))
  const confirmed = records.filter(r => r.confirmedAt && r.status === 'approved')
  const approved = records.filter(r => r.status === 'approved')
  const index = node('ol', { className: 'city-list' })
  const filter = field('Find a session, speaker or track', 'sessionFilter', { type: 'search' })
  function list(query) {
    const matches = ranked.filter(r => [r.name, r.title, r.track, r.profile?.name, r.slot?.room]
      .some(value => value?.toLowerCase().includes(query)))
    index.replaceChildren(...matches.map(r => node('li', { className: 'editor-options stack compact' },
      node('p', {}, node('strong', {}, r.title)),
      paragraph([r.profile?.name || r.name, r.track, r.status, invitation(r), r.slot?.room].filter(Boolean).join(' · '), 'subtle'),
      row(helper(ratingSummary(r)), r.email === email ? helper('Your proposal') : button('Open proposal', {
        className: 'button small secondary', onclick() {
          const target = document.getElementById(anchor(r))
          if (target?.closest('article')?.hidden) target.dispatchEvent(new Event('reveal-proposal', { bubbles: true }))
          target?.focus({ preventScroll: true })
          target?.closest('article')?.scrollIntoView({ block: 'start' })
        },
      })),
    )))
    if (!matches.length) index.append(node('li', {}, 'No matching proposals.'))
  }
  filter.addEventListener('input', e => list(e.target.value.trim().toLowerCase()))
  list('')
  return group(
    node('div', { className: 'visibility' },
      node('strong', {}, records.length + ' submitted · ' + approved.length + ' approved · ' + confirmed.length + ' confirmed'),
      helper(confirmed.filter(r => r.slot).length + ' confirmed talks scheduled')),
    pending && !archived && saveFor ? group(
      row(button('Review next abstract', { className: 'button secondary', onclick: () => readAbstract(pending, saveFor) })),
      helper('Read an unrated abstract without displaying the speaker profile or other ratings. Authors may identify themselves in their text.'),
    ) : null,
    node('details', { className: 'editor-options' },
      node('summary', {}, 'Rankings and CSV export'),
      group(helper('Ordered by average independent rating, then by number of reviews. The export includes all proposals.'),
        row(button('Download proposals CSV', { className: 'button quiet', onclick: () => download(ranked, workspace.city) })),
        filter, index)),
  )
}
