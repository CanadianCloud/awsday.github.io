import { button, checkbox, field, node, paragraph } from './dom.js'
import { download, downloadZip } from './downloads.js'

export const stack = (...children) => node('div', { className: 'stack compact' }, children)
export const row = (...children) => node('div', { className: 'row' }, children)
export const pair = (...children) => node('div', { className: 'fields two' }, children)
export const help = text => paragraph(text, 'helper')
export const more = (title, ...children) => node('details', { className: 'editor-options' },
  node('summary', {}, title), stack(children))
export const submit = label => row(button(label, { type: 'submit' }))
export const scopeOf = workspace => ({ slug: workspace.city.slug, edition: workspace.edition })
export const token = () => new URLSearchParams(location.hash.slice(1)).get('late') || ''

const labels = {
  text: 'Short text', long: 'Long text', link: 'HTTPS link', consent: 'Consent',
  select: 'Single choice', multi: 'Multiple choices', file: 'Private file',
}
const groups = { session: 'Session', speaker: 'Speaker', followup: 'After approval' }
const isChoice = kind => kind === 'select' || kind === 'multi'
const checked = element => element.querySelector('input').checked

// Read conditions from earlier controls, so a rule can never depend on itself.
export function formBuilder(fields) {
  const controls = []
  const list = node('div', { className: 'stack' })
  const add = button('Add a question', {
    className: 'button secondary', onclick: () => append({ id: crypto.randomUUID() }, false),
  })
  function sync() {
    add.disabled = controls.length >= 30
    controls.forEach((entry, index) => {
      const { scope, type, label, when, equals, choices, share, review, condition, number } = entry
      number.textContent = 'Question ' + (index + 1)
      const invited = scope.value === 'followup'
      choices.hidden = !isChoice(type.value)
      share.hidden = invited || ['long', 'file', 'consent'].includes(type.value)
      review.hidden = scope.value !== 'session' || ['file', 'consent'].includes(type.value)
      const parents = controls.slice(0, index).filter(item => (item.scope.value === 'followup') === invited &&
        (isChoice(item.type.value) || item.type.value === 'consent'))
      const parentId = when.value || entry.initialWhen
      when.replaceChildren(new Option('Always show', ''), ...parents.map(item => new Option(item.label.value || item.number.textContent, item.id)))
      when.value = parents.some(item => item.id === parentId) ? parentId : ''
      const parent = parents.find(item => item.id === when.value)
      condition.hidden = !parents.length
      equals.closest('.field').hidden = !parent
      const expected = equals.value || entry.initialEquals
      const options = parent?.type.value === 'consent' ? ['Yes'] : parent?.options() || []
      equals.replaceChildren(...options.map(option => new Option(option, option)))
      if (options.includes(expected)) equals.value = expected
      entry.initialWhen = entry.initialEquals = ''
      label.maxLength = 100
    })
  }
  function append(item, existing) {
    const number = node('legend')
    const labelField = field('Question', 'label', { value: item.label, maxLength: 100, required: true })
    const label = labelField.querySelector('input')
    const groupField = field('Ask about', 'scope', {
      type: 'select', items: Object.entries(groups), value: item.scope || 'session', disabled: existing,
    })
    const typeField = field('Answer format', 'type', {
      type: 'select', items: Object.entries(labels), value: item.type || 'text', disabled: existing,
    })
    const scope = groupField.querySelector('select')
    const type = typeField.querySelector('select')
    const choices = field('Choices, one per line', 'options', { type: 'textarea', value: item.options?.join('\n'), maxLength: 4039 })
    const whenField = field('Show only when', 'when', { type: 'select' })
    const equalsField = field('Answer includes', 'equals', { type: 'select' })
    const when = whenField.querySelector('select')
    const equals = equalsField.querySelector('select')
    const condition = pair(whenField, equalsField)
    const share = checkbox('Let the speaker choose to share this answer publicly', 'public', item.public)
    const review = checkbox('Show this answer to evaluators', 'review', item.review)
    const locked = checkbox('Lock once answered', 'locked', item.locked)
    const mandatory = checkbox('Required', 'required', item.required)
    const entry = {
      id: item.id, number, label, scope, type, choices, share, review, locked, mandatory,
      condition, when, equals, initialWhen: item.when, initialEquals: item.equals,
      options: () => choices.querySelector('textarea').value.split('\n').map(s => s.trim()).filter(Boolean),
    }
    const remove = button('Remove question', { className: 'button small quiet', onclick() {
      if (existing && !window.confirm('Remove this question? Submitted answers remain in the application history.')) return
      controls.splice(controls.indexOf(entry), 1)
      itemPanel.remove()
      sync()
    } })
    const itemPanel = node('fieldset', { className: 'stack compact' },
      number, labelField, pair(groupField, typeField), choices, condition, mandatory, locked, share, review,
      row(remove))
    controls.push(entry)
    for (const control of [scope, type, when, choices]) control.addEventListener('change', sync)
    label.addEventListener('change', sync)
    list.append(itemPanel)
    sync()
    if (!existing) label.focus()
  }
  fields.forEach(item => append(item, true))
  return {
    content: stack(node('h3', {}, 'Extra questions'),
      help('Add up to 30 questions. To show a question conditionally, add a choice or consent question first. Use a new question to change a saved answer format.'),
      list, row(add)),
    values: () => controls.map(entry => ({
      id: entry.id, label: entry.label.value, scope: entry.scope.value, type: entry.type.value,
      options: entry.options(), when: entry.when.value, equals: entry.equals.value,
      required: checked(entry.mandatory), locked: checked(entry.locked),
      public: !entry.share.hidden && checked(entry.share), review: !entry.review.hidden && checked(entry.review),
    })),
  }
}

async function upload(file, options, question) {
  const { workspace, api, record } = options
  if (file.size <= 0 || file.size > 3_000_000) throw new Error('Choose a non-empty file up to 3 MB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let uploaded
  for (let start = 0, index = 0; start < bytes.length; start += 240000, index++) {
    let raw = ''
    for (const value of bytes.subarray(start, start + 240000)) raw += String.fromCharCode(value)
    uploaded = await api('cfp', {
      ...scopeOf(workspace), action: 'upload', question, id: record?.id, formVersion: workspace.cfp.version,
      late: token(), fileId: uploaded?.id, index, data: btoa(raw), name: file.name, size: file.size,
    })
  }
  return uploaded
}

export function answerFields(options, followup = false) {
  const { workspace, record } = options
  const config = workspace.cfp
  const fields = config.fields.filter(item => (item.scope === 'followup') === followup)
  const answers = record?.answers || config.draft?.answers || {}
  const entries = []
  const controls = new Map()
  const details = stack()
  const prompt = checkbox('Publish the answers marked public with this session', 'shareAnswers',
    record ? record.sharedAnswers?.length > 0 : config.draft?.shareAnswers)
  const share = config.share && !followup ? checkbox(
    'Include the title, abstract and track in the public list of proposals while this call is open',
    'publicSubmission', record?.publicSubmission ?? config.draft?.publicSubmission) : null
  let pending = 0
  fields.forEach(item => {
    const { id, type, required, label } = item
    const previous = answers[id]
    const name = 'answer.' + id
    const description = label + (required ? ' (required)' : '') + (item.public ? ' · Public with consent' : '')
    const locked = !!record && item.locked && previous != null
    let element, read
    if (type === 'multi') {
      element = node('fieldset', { className: 'stack compact' }, node('legend', {}, description),
        item.options.map(option => {
          const control = checkbox(option, name, Array.isArray(previous) && previous.includes(option))
          control.querySelector('input').value = option
          return control
        }))
      read = () => [...element.querySelectorAll('input:checked')].map(input => input.value)
    } else if (type === 'consent') {
      element = checkbox(description, name, previous === true)
      element.querySelector('input').required = required
      read = () => checked(element)
    } else if (type === 'file') {
      let file = previous
      const status = node('p', { role: 'status', className: 'helper' }, file?.name || '')
      const choose = field(description, name, { type: 'file', accept: '.pdf,.docx,.pptx,.txt,.png,.jpg,.jpeg',
        help: 'Private • PDF, DOCX, PPTX, TXT, PNG or JPEG. Up to 3 MB total per save.' })
      const input = choose.querySelector('input')
      const clear = button('Remove file', { className: 'button small quiet', hidden: locked || !file, onclick() {
        file = null
        clear.hidden = true
        status.textContent = ''
        input.dispatchEvent(new Event('input', { bubbles: true }))
      } })
      input.addEventListener('change', async () => {
        const source = input.files[0]
        if (!source) return
        pending++
        input.disabled = true
        clear.disabled = true
        status.textContent = 'Uploading…'
        try {
          file = await upload(source, options, id)
          status.textContent = file.name
          clear.hidden = false
        } catch (error) {
          status.textContent = error.message + (file ? ' Keeping ' + file.name + '.' : '')
        } finally {
          pending--
          input.value = ''
          input.disabled = false
          clear.disabled = false
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      })
      element = stack(choose, row(status, clear))
      read = () => file
    } else {
      element = field(description, name, {
        type: type === 'long' ? 'textarea' : type === 'link' ? 'url' : type === 'select' ? 'select' : 'text',
        items: [['', 'Choose an answer'], ...item.options.map(option => [option, option])],
        required, value: previous || '', maxLength: type === 'long' ? 2500 : 500,
      })
      read = () => element.querySelector('select,input,textarea').value.trim()
    }
    const entry = node('div', { className: 'stack compact' }, element,
      locked ? help('This response is locked.') : null)
    const control = { item, entry, read, locked }
    controls.set(id, control)
    entries.push(entry)
  })
  if (entries.length) details.append(...entries)
  details.append(prompt)
  if (share) details.append(share)
  function collect() {
    const result = {}
    let publicQuestion = false
    for (const { item, entry, read, locked } of controls.values()) {
      const reference = result[item.when]
      const visible = !item.when || (Array.isArray(reference) ? reference.includes(item.equals) :
        reference === true ? item.equals === 'Yes' : reference === item.equals)
      entry.hidden = !visible
      for (const input of entry.querySelectorAll('input,select,textarea')) {
        if (input.type !== 'file' || !pending) input.disabled = !visible || locked
      }
      if (visible) {
        result[item.id] = read()
        publicQuestion ||= item.public
      }
    }
    prompt.hidden = !publicQuestion
    return result
  }
  details.addEventListener('change', collect)
  collect()
  details.hidden = !entries.length && !share
  return {
    content: details,
    values() {
      if (pending) throw new Error('Wait for the upload to finish before saving.')
      return { answers: collect(), shareAnswers: checked(prompt), publicSubmission: !!share && checked(share) }
    },
  }
}

async function attachment({ workspace, api }, record, question, file) {
  const body = {
    ...scopeOf(workspace), action: 'download', question, fileId: file.id, id: record.id,
    ...(workspace.archived ? { year: workspace.year } : {}),
  }
  const result = await api('cfp', body)
  return Uint8Array.from(atob(result.data), char => char.charCodeAt(0))
}

export function attachmentBundle(options) {
  const { workspace, action } = options
  const files = []
  for (const record of workspace.applications.filter(item => item.role === 'speaker')) {
    for (const [question, file] of Object.entries(record.answers || {})) {
      if (file?.id) files.push({ record, question, file })
    }
  }
  if (!files.length) return null
  const status = node('span', { role: 'status', className: 'helper' })
  const control = button('Download ' + files.length + ' files as ZIP', { className: 'button secondary small',
    async onclick() {
      control.disabled = true
      try {
        await action(async () => {
          const bundle = []
          for (const { record, question, file } of files) {
            status.textContent = 'Downloading ' + (bundle.length + 1) + ' of ' + files.length + '…'
            const data = await attachment(options, record, question, file)
            bundle.push({ name: record.name + '-' + record.title.slice(0, 32) + '-' + file.name, data })
          }
          downloadZip(workspace.city.slug + '-speaker-files.zip', bundle)
        })
      } finally {
        control.disabled = false
        status.textContent = ''
      }
    },
  })
  return row(control, status)
}

export function answerSummary(options) {
  const { record, action } = options
  const entries = Object.entries(record.answers || {})
  if (!entries.length) return null
  return more('Submission answers · ' + entries.length, entries.map(([question, answer]) => stack(
    node('strong', {}, record.questionLabels?.[question] || 'Response'),
    answer?.id ? row(button('Download ' + answer.name, { className: 'button quiet small', onclick: () => action(async () => {
      const data = await attachment(options, record, question, answer)
      download(answer.name, data, 'application/octet-stream')
    }) })) : paragraph(Array.isArray(answer) ? answer.join(', ') : answer === true ? 'Agreed' : answer, 'multiline'),
  )))
}
