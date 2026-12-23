import { button, checkbox, field, form, node, paragraph, value } from './dom.js'
import { volunteerEmail, subjectLimit, messageLimit } from './volunteer-email.js'

function editEmail(recipient, template, draft, save) {
  const dialog = node('dialog', {
    className: 'panel decision-dialog', 'aria-labelledby': 'decision-heading',
    onclose() { dialog.remove() },
  })
  const subject = field('Subject', 'subject', {
    type: 'textarea', rows: 2, required: true, maxLength: subjectLimit, value: draft.subject, autocomplete: 'off',
  })
  const message = field('Message', 'body', {
    type: 'textarea', required: true, maxLength: messageLimit, value: draft.body, rows: 10,
  })
  const editor = form(data => {
    save({ status: template.status, subject: value(data, 'subject'), body: value(data, 'body') })
    dialog.close()
  },
  node('div', { className: 'stack compact' },
    node('h2', { id: 'decision-heading', tabIndex: -1, autofocus: true },
      template.status === 'approved' ? 'Approval email' : 'Rejection email'),
    node('p', {}, node('strong', {}, 'To '), recipient),
  ),
  subject, message,
  paragraph('Changes apply only to this decision. Saving here won’t send the email.', 'helper'),
  node('div', { className: 'row spread' },
    button('Reset to template', { className: 'button quiet small', onclick() {
      editor.elements.subject.value = template.subject
      editor.elements.body.value = template.body
      validate()
    } }),
    node('div', { className: 'row' },
      button('Cancel', { className: 'button secondary', onclick: () => dialog.close() }),
      button('Save changes', { type: 'submit' }),
    ),
  ))
  function validate() {
    for (const control of [editor.elements.subject, editor.elements.body]) {
      control.setCustomValidity(control.value.trim() ? '' : 'Enter text for this field.')
    }
    if (/[\x00-\x1f\x7f]/.test(editor.elements.subject.value)) {
      editor.elements.subject.setCustomValidity('Enter a single line for the email subject.')
    }
  }
  editor.addEventListener('input', validate)
  dialog.append(editor)
  document.body.append(dialog)
  dialog.showModal()
}

// Keep drafts in this review only. Changing a decision never reuses the
// other decision's message or sends anything without a fresh opt-in.
export function volunteerReview(record, { workspace, api, action, refresh, notify }) {
  const { city, edition, volunteerReview: settings } = workspace
  const drafts = new Map()
  const options = [['approved', 'Approved'], ['declined', 'Rejected']]
  let selected = options.find(([status]) => record.status === status)?.[0]
  const send = checkbox('Send the decision by email now', 'email')
  const email = send.querySelector('input')
  const hint = node('p', { className: 'helper', role: 'status' })
  const preview = button('i', {
    className: 'decision-info', 'aria-label': 'Preview and edit decision email',
    title: 'Preview and edit decision email', 'aria-haspopup': 'dialog',
    onclick() {
      const status = selected
      const template = volunteerEmail(status, record.name, city.name, settings.url)
      editEmail(record.email, template, drafts.get(status) || template, draft => {
        if (draft.subject === template.subject && draft.body === template.body) drafts.delete(status)
        else drafts.set(status, draft)
        update()
      })
    },
  })
  const submit = button('Submit', { type: 'submit' })
  function update() {
    preview.disabled = submit.disabled = !selected
    hint.textContent = !selected ? 'Choose a decision to preview the email.'
      : (drafts.has(selected) ? 'Email edited for this decision. ' : '') +
        (email.checked ? 'Submit will email ' + record.email + '.' : 'No email will be sent.')
  }
  email.addEventListener('change', update)
  update()

  return form(data => {
    const status = value(data, 'status')
    const payload = {
      slug: city.slug, edition, id: record.id, version: record.version, status,
      notes: data.has('notes') ? value(data, 'notes') : undefined,
      email: data.has('email'), decisionEmail: data.has('email') ? drafts.get(status) : undefined,
    }
    return action(() => api('review', payload), async result => {
      await refresh()
      if (result.emailSent === false) notify('Decision saved. Email delivery could not be confirmed.', true)
      else notify(result.emailSent ? 'Decision saved and email sent.' : 'Decision saved. No email was sent.')
    })
  },
  node('fieldset', { className: 'volunteer-decision' },
    node('legend', {}, 'Decision'),
    node('div', { className: 'row' }, options.map(([status, label]) =>
      node('label', { className: 'field-check' },
        node('input', { type: 'radio', name: 'status', value: status, required: true, checked: selected === status,
          onchange() {
            if (selected) email.checked = false
            selected = status
            update()
          },
        }), label))),
  ),
  settings.notes ? field('Private review notes', 'notes', {
    type: 'textarea', value: record.notes, maxLength: 2500,
    help: 'Only the event owner and volunteer committee can read these notes. Applicants never see them.',
  }) : null,
  node('div', { className: 'stack compact' },
    node('div', { className: 'decision-send' }, send, preview), hint,
  ),
  node('div', { className: 'row' }, submit))
}
