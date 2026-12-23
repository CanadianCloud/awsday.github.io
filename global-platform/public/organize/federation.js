import { button, node, paragraph } from './dom.js'

export function federationPanel({ me, api, action, notify }) {
  const container = node('div', { hidden: true, className: 'stack compact' })
  const page = new URL(location.href)
  let outcome = page.searchParams.get('federation')
  if (outcome) {
    page.searchParams.delete('federation')
    history.replaceState(history.state, '', page)
  }

  function choose(provider) {
    const operation = !me ? 'login' : provider.linked ? 'unlink' : 'link'
    if (operation === 'unlink' &&
      !confirm('Disconnect ' + provider.name + ' and end sessions that used it to sign in?')) return
    action(() => api('federation', {
      provider: provider.id, action: operation, version: provider.version,
    }), async result => {
      if (result.unlinked) {
        await load()
        notify(provider.name + ' disconnected.')
        return
      }
      location.assign(result.url)
    })
  }

  function load() {
    return action(() => api('federation'), state => {
      if (!state.providers.length) return
      const choices = state.providers.map(provider => {
        const label = (!me ? 'Sign in with ' : provider.linked ? 'Disconnect ' : 'Connect ') + provider.name
        // Use Google's pre-approved web button for sign-in only. Account management
        // must still say Connect or Disconnect so users know which action they take.
        const googleSignIn = !me && provider.id === 'google'
        const content = googleSignIn
          ? node('img', { src: '/organize/google-sign-in.png', alt: label, width: 216, height: 48 })
          : label
        return button(content, {
          className: googleSignIn ? 'google-sign-in' : 'button quiet', disabled: !!me && !state.verified,
          onclick() { choose(provider) },
        })
      })
      const help = !me
        ? 'First time? Sign in with an email code, then connect an account under Profiles → Your Community Days.'
        : state.verified
          ? 'Connect only an account you control. You can always sign in by email code.'
          : 'Sign out and use a new email code to manage connected accounts.'
      container.hidden = false
      container.replaceChildren()
      if (me) container.append(node('h3', {}, 'Connected accounts'))
      container.append(node('div', { className: me ? 'row' : 'row sign-in-options' }, choices), paragraph(help, 'helper'))
      if (outcome === 'failed') notify('We could not complete sign-in. Use your email code to check connected accounts.', true)
      if (outcome === 'linked' && me && state.providers.some(provider => provider.linked)) {
        notify('Account connected. You can use it the next time you sign in.')
      }
      outcome = null
    })
  }

  load()
  return container
}
