import { button, checkbox, externalUrl, field, form, node, paragraph, participantImage, value } from './dom.js'

const stack = (...children) => node('div', { className: 'stack' }, children)
const pair = (...children) => node('div', { className: 'fields two' }, children)
const submit = (label, secondary = false) => node('div', { className: 'row' },
  button(label, { type: 'submit', className: secondary ? 'button secondary' : 'button' }))
const disclosure = (title, open, ...children) => node('details', { className: 'editor-options', open },
  node('summary', {}, title), stack(children))
const values = (data, keys) => Object.fromEntries(keys.map(key => [key, value(data, key)]))

function profilePanel({ record, workspace, manager, save, imageField, readOnly }) {
  const p = record.profile
  if (manager || readOnly) {
    if (!p) return paragraph('Waiting for the sponsor to add billing and company details.', 'subtle')
    const url = externalUrl(p.url)
    const preview = participantImage(p.logoUrl, workspace)
    return disclosure('Company and billing · ' + p.name, false,
      paragraph(p.consent ? 'The sponsor allows a public listing.' : 'The sponsor wants to keep this profile private.', 'subtle'),
      url ? node('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url) : null,
      preview ? node('img', { alt: p.name + ' logo', className: 'photo-preview', src: preview, loading: 'lazy', referrerPolicy: 'no-referrer' }) : null,
      paragraph([p.billingName, p.billingAddress, p.billingEmail].join('\n'), 'multiline'))
  }
  return disclosure('Company and billing details', !p,
    form(data => save({
      action: 'sponsorProfile', ...values(data, ['name', 'url', 'logoUrl', 'billingName', 'billingAddress', 'billingEmail']),
      consent: data.has('consent'),
    }, 'Sponsor profile saved. The team reviews any changes to your public listing.'),
    pair(
      field('Company name', 'name', { required: true, maxLength: 160, value: p?.name ?? record.title }),
      field('Company website', 'url', { type: 'url', maxLength: 700, value: p?.url, placeholder: 'https://…' }),
    ),
    imageField('Company logo', 'logoUrl', p ? p.logoUrl || '' : record.pendingLogoUrl || ''),
    checkbox('Allow the organizers to publish our company name, website and logo with the sponsorship tier.', 'consent', p?.consent),
    paragraph('Billing details stay private to you, the sponsorship team and administrators. Leave out payment card and bank information.', 'helper'),
    pair(
      field('Billing name', 'billingName', { required: true, maxLength: 180, value: p?.billingName }),
      field('Billing email', 'billingEmail', { type: 'email', required: true, maxLength: 254, value: p?.billingEmail ?? record.email }),
    ),
    field('Billing address', 'billingAddress', { required: true, maxLength: 600, type: 'textarea', value: p?.billingAddress }),
    submit('Save sponsor profile')))
}

function paymentPanel({ record, manager, readOnly, save, pending }) {
  const p = record.sponsorship
  const status = p && [p.tier, p.currency + ' ' + p.amount, 'Due ' + p.dueDate, p.paid ? 'Paid' : 'Unpaid'].filter(Boolean).join(' · ')
  return stack(
    p ? node('div', { className: 'edit-row stack compact' }, node('p', {}, node('strong', {}, status)),
      p.paidAt ? paragraph('Marked paid on ' + p.paidAt.slice(0, 10) + ' UTC.', 'helper') : null,
      paragraph(p.listed ? 'Listed when the sponsors section is visible.' : 'The company listing is private.', 'helper')) : null,
    !manager || readOnly ? null : disclosure('Sponsorship and payment', false,
      form(data => save({
        action: 'sponsorship', ...values(data, ['tier', 'amount', 'currency', 'dueDate']),
        listed: data.has('listed'), paid: data.has('paid'),
      }, 'Sponsorship saved.'),
      pending ? paragraph('Withdraw the unsigned contract before changing the package. You can still record payment or update the listing.', 'helper') : null,
      pair(
        field('Sponsorship tier', 'tier', { value: p?.tier, maxLength: 80, readOnly: pending }),
        field('Payment due date', 'dueDate', { type: 'date', required: true, value: p?.dueDate, readOnly: pending }),
        field('Sponsorship amount', 'amount', { required: true, inputMode: 'decimal', value: p?.amount, maxLength: 16, readOnly: pending }),
        field('Currency code', 'currency', { required: true, value: p?.currency, placeholder: 'CAD, USD, EUR…', maxLength: 3, readOnly: pending }),
      ),
      checkbox('Payment received', 'paid', p?.paid),
      record.profile?.consent ? checkbox('Show this sponsor on the public site', 'listed', p?.listed)
        : paragraph('The sponsor must consent to a public listing first.', 'helper'),
      paragraph('This tracks payments made separately. Changes here leave signed copies intact.', 'helper'),
      submit('Save sponsorship'))))
}

function shiftPanel({ record, manager, workspace, readOnly, save }) {
  const a = record.assignment
  const zone = workspace.event?.timezone
  const team = workspace.team || []
  const leadPresent = a && team.some(person => person.email === a.lead)
  const current = a ? node('div', { className: 'edit-row stack compact' },
    node('p', {}, node('strong', {}, a.duty)),
    paragraph(a.start.replace('T', ' ') + ' – ' + a.end.replace('T', ' ') + ' · ' + a.timezone),
    paragraph('Committee lead · ' + a.lead),
    a.location ? paragraph('Meet at ' + a.location) : null,
    a.instructions ? paragraph(a.instructions, 'multiline') : null)
    : paragraph('The committee has not assigned a shift yet.', 'subtle')
  if (!manager || readOnly) return current
  return stack(current,
    a && !leadPresent ? paragraph('This lead has left the committee. Assign a current team member.', 'subtle') : null,
    zone ? disclosure(a ? 'Edit volunteer assignment' : 'Assign a volunteer shift', false,
      form(data => save({
        action: 'assignment', ...values(data, ['duty', 'lead', 'start', 'end', 'location', 'instructions']),
      }, 'Assignment saved to the volunteer portal.'),
      pair(
        field('Volunteer duty', 'duty', { required: true, maxLength: 160, value: a?.duty }),
        field('Committee lead', 'lead', {
          type: 'select', required: true, value: leadPresent ? a.lead : '',
          items: [['', 'Select a team member'], ...team.map(m => [m.email, m.email])],
        }),
      ),
      paragraph('Enter local times in ' + zone + '.', 'helper'),
      pair(
        field('Shift start', 'start', { type: 'datetime-local', required: true, value: a?.start }),
        field('Shift end', 'end', { type: 'datetime-local', required: true, value: a?.end }),
      ),
      field('Meeting point', 'location', { maxLength: 250, value: a?.location }),
      field('Shift notes for this volunteer', 'instructions', { type: 'textarea', maxLength: 2000, value: a?.instructions }),
      submit('Save assignment')),
      a ? button('Remove assignment', { className: 'button danger', onclick: () => {
        if (confirm('Remove this assignment from the volunteer portal?')) save({ action: 'clearAssignment' }, 'Assignment removed.')
      } }) : null)
      : paragraph('Set the event time zone before assigning a shift.', 'helper'))
}

function evidence(copy) {
  const signature = (role, by) => role + ' · ' + by.name + ' (' + by.email + ') · ' + by.at
  return [
    'Document SHA-256 · ' + copy.digest,
    signature('Signed electronically by organizer', copy.issuedBy),
    copy.signedBy && signature('Signed electronically by participant', copy.signedBy),
    copy.withdrawnBy && 'Withdrawn by ' + copy.withdrawnBy.email + ' · ' + copy.withdrawnBy.at,
  ].filter(Boolean).join('\n')
}

function download(copy) {
  const blob = new Blob([copy.document + '\n\n' + evidence(copy) + '\n'], { type: 'text/plain;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  node('a', { href, download: 'aws-day-agreement-v' + copy.version + '.txt' }).click()
  setTimeout(() => URL.revokeObjectURL(href), 60000)
}

function signForm(copy, { manager, save }) {
  const consent = checkbox('I have read and agree to these terms. I am authorized to sign and intend my typed name to be my electronic signature.', 'consent')
  consent.querySelector('input').required = true
  return form(data => save({
    action: manager ? 'issueAgreement' : 'signAgreement', digest: copy.digest,
    signature: value(data, 'signature'), consent: data.has('consent'),
  }, manager ? 'Signed and sent to the participant portal.' : 'Signed. You can download a copy below.'),
  field('Type your full name to sign', 'signature', { required: true, maxLength: 160, autocomplete: 'off' }),
  consent,
  paragraph('This copy will include your name, verified email address and signing time. Both parties can download it.', 'helper'),
  manager ? paragraph('The agreement stays in the portal. Send a private chat message to let the participant know it’s ready.', 'helper') : null,
  submit(manager ? 'Sign and send to portal' : 'Sign agreement'))
}

function copyPanel(copy, context) {
  const { manager, readOnly, save } = context
  const waiting = !copy.signedBy && !copy.withdrawnBy
  const status = copy.signedBy ? 'Signed by both parties' : copy.withdrawnBy ? 'Withdrawn' :
    readOnly ? 'Unsigned' : manager ? 'Awaiting participant signature' : 'Awaiting your signature'
  return disclosure('Version ' + copy.version + ' · ' + status, waiting && !manager && !readOnly,
    paragraph(copy.document, 'multiline edit-row'),
    paragraph(evidence(copy), 'helper multiline'),
    node('div', { className: 'row' },
      button('Download copy', { className: 'button secondary', onclick: () => download(copy) }),
      waiting && manager && !readOnly ? button('Withdraw unsigned copy', { className: 'button danger', onclick: () => {
        if (confirm('Withdraw this copy? The participant will no longer be able to sign it.')) {
          save({ action: 'withdrawAgreement', digest: copy.digest }, 'Unsigned copy withdrawn.')
        }
      } }) : null),
    waiting && !manager && !readOnly ? signForm(copy, context) : null)
}

function documents(context) {
  const { record, manager, save, readOnly, pending } = context
  const draft = record.agreementDraft
  const copies = record.agreements ?? []
  const sponsor = record.role === 'sponsor'
  const prepare = manager && !readOnly && !pending
  return node('section', { className: 'stack line' },
    node('h3', {}, sponsor ? 'Sponsorship contract' : 'Unpaid volunteer agreement'),
    copies.slice().reverse().map(copy => copyPanel(copy, context)),
    !manager && !copies.length ? paragraph('The committee will share the document here when it’s ready.', 'subtle') : null,
    prepare && sponsor && !record.sponsorship ? paragraph('Save the sponsorship amount and due date first.', 'helper') : null,
    prepare && (!sponsor || record.sponsorship) ? disclosure(draft ? 'Edit private draft' : 'Prepare a new version', false,
      form(data => save({ action: 'prepareAgreement', terms: value(data, 'terms') }, 'Draft saved for committee review. Check the text before signing.'),
        paragraph(sponsor ? 'Include the organizer’s name, benefits and payment instructions. The package and due date are included automatically.'
          : 'Add the organizer’s name and volunteer expectations. The agreement already states that this role is unpaid.', 'helper'),
        field('Agreement terms', 'terms', { type: 'textarea', rows: 9, required: true, maxLength: 12000, value: draft?.terms }),
        submit('Save private draft', true))) : null,
    draft && manager ? disclosure('Private draft · Version ' + draft.version, !readOnly,
      paragraph(draft.document, 'multiline edit-row'), !readOnly ? signForm(draft, context) : null) : null)
}

export function agreementPanel(options) {
  const { record, archived } = options
  const approved = record.status === 'approved'
  if (!archived && record.role === 'sponsor' && !record.withdrawnAt &&
      ['submitted', 'shortlisted'].includes(record.status)) {
    if (!options.manager) return disclosure('Company logo', true,
      paragraph('Your logo stays private during review. You can choose whether to publish it after approval.', 'helper'),
      form(data => options.save({ action: 'sponsorLogo', logoUrl: value(data, 'logoUrl') }, 'Private company logo saved.'),
        options.imageField('Company logo', 'logoUrl', record.pendingLogoUrl || ''), submit('Save company logo')))
    const src = participantImage(record.pendingLogoUrl, options.workspace)
    if (src) return disclosure('Private company logo', false,
      node('img', { src, alt: record.title + ' logo', className: 'photo-preview', loading: 'lazy', referrerPolicy: 'no-referrer' }))
  }
  if (!approved && !record.agreements?.length && !record.agreementDraft && !record.assignment && !record.sponsorship && !record.profile) return null
  const last = record.agreements?.at(-1)
  const pending = Boolean(last && !last.signedBy && !last.withdrawnBy)
  const context = { ...options, pending, readOnly: archived || !approved }
  return node('div', { className: 'stack line' },
    record.role === 'sponsor' ? [profilePanel(context), paymentPanel(context)] : shiftPanel(context),
    documents(context))
}
