import { button, field, form, node, paragraph, value } from './dom.js'

export function demoPanel({ workspace, me, api, action, refresh, notify }) {
  if (!workspace?.owner || workspace.archived || workspace.event) return null
  const slug = workspace.city.slug
  const owned = (me?.cities || []).filter(city => city.owner && city.slug !== slug)
  const controls = node('details', { className: 'editor-options' }, node('summary', {}, 'Start with a template'))
  async function save(mode, source) {
    if (document.querySelector('.website-form[data-unsaved]')) {
      notify('You have unsaved changes. Save them as your own draft, or reload the page before using a template.', true)
      return
    }
    const buttons = controls.querySelectorAll('button')
    for (const item of buttons) item.disabled = true
    try {
      await action(() => api('demo', { action: mode, slug, source, edition: workspace.edition }), async result => {
        await refresh()
        notify('Private draft saved. Review the event details, schedule and speaker form before publishing.' +
          (result.keptForm ? ' Your existing speaker form was preserved.' : ''))
      })
    } finally {
      for (const item of buttons) item.disabled = false
    }
  }
  controls.append(node('div', { className: 'stack' },
    paragraph('Choose once before saving your first draft. This will keep the event unpublished and applications closed. Your team can edit the draft and try the attendee preview.', 'subtle'),
    owned.length ? form(data => save('copy', value(data, 'source')),
      field('Copy setup from another city you own', 'source', {
        type: 'select', required: true, value: owned[0].slug,
        items: owned.map(city => [city.slug, city.name + ' · ' + city.slug + '.awsday.org']),
      }),
      paragraph('Reuse the time zone, section choices, rooms, manual time slots and speaker questions. Add new dates and session titles. People, answers, private instructions and links stay with the original city.', 'helper'),
      node('div', { className: 'row' }, button('Copy setup to private draft', { type: 'submit', className: 'button secondary' }))) : null,
    node('div', { className: 'line stack compact' },
      node('strong', {}, 'Example event'),
      paragraph('Explore a sample agenda with two simultaneous talks and a speaker form with a conditional workshop question. Replace the example content before publishing.', 'helper'),
      node('div', { className: 'row' }, button('Create private example draft', {
        className: 'button secondary', onclick: () => save('sample'),
      }))),
    workspace.cfp?.version ? paragraph('You have already configured speaker questions here. Your current form will be preserved.', 'helper') : null))
  return controls
}
