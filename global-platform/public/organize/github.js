import { button, field, form, node, paragraph, value } from './dom.js'

// This workflow contains only public identifiers. The API authenticates the
// job with its short-lived OIDC token and checks the owner’s current grant.
export function workflow(slug, connection) {
  return `name: Update AWS Community Day
on:
  push:
    branches: [${JSON.stringify(connection.branch)}]
    paths: [awsday-event.json]
  workflow_dispatch:
permissions:
  contents: read
  id-token: write
concurrency:
  group: awsday-${slug}
  cancel-in-progress: false
jobs:
  publish:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
        with:
          persist-credentials: false
      - name: Publish the event update
        shell: bash
        run: |
          node --input-type=module <<'NODE'
          import fs from 'node:fs';
          const fields = JSON.parse(fs.readFileSync('awsday-event.json', 'utf8'));
          const { ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } = process.env;
          const audience = 'https://app.awsday.org/api/publish';
          const request = new URL(ACTIONS_ID_TOKEN_REQUEST_URL);
          request.searchParams.set('audience', audience);
          const tokenResponse = await fetch(request, {
            headers: { authorization: 'Bearer ' + ACTIONS_ID_TOKEN_REQUEST_TOKEN },
            redirect: 'error'
          });
          if (!tokenResponse.ok) throw Error('GitHub could not verify this workflow.');
          const { value } = await tokenResponse.json();
          if (!value) throw Error('Missing GitHub token.');
          console.log('::add-mask::' + value);
          const result = await fetch(audience + '/${slug}', {
            method: 'PUT', redirect: 'error',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + value },
            body: JSON.stringify({ format: 'web-v1', connectionId: '${connection.connectionId}', fields })
          });
          if (!result.ok) throw Error((await result.json()).error?.message || 'Update failed.');
          console.log('Updated https://${slug}.awsday.org/');
          NODE
`
}

function download(name, body) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }))
  const anchor = node('a', { href: url, download: name })
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export function githubPanel(workspace, api, action, notify) {
  const { slug } = workspace.city
  const panel = node('details', { className: 'editor-options' })
  function render() {
    const config = workspace.github
    const request = data => action(() => api('github', {
      slug, edition: workspace.edition, version: config?.version ?? null, ...data,
    }), result => {
      workspace.github = result
      render()
      panel.open = true
      notify(result ? 'Repository connected. Add the workflow to start publishing.' : 'GitHub publishing disconnected.')
    })
    const controls = config
      ? node('div', { className: 'stack' },
        paragraph(config.repository + ' · ' + config.branch + (config.bound ? ' · Verified' : ' · Waiting for first publish')),
        node('ol', { className: 'stack compact' },
          node('li', {}, 'Save the workflow as .github/workflows/awsday-publish.yml on the connected branch.'),
          node('li', {}, 'Add awsday-event.json in the repository root. Include only the public fields you want to change.'),
          node('li', {}, 'Commit the files to publish, or run the workflow from GitHub Actions. Check the Actions tab for the result.')),
        node('div', { className: 'row' },
          button('Download workflow', { onclick: () => download('awsday-publish.yml', workflow(slug, config)) }),
          button('Download example JSON', { className: 'button secondary', onclick: () => download('awsday-event.json',
            JSON.stringify({ title: workspace.event?.title || 'AWS Community Day ' + workspace.city.name }, null, 2) + '\n') })),
        paragraph('Supported fields include title, summary, startDate, endDate, venue, address, mapUrl, rsvpUrl, schedule, speakers, sponsors and photos. A supplied list replaces the whole list. Visibility settings and private participant information stay in the web editor.', 'helper'),
        button('Disconnect repository', { className: 'button quiet small', onclick: () => {
          if (confirm('Stop GitHub updates for this event? Your current website will stay online.')) request({ disconnect: true })
        } }))
      : form(data => request({ repository: value(data, 'repository'), branch: value(data, 'branch') }),
        node('div', { className: 'fields' },
          field('Repository', 'repository', { placeholder: 'organization/repository', maxLength: 140, required: true }),
          field('Branch', 'branch', { value: 'main', maxLength: 100, required: true })),
        paragraph('Only connect a repository and branch you control. Anyone who can run the workflow on this branch can update public event content. A new event year or ownership transfer disconnects it.', 'helper'),
        node('div', { className: 'row' }, button('Enable GitHub publishing', { type: 'submit' })))
    panel.replaceChildren(
      node('summary', {}, 'Advanced · GitHub publishing' + (config ? ' (connected)' : '')),
      node('div', { className: 'stack' },
        paragraph('You can manage the entire event in this portal. Optionally, connect GitHub Actions to update selected fields on a published event.'),
        !workspace.event?.published ? paragraph('Publish the event in the web editor before connecting a repository or sending updates.', 'helper') : null,
        workspace.event?.published || config ? controls : null))
  }
  render()
  return panel
}
