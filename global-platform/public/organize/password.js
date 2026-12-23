import { button, field, form, node, paragraph, value } from './dom.js'

const row = (...children) => node('div', { className: 'row' }, children)
const submit = label => button(label, { type: 'submit' })
function disclosure(label, render) {
  const content = node('div', { className: 'stack compact' })
  const details = node('details', { className: 'editor-options' }, node('summary', {}, label), content)
  details.addEventListener('toggle', () => {
    if (details.open) render(content)
    else content.replaceChildren()
  })
  return details
}

export function passwordLogin({ api, action, refresh }) {
  return disclosure('Sign in with a password', content => {
    content.replaceChildren(form((data, element) => action(() => api('password-login', {
      email: value(data, 'passwordEmail'), password: data.get('password'),
    }), async () => {
      element.reset()
      await refresh()
    }),
    field('Account email', 'passwordEmail', { type: 'email', required: true, autocomplete: 'username', maxLength: 254 }),
    field('Password', 'password', { type: 'password', required: true, autocomplete: 'current-password', maxLength: 512 }),
    row(submit('Use password')),
    paragraph('Forgot your password? Sign in with an email code, then open Profiles → Your Community Days → Password settings.', 'helper')))
  })
}

export function passwordSettings({ api, action, notify }) {
  async function render(content) {
    content.replaceChildren(paragraph('Checking account settings…', 'helper'))
    await action(() => api('password'), state => {
      if (!state.allowed) {
        content.replaceChildren(paragraph('Administrators sign in with an email code.', 'subtle'))
        return
      }
      const current = paragraph(state.enabled ? 'Password sign-in is enabled.' : 'You currently sign in by email code.', 'subtle')
      if (!state.verified) {
        content.replaceChildren(current, paragraph('To change this setting, sign out and sign in with a new email code.', 'helper'))
        return
      }
      const save = values => action(() => api('password', { ...values, version: state.version }), async result => {
        await render(content)
        notify(result.enabled ? 'Password saved. You can also sign in with an email code.' : 'Password sign-in removed.')
      })
      const input = form(data => {
        if (data.get('password') !== data.get('confirmPassword')) {
          notify('Both passwords must match.', true)
          return
        }
        return save({ action: 'set', password: data.get('password') })
      },
      field('New password', 'password', { type: 'password', autocomplete: 'new-password', required: true, maxLength: 512,
        help: 'Use a unique password with 15 to 256 characters. Spaces are allowed.' }),
      field('Repeat password', 'confirmPassword', { type: 'password', autocomplete: 'new-password', required: true, maxLength: 512 }),
      row(submit(state.enabled ? 'Change password' : 'Set password'), state.enabled ? button('Remove password', {
        className: 'button quiet', onclick() {
          if (confirm('Return to email-code sign-in and end all password sessions?')) save({ action: 'remove' })
        },
      }) : null))
      content.replaceChildren(current, input,
        paragraph('Changing or removing your password signs out devices that used it. Email-code sign-in stays available.', 'helper'))
    })
  }
  return disclosure('Password settings', render)
}
