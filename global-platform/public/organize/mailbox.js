import { button, checkbox, field, form, node, paragraph, roles, value } from './dom.js'
import { conversation } from './conversation.js'
import { download } from './downloads.js'

const stack = (...items) => node('div', { className: 'stack compact' }, items)
const row = (...items) => node('div', { className: 'row mail-tools' }, items)
const spread = (...items) => node('div', { className: 'row spread' }, items)
const helper = text => paragraph(text, 'helper')
const title = text => node('h3', {}, text)
const small = (text, onclick, style = 'quiet') => button(text, { className: 'button small ' + style, onclick })
const submit = (text, options = {}) => button(text, { type: 'submit', ...options })
const fold = (label, ...children) => node('details', { className: 'editor-options' },
  node('summary', {}, label), stack(children))
const asText = values => Array.isArray(values) ? values.join(', ') : values
const size = bytes => bytes < 1024 ? bytes + ' B' : Math.ceil(bytes / 1024) + ' KB'
const timestamp = at => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const recipientList = text => [...new Set(text.toLowerCase().split(/[,;\s]+/).filter(Boolean))]
const folders = {
  inbox: 'Inbox', portal: 'Portal', sent: 'Sent', drafts: 'Drafts',
  scheduled: 'Scheduled', outbox: 'Outbox', archive: 'Archive', trash: 'Trash',
}
const statuses = {
  awaiting: 'Needs reply', replied: 'Replied', sent: 'Sent', draft: 'Draft',
  scheduled: 'Scheduled', sending: 'Sending', failed: 'Failed', partial: 'Partly sent',
}
const emptyText = {
  inbox: 'Incoming emails for this event will appear here.',
  portal: 'Private conversations you manage for this event will appear here.',
  sent: 'Emails the committee sends appear here, one conversation per address.',
  drafts: 'Choose Save draft while composing an email to continue it later.',
  scheduled: 'Choose a future time when composing an email to schedule it.',
  outbox: 'Check the progress of individual and group emails here.',
  archive: 'Archive a conversation to keep it out of the inbox.',
  trash: 'Messages moved to Trash can be restored here.',
}

function icon(name) {
  const paths = {
    mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
    write: 'M15 5l4 4 M4 20l5-1L21 7l-4-4L5 15z',
    clip: 'M8 13l7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2 M8 13a1.4 1.4 0 0 0 2 2l7-7',
    back: 'M10 5l-7 7 7 7 M3 12h18',
    refresh: 'M20 9a8 8 0 1 0-1 8 M20 3v6h-6',
  }
  const create = name => document.createElementNS('http://www.w3.org/2000/svg', name)
  const svg = create('svg')
  for (const [attr, value] of Object.entries({
    class: 'mail-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': 1.8, 'aria-hidden': true,
  })) svg.setAttribute(attr, value)
  const path = create('path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}

function statusBadge(status) {
  const style = ['failed', 'partial'].includes(status) ? 'declined' :
    ['awaiting', 'scheduled', 'sending'].includes(status) ? 'pending' : ''
  return node('span', { className: 'badge ' + style }, statuses[status] || status)
}

function deliveryText({ total, sent = 0, failed = 0, unknown = 0, pending = 0, sending = 0 }) {
  if (total === 0) return 'No eligible recipients. Check the selected email groups before sending again.'
  return [sent + (total ? ' of ' + total : '') + ' sent', failed && failed + ' failed',
    unknown && unknown + ' unconfirmed', sending && sending + ' in progress', pending && pending + ' pending'].filter(Boolean).join(' · ')
}

function listEntry(item, onclick) {
  const contact = asText(item.contact) || (item.role && roles[item.role]?.plural) || 'No recipients'
  const at = item.scheduledAt && item.status === 'scheduled' ? item.scheduledAt : item.updatedAt
  const day = new Date(at)
  const date = day.toDateString() === new Date().toDateString()
    ? day.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return button([
    node('span', { className: 'mail-initial', 'aria-hidden': 'true' }, contact[0].toUpperCase()),
    node('span', { className: 'mail-summary' },
      node('span', { className: 'mail-main' },
        node('strong', {}, item.name || contact),
        node('time', { className: 'helper', dateTime: at, title: timestamp(at) }, date),
        node('span', { className: 'mail-subject' }, item.subject || '(No subject)'),
        item.hasAttachments ? node('span', { 'aria-label': 'Has attachments' }, icon('clip')) : node('span')),
      item.preview ? node('span', { className: 'mail-excerpt' }, item.kind === 'portal' ? contact : item.preview) : null,
      node('span', { className: 'mail-tags' },
        item.unread ? node('strong', { className: 'helper' }, 'Unread') : null,
        statusBadge(item.status),
        item.role ? node('span', { className: 'helper' }, roles[item.role]?.label) : null,
        item.count > 1 ? node('span', { className: 'helper' }, item.count + ' messages') : null,
        item.assignedTo ? node('span', { className: 'helper' }, 'Assigned to ' + item.assignedTo) : null,
        item.status === 'scheduled' && item.scheduledAt
          ? node('span', { className: 'helper' }, timestamp(item.scheduledAt)) : null)),
  ], { className: 'mail-entry' + (item.unread ? ' unread' : ''), onclick })
}

function recipients(draft, contacts) {
  const to = field('Email addresses', 'to', {
    type: 'textarea', rows: 2, value: asText(draft.to) || '', readOnly: !!draft.replyTo,
    placeholder: 'name@example.org', help: draft.replyTo ? '' : 'Separate addresses with commas. Each recipient gets a separate email.',
  })
  if (draft.replyTo) return to
  const input = to.querySelector('textarea')
  const search = field('Search by name or email', 'find', { type: 'search' })
  const filter = search.querySelector('input')
  const list = node('div', { className: 'mail-contact-list' })
  const selected = helper('')
  const picker = fold('Select event contacts', search, selected, list)
  // Large events may have thousands of applicants. Build only the matching
  // controls while the picker is open. The text field owns the selection.
  function update() {
    if (!picker.open) return
    const addresses = new Set(recipientList(input.value))
    const term = filter.value.trim().toLowerCase()
    const matching = contacts.filter(c => [c.name, c.email, ...c.roles].join(' ').toLowerCase().includes(term))
    selected.textContent = (matching.length > 50 ? 'Showing the first 50 of ' + matching.length + ' matches. ' :
      matching.length ? '' : 'No matching contacts. ') + addresses.size + (addresses.size === 1 ? ' address' : ' addresses') + ' entered'
    list.replaceChildren(...matching.slice(0, 50).map(contact => {
      const description = contact.roles.map(key =>
        roles[key].label + (contact.approvedRoles.includes(key) ? ' (approved)' : '')).join(', ')
      const label = [contact.name !== contact.email && contact.name, contact.email, description].filter(Boolean).join(' · ')
      const option = checkbox(label, 'contact', addresses.has(contact.email))
      option.querySelector('input').addEventListener('change', event => {
        if (event.target.checked) addresses.add(contact.email)
        else addresses.delete(contact.email)
        input.value = [...addresses].join(', ')
        selected.textContent = addresses.size + (addresses.size === 1 ? ' address' : ' addresses') + ' entered'
      })
      return option
    }))
  }
  input.addEventListener('input', update)
  filter.addEventListener('input', update)
  picker.addEventListener('toggle', update)
  const groups = Object.entries(roles).map(([key, role]) => {
    const chosen = checkbox(role.plural, 'roles', draft.roles?.includes(key))
    chosen.querySelector('input').value = key
    return chosen
  })
  return stack(to, contacts.length ? picker : null,
    node('fieldset', { className: 'stack compact' }, node('legend', {}, 'Email groups'),
      row(groups), helper('Each group includes participants approved at send time. We send one copy per email address.')))
}

function attachmentPicker(files, dirty) {
  const chooser = field('Attach files', 'files', {
    type: 'file', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.txt,.csv,.docx,.xlsx,.pptx',
    help: 'Up to 5 files and 2 MB total. PDF, PNG, JPEG, plain text, CSV or Office documents.',
  })
  const input = chooser.querySelector('input')
  const error = node('p', { role: 'alert', className: 'helper', hidden: true })
  const list = stack()
  function draw() {
    list.hidden = !files.length
    list.replaceChildren(...files.map((file, i) => spread(
      paragraph(file.name + ' · ' + size(file.size), 'mail-attachment'),
      small('Remove', () => { files.splice(i, 1); dirty(); draw() }))))
  }
  input.addEventListener('change', () => {
    const additions = [...input.files]
    const all = files.concat(additions)
    input.value = ''
    let problem = ''
    if (all.length > 5 || all.reduce((total, file) => total + file.size, 0) > 2 * 1024 * 1024) {
      problem = 'Nothing was added. Select up to 5 files totalling 2 MB or less.'
    } else if (additions.some(file => !file.size || !/\.(pdf|png|jpe?g|txt|csv|docx|xlsx|pptx)$/i.test(file.name))) {
      problem = 'Nothing was added. Choose non-empty files in one of the supported formats.'
    } else files.push(...additions)
    error.hidden = !problem
    error.textContent = problem
    draw()
  })
  draw()
  return stack(chooser, error, list)
}

function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('Could not read ' + file.name))
    reader.readAsDataURL(file)
  })
}

function composer({ draft = {}, settings, save, cancel, discard, audiences = [], announce, portalFirst }) {
  const files = [...(draft.attachments || [])]
  const subject = field('Subject', 'subject', { value: draft.subject || '', required: true, maxLength: 160 })
  const message = field('Message', 'body', {
    type: 'textarea', rows: 9, maxLength: 20000, value: draft.body || '', required: true,
  })
  const templates = field('Use a template', 'template', {
    type: 'select', items: [['', 'Choose a template'], ...settings.templates.map(t => [t.id, t.name])],
  })
  const menu = templates.querySelector('select')
  menu.addEventListener('change', () => {
    const template = settings.templates.find(t => t.id === menu.value)
    menu.value = ''
    if (!template) return
    const subjectLine = subject.querySelector('input')
    const body = message.querySelector('textarea')
    if ((body.value || (!draft.replyTo && subjectLine.value)) && !confirm('Replace the current text with this template?')) return
    if (!draft.replyTo && template.subject) subjectLine.value = template.subject
    body.value = template.body
    body.focus()
  })
  const send = submit('Send email', { name: 'intent', value: 'send' })
  const timing = field('Send time', 'timing', {
    type: 'select', value: 'now', items: [['now', 'Send now'], ['later', 'Schedule for later']],
  })
  const schedule = field('Send on', 'scheduledAt', {
    type: 'datetime-local', help: 'Your local time (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ').',
  })
  const time = schedule.querySelector('input')
  schedule.hidden = time.disabled = true
  timing.querySelector('select').addEventListener('change', event => {
    const later = event.target.value === 'later'
    send.textContent = later ? 'Schedule email' : 'Send email'
    schedule.hidden = time.disabled = !later
    time.required = later
  })
  let requestId = crypto.randomUUID()
  function dirty() {
    editor.dataset.unsaved = 'true'
    requestId = crypto.randomUUID()
  }
  // Mount only the fields for the selected delivery method. Both modes use
  // the same subject and message, but never share recipients or attachments.
  const delivery = audiences.length ? field('Delivery', 'delivery', {
    type: 'select', value: portalFirst ? 'portal' : 'email',
    items: [
      ...(save ? [['email', 'Email only']] : []),
      ['portal', 'Portal announcement only'], ['both', 'Email and portal announcement'],
    ],
  }) : null
  const method = delivery?.querySelector('select')
  const editor = form((data, _, control) => {
    if (method && method.value !== 'email') {
      return announce({ role: value(data, 'role'), subject: value(data, 'subject'),
        body: value(data, 'body'), email: method.value === 'both' }, editor)
    }
    const action = control?.value === 'draft' ? 'draft' : value(data, 'timing') === 'later' ? 'schedule' : 'send'
    const to = recipientList(value(data, 'to'))
    const groups = data.getAll('roles')
    const payload = {
      action, requestId, to, roles: groups, subject: value(data, 'subject'), body: value(data, 'body'),
      replyTo: draft.replyTo || undefined, replyVersion: draft.replyVersion || undefined,
    }
    if (action === 'schedule' && time.value) payload.scheduledAt = new Date(time.value).toISOString()
    return save(payload, files, editor)
  })
  const emailFields = save ? [
    recipients(draft, settings.contacts), ...(settings.templates.length ? [templates] : []),
    subject, message, ...(settings.signature ? [stack(helper('Shared signature'),
      paragraph(settings.signature, 'mail-signature multiline'))] : []),
    attachmentPicker(files, dirty), node('div', { className: 'fields two' }, timing, schedule),
    row(send, submit('Save draft', {
      className: 'button secondary', name: 'intent', value: 'draft', formNoValidate: true,
    }), small('Cancel', cancel), discard ? small('Move to trash', discard, 'danger') : null),
  ] : []
  const audience = field('Audience', 'role', {
    type: 'select', required: true,
    items: [['', 'Choose an approved group'], ...audiences.map(key => [key, roles[key].plural])],
  })
  const publish = submit('Post announcement')
  const actions = row(publish, small('Cancel', cancel))
  const fields = node('div', { className: 'stack' })
  const hint = helper('')
  function showMethod() {
    const mode = method?.value || 'email'
    const email = mode === 'email'
    subject.querySelector('input').maxLength = email ? 160 : 150
    message.querySelector('textarea').maxLength = email ? 20000 : 5000
    if (email) {
      hint.textContent = 'Send from ' + settings.address + '. This message stays out of participant portals.'
      fields.replaceChildren(...emailFields)
    } else {
      const both = mode === 'both'
      hint.textContent = both
        ? 'Post in the selected group’s portal and email each approved participant now.'
        : 'Post in the selected group’s portal. No email will be sent.'
      publish.textContent = both ? 'Post and email' : 'Post announcement'
      fields.replaceChildren(audience, subject, message,
        helper('Announcements include the subject and message only. Choose one group per post.'), actions)
    }
  }
  if (delivery) editor.append(delivery, hint)
  editor.append(fields)
  method?.addEventListener('change', showMethod)
  showMethod()
  editor.classList.add('mail-compose')
  editor.addEventListener('input', dirty)
  editor.addEventListener('change', dirty)
  editor.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('input')) event.preventDefault()
  })
  return editor
}

function preferences(settings, save, cancel) {
  const templates = stack()
  const add = small('Add template', () => append())
  function append(template = {}) {
    const card = node('fieldset', { className: 'stack compact mail-template' },
      node('legend', {}, template.name || 'New template'),
      field('Template name', 'name', { required: true, maxLength: 80, value: template.name || '' }),
      field('Subject', 'subject', { maxLength: 160, value: template.subject || '' }),
      field('Message', 'body', {
        type: 'textarea', required: true, maxLength: 3000, rows: 5, value: template.body || '',
      }),
      row(small('Remove template', () => {
        if (template.id && !confirm('Remove this template for the whole committee when you save?')) return
        card.remove()
        add.disabled = false
        editor.dataset.unsaved = 'true'
      }, 'danger')))
    if (template.id) card.dataset.id = template.id
    templates.append(card)
    add.disabled = templates.children.length >= 20
    if (!template.id) {
      editor.dataset.unsaved = 'true'
      card.querySelector('input').focus()
    }
  }
  const editor = form(data => {
    const rows = [...templates.children].map(card => ({
      id: card.dataset.id,
      name: card.elements.namedItem('name').value.trim(),
      subject: card.elements.namedItem('subject').value.trim(),
      body: card.elements.namedItem('body').value.trim(),
    }))
    return save({ action: 'settings', version: settings.settingsVersion, signature: value(data, 'signature'), templates: rows })
  }, field('Shared signature', 'signature', {
    type: 'textarea', maxLength: 1000, rows: 4, value: settings.signature || '',
    help: 'Appended to committee emails from this mailbox. Leave blank to omit the signature.',
  }), spread(title('Email templates'), add), templates,
  row(submit('Save settings'), small('Cancel', cancel)))
  editor.addEventListener('input', () => { editor.dataset.unsaved = 'true' })
  settings.templates.forEach(append)
  return editor
}

export function mailboxPanel({ workspace, api, audiences = [] }) {
  const { city, edition, archived, year } = workspace
  const scope = { slug: city.slug, edition, ...(archived ? { year } : {}) }
  const query = extra => '?' + new URLSearchParams({ ...scope, ...extra })
  const get = params => api('mailbox' + query(params))
  const post = body => api('mailbox', { ...scope, ...body })
  const body = node('div', { className: 'stack' })
  const feedback = node('p', { 'data-feedback': '', role: 'status' })
  const root = node('section', { className: 'panel stack mailbox', 'aria-label': 'Communications' }, feedback, body)
  let list
  let busy = false
  let view = { folder: 'inbox', q: '', filter: 'all', page: 1 }
  let poll

  function report(text, error = false) {
    feedback.setAttribute('role', error ? 'alert' : 'status')
    feedback.textContent = text
    if (error) feedback.scrollIntoView({ block: 'nearest' })
  }

  async function run(task) {
    if (busy) return
    busy = true
    clearTimeout(poll)
    report('')
    body.inert = true
    body.setAttribute('aria-busy', 'true')
    try {
      await task()
    } catch (error) {
      report(error.message || 'Could not complete the mailbox request. Please try again.', true)
      if (!list && workspace.mailbox && !body.querySelector('form')) {
        body.replaceChildren(row(small('Try again', () => showList()),
          audiences.length ? small('Announcements', showAnnouncements) : null))
      }
    } finally {
      body.inert = false
      body.removeAttribute('aria-busy')
      busy = false
    }
  }

  function replace(...items) {
    clearTimeout(poll)
    body.replaceChildren(...items.filter(Boolean))
    const top = root.getBoundingClientRect().top
    if (top < 0 || top >= window.innerHeight) root.scrollIntoView({ block: 'start' })
  }

  function leave() {
    return !body.querySelector('[data-unsaved]') || confirm('Leave without saving these changes?')
  }

  const back = () => small([icon('back'), folders[view.folder]], () => showList())
  const mast = (label, ...controls) => spread(
    node('div', {}, node('h2', {}, label), node('div', { className: 'mail-address' }, icon('mail'), list.address)),
    row(controls))
  const showList = changes => { if (leave()) return run(() => load({ ...view, ...changes })) }
  const select = folder => ({ folder, page: 1, filter: 'all', q: '' })

  async function load(options, message) {
    const next = await get(options)
    view = { ...options, page: next.page }
    list = next
    const { items, counts, pages, page } = list
    const { folder, q, filter } = view
    workspace.onMailUnread?.(counts.unread)
    const tabs = node('nav', { className: 'mail-folders', 'aria-label': 'Mail folders' },
      Object.entries(folders).map(([key, label]) => {
        const badge = key === 'inbox' ? counts.unread : ['drafts', 'scheduled'].includes(key) ? counts[key] : 0
        return button([label, badge ? node('span', { className: 'mail-count' }, badge) : null], {
          className: '', 'aria-current': folder === key ? 'page' : null,
          'aria-label': key === 'inbox' && badge ? label + ', ' + badge + ' unread' : label,
          onclick: () => showList(select(key)),
        })
      }))
    const filters = [['all', 'All messages']]
    if (['inbox', 'sent', 'archive'].includes(folder)) filters.push(['unread', 'Unread'], ['assigned', 'Assigned to me'])
    if (['inbox', 'portal', 'sent', 'archive'].includes(folder)) filters.push(['awaiting', 'Needs reply'], ['replied', 'Replied'])
    const search = form(data => showList({ q: value(data, 'q'), page: 1, filter: value(data, 'filter') || 'all' }),
      field('Search ' + folders[folder].toLowerCase(), 'q', { type: 'search', maxLength: 120, value: q, placeholder: 'Subject or address' }),
      filters.length > 1 ? field('Show', 'filter', { type: 'select', items: filters, value: filter }) : null,
      submit('Search', { className: 'button secondary' }))
    search.className = 'mail-search'
    search.querySelector('select')?.addEventListener('change', () => search.requestSubmit())
    const heading = mast(archived ? 'Communications archive' : 'Communications',
      !archived ? button([icon('write'), 'Compose'], { onclick: () => compose() }) : null,
      audiences.length ? small('Announcements', showAnnouncements, 'secondary') : null,
      !archived ? small('Templates & signature', editSettings) : null,
      small([icon('refresh'), 'Refresh'], () => showList()))
    const filtered = q || filter !== 'all'
    const results = items.length ? node('div', { className: 'mail-list' },
      items.map(item => listEntry(item, () => open(item)))) :
      node('div', { className: 'mail-blank' }, icon('mail'), title(filtered ? 'No matches' : 'No messages'),
        helper(filtered ? 'Try another search or clear the filters.' : emptyText[folder]))
    const pager = pages > 1 ? spread(small('Previous', () => showList({ page: page - 1 })),
      node('span', { className: 'helper mail-pager' }, 'Page ' + page + ' of ' + pages),
      small('Next', () => showList({ page: page + 1 }))) : null
    if (pager) {
      pager.firstChild.disabled = page === 1
      pager.lastChild.disabled = page === pages
    }
    replace(heading, tabs, search, spread(title(folders[folder]), filtered ?
      small('Clear filters', () => showList(select(folder))) :
      helper(folder === 'inbox' ? counts.unread + ' unread' : counts[folder] + ' total')),
    folder === 'inbox' && !archived ? helper('We send the city owner and members with Communications access up to one new mail alert per day for this event. Alerts go to each sign-in address. Message contents stay in the mailbox.') : null,
    folder === 'outbox' ? helper('Each row shows one send. Open it to check delivery progress.') : null,
    folder === 'portal' ? helper('Private conversations for applications you manage. Replies stay in the participant portal.') : null,
    results, pager)
    if (message) report(message)
    if (!archived && items.some(item => item.status === 'sending')) {
      poll = setTimeout(() => {
        if (root.isConnected && !document.hidden && !document.querySelector('dialog[open]') &&
          !body.contains(document.activeElement) && search.elements.namedItem('q').value === q) showList()
      }, 15000)
    }
  }

  function editSettings() {
    const editor = preferences(list, payload => run(async () => {
      await post(payload)
      delete editor.dataset.unsaved
      await load(view, 'Mailbox settings saved.')
    }), () => showList())
    replace(mast('Templates & signature', back()), helper('These settings apply to the whole event committee.'), editor)
  }

  function showAnnouncements() {
    if (!leave()) return
    report('')
    const items = (workspace.announcements || []).filter(item => audiences.includes(item.role))
    const controls = row(workspace.mailbox ? back() : null,
      !archived ? button([icon('write'), 'New announcement'], { onclick: () => compose(null, null, true) }) : null)
    const history = items.map(item => {
      const { sent, failed, pending, sending, unknown } = item.delivery || {}
      const progress = sent || failed || pending || sending || unknown
      return node('article', { className: 'record stack compact' },
        spread(node('strong', {}, roles[item.role].plural), node('time', { dateTime: item.createdAt }, timestamp(item.createdAt))),
        title(item.subject), paragraph(item.body, 'multiline'),
        helper(progress ? 'Portal · Email · ' + deliveryText(item.delivery) : 'Portal · No emails sent'),
        !archived && pending && !sending ? row(small('Resume email delivery',
          () => publishAnnouncement({ action: 'resume', id: item.id, role: item.role }), 'secondary')) : null)
    })
    replace(spread(node('h2', {}, 'Announcements'), controls),
      helper(archived ? 'Announcements from this event year are read only.' :
        'Approved participants can read these posts under Organizer updates in their portal.'),
      history.length ? node('div', { className: 'record-list' }, history) : helper('No announcements yet.'))
  }

  function publishAnnouncement(payload, editor) {
    return run(async () => {
      if (archived || !audiences.includes(payload.role)) throw new Error('Choose an approved group.')
      if (editor) {
        if (!payload.subject || !payload.body) throw new Error('Enter a subject and message.')
        if (payload.subject.length > 150 || payload.body.length > 5000) {
          throw new Error('Announcements allow 150 characters in the subject and 5,000 in the message.')
        }
      }
      report(editor ? 'Posting announcement…' : 'Resuming email delivery…')
      let item = await api('announcement', { ...scope, ...payload })
      if (editor) delete editor.dataset.unsaved
      // Preserve the last confirmed batch if a later request fails. The
      // server tracks reserved recipients, so resuming never reposts the text.
      try {
        while (item.delivery?.pending && !item.delivery.sending) {
          report('Announcement posted. Keep this tab open while emails are sent. ' + deliveryText(item.delivery))
          item = await api('announcement', { ...scope, action: 'resume', role: item.role, id: item.id })
        }
      } finally {
        workspace.announcements = [item, ...(workspace.announcements || []).filter(post => post.id !== item.id)]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        showAnnouncements()
      }
      const delivery = item.delivery || {}
      let status = 'Announcement posted.'
      if (payload.email || payload.action === 'resume') {
        status += delivery.sent || delivery.failed || delivery.unknown || delivery.sending
          ? ' Email · ' + deliveryText(delivery) : ' No eligible email recipients.'
      }
      report(status, !!(delivery.failed || delivery.unknown))
    })
  }

  function compose(draft, item, portalFirst = false) {
    const context = stack()
    const review = small('Review latest messages', () => run(async () => {
      const current = await get({ id: draft.replyTo })
      if (current.item.folder === 'trash') throw new Error('Restore the original conversation before replying.')
      const newer = current.item.version !== draft.replyVersion
      const accept = small('Reply to this version', () => {
        draft.replyVersion = current.item.version
        // Changing the conversation is an edit. Give the next send a new
        // request ID, keeping all the text and attachments in the editor.
        editor.dispatchEvent(new Event('input'))
        accept.replaceWith(helper('Replying to this version.'))
      }, 'secondary')
      context.replaceChildren(title('Latest messages'),
        node('ol', { className: 'mail-thread stack compact' }, current.messages.slice(-3).map(mailMessage)),
        newer ? row(helper('The conversation changed since you started this reply.'), accept)
          : helper('Your reply is up to date.'))
    }))
    const submitMail = (payload, files, editor) => run(async () => {
      if (payload.to.length > 250) throw new Error('Enter up to 250 addresses or choose an approved group.')
      if (payload.action !== 'draft') {
        if (!payload.to.length && !payload.roles.length) throw new Error('Enter an email address or select a group.')
        if (!payload.subject || !payload.body) throw new Error('Enter a subject and message.')
        if (payload.action === 'schedule' && !(Date.parse(payload.scheduledAt) > Date.now())) {
          throw new Error('Choose a time in the future.')
        }
        if (payload.to.length > 1 || payload.roles.length) {
          const audience = payload.roles.map(key => 'approved ' + roles[key].plural.toLowerCase())
          if (payload.to.length) audience.push(payload.to.length + (payload.to.length > 1 ? ' addresses' : ' address'))
          const when = payload.scheduledAt ? ' for ' + timestamp(payload.scheduledAt) : ' now'
          if (!confirm('Send separate copies to ' + audience.join(' and ') + when + '?')) return
        }
      }
      for (const [i, file] of files.entries()) {
        if (file.id) continue
        report('Uploading ' + file.name + '…')
        files[i] = await api('mail-attachment', { ...scope, name: file.name, type: file.type, data: await base64(file) })
      }
      report('Saving email…')
      const result = await post({ ...payload, id: item?.id, version: item?.version, attachments: files })
      delete editor.dataset.unsaved
      const scheduled = payload.action === 'schedule'
      const saved = payload.action === 'draft'
      const next = saved ? 'drafts' : scheduled ? 'scheduled' : 'outbox'
      const notice = saved ? 'Draft saved.' : scheduled ? 'Scheduled for ' + timestamp(payload.scheduledAt) + '.' :
        result.delivery ? deliveryText(result.delivery) : 'Email queued. Check Outbox for progress.'
      // Once accepted, never leave an active Send button if the subsequent list fetch fails.
      replace(title(notice), row(small('Open ' + folders[next], () => showList(select(next)))))
      await load(select(next), notice)
      if (['failed', 'partial'].includes(result.status)) report(result.failure || notice, true)
    })
    const modes = !draft && !item ? audiences : []
    const cancel = portalFirst ? showAnnouncements : () => showList()
    const editor = composer({ draft: draft || {}, settings: list || { templates: [] },
      save: list ? submitMail : null, cancel, audiences: modes, announce: publishAnnouncement, portalFirst,
      discard: item ? () => {
        if (confirm('Move this shared draft to Trash and discard unsaved changes?')) modify(item, 'trash')
      } : null,
    })
    if (modes.length) {
      report('')
      replace(spread(node('h2', {}, 'New message'),
        portalFirst ? small([icon('back'), 'Announcements'], cancel) : back()), editor)
      return
    }
    replace(mast(item ? 'Edit draft' : draft?.replyTo ? 'Reply' : 'New email', back()),
      draft?.replyTo ? stack(row(review), context) : null,
      helper('This sends a direct email from the committee, separate from private chat.'), editor)
  }

  function modify(item, action, extra = {}) {
    return run(async () => {
      await post({ action, id: item.id, version: item.version, ...extra })
      if (action === 'assign') {
        await showDetail(item.id)
        report(extra.assignedTo ? 'Conversation assigned.' : 'Assignment removed.')
      } else {
        const notice = {
          trash: 'Moved to Trash.', archive: 'Conversation archived.', restore: 'Restored.',
          unread: 'Marked unread.', cancel: 'Schedule cancelled. Edit the message in Drafts.',
        }
        await load(action === 'cancel' ? select('drafts') : view, notice[action])
      }
    })
  }

  function attachments(files) {
    if (!files?.length) return null
    return row(files.map(file => small([icon('clip'), file.name + ' · ' + size(file.size)],
      () => run(async () => {
        const result = await api('mail-attachment' + query({ id: file.id }))
        const bytes = Uint8Array.from(atob(result.data), char => char.charCodeAt(0))
        download(result.name, bytes, 'application/octet-stream')
      }))))
  }

  function mailMessage(message) {
    const outgoing = message.direction === 'out'
    return node('li', { className: 'record stack compact' + (outgoing ? ' sent' : '') },
      spread(node('strong', {}, message.from), node('time', { dateTime: message.at }, timestamp(message.at))),
      helper('To ' + asText(message.to) + (outgoing && message.author ? ' · Sent by ' + message.author : '')),
      paragraph(message.body, 'multiline'), attachments(message.attachments))
  }

  function thread(detail) {
    const { item, messages } = detail
    const history = node('ol', { className: 'mail-thread stack compact', 'aria-label': 'Email history' }, messages.map(mailMessage))
    let before = detail.before
    const older = small('Load earlier messages', () => run(async () => {
      const previous = await get({ id: item.id, before })
      history.prepend(...previous.messages.map(mailMessage))
      before = previous.before
      older.hidden = !before
    }))
    older.hidden = !before
    const assign = form(data => modify(item, 'assign', { assignedTo: value(data, 'assignedTo') }),
      field('Assigned to', 'assignedTo', {
        type: 'select', value: item.assignedTo || '',
        items: [['', 'Unassigned'], ...list.team.map(email => [email, email])],
      }), submit('Save assignment', { className: 'button secondary' }))
    assign.className = 'mail-controls'
    const reply = button('Reply', { onclick: () => compose({
      to: [item.contact], replyTo: item.id, replyVersion: item.version,
      subject: (/^re:/i.test(item.subject) ? item.subject : 'Re: ' + item.subject).slice(0, 160),
    }) })
    return stack(!archived && item.folder !== 'trash' ? assign : null, row(older), history,
      !archived && item.folder !== 'trash' ? row(reply) : null)
  }

  function job({ item, draft, delivery }) {
    const audience = [...(draft?.to || []), ...(draft?.roles || []).map(role => roles[role].plural)]
    return stack(
      item.scheduledAt ? paragraph('Scheduled for ' + timestamp(item.scheduledAt)) : null,
      delivery ? paragraph(deliveryText(delivery), 'mail-ticket') : null,
      item.failure ? paragraph(item.failure) : null,
      audience.length ? helper('To ' + audience.join(', ')) : null,
      draft ? paragraph(draft.body, 'multiline') : null,
      attachments(draft?.attachments),
      !archived && item.status === 'scheduled' ? row(small('Cancel schedule', () => {
        if (confirm('Cancel this scheduled email and return it to Drafts?')) modify(item, 'cancel')
      }, 'danger')) : null)
  }

  async function showDetail(id) {
    const detail = await get({ id })
    const { item } = detail
    if (item.status === 'draft' && item.folder !== 'trash' && !archived) return compose(detail.draft, item)
    const isThread = item.kind === 'thread'
    const tools = []
    if (!archived) {
      if (item.folder === 'trash') tools.push(small('Restore', () => modify(item, 'restore')))
      else {
        if (isThread) {
          if (item.unread) {
            await post({ action: 'read', id, version: item.version })
            if (item.folder === 'inbox') {
              list.counts.unread = Math.max(0, list.counts.unread - 1)
              workspace.onMailUnread?.(list.counts.unread)
            }
          }
          tools.push(small('Mark unread', () => modify(item, 'unread')))
          tools.push(item.folder === 'archive' ?
            small('Restore', () => modify(item, 'restore')) : small('Archive', () => modify(item, 'archive')))
        }
        if (!['scheduled', 'sending'].includes(item.status)) tools.push(small('Move to trash', () => modify(item, 'trash'), 'danger'))
      }
    }
    replace(spread(back(), row(tools)), spread(title(item.subject || '(No subject)'), statusBadge(item.status)),
      isThread ? thread(detail) : job(detail))
    if (item.status === 'sending') {
      poll = setTimeout(() => {
        if (root.isConnected && !document.hidden && !document.querySelector('dialog[open]') &&
          !body.contains(document.activeElement)) run(() => showDetail(id))
      }, 15000)
    }
  }

  function open(item) {
    if (item.kind !== 'portal') return run(() => showDetail(item.id))
    const badge = statusBadge(item.status)
    const messages = conversation({ record: item, workspace, manager: true, api: async (path, data) => {
      const result = await api(path, data)
      if (path === 'message') {
        badge.className = 'badge'
        badge.textContent = statuses.replied
      }
      return result
    } })
    replace(spread(back(), badge), title(item.subject || item.contact),
      helper(roles[item.role]?.label + ' · ' + item.contact), messages)
    const editor = messages?.querySelector('form')
    editor?.addEventListener('input', () => { editor.dataset.unsaved = 'true' })
    editor?.addEventListener('reset', () => { delete editor.dataset.unsaved })
    if (messages) messages.open = true
  }

  if (workspace.mailbox) {
    body.append(helper('Loading messages…'))
    showList()
  } else {
    showAnnouncements()
  }
  return root
}
