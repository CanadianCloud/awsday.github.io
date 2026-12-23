// The preview and the mailer use the same plain-text templates. Only public
// details are inputs. Review notes and the application object stay out.
export const subjectLimit = 180
export const messageLimit = 5000

export function volunteerEmail(status, name, city, url) {
  const event = 'AWS Community Day ' + city.replace(/\s+/g, ' ')
  const greeting = 'Hi ' + name.replace(/\s+/g, ' ') + ','
  const signature = 'The ' + event + ' team'
  if (status === 'approved') {
    return {
      status,
      subject: 'Volunteer application approved | ' + event,
      body: [greeting,
        'We’ve approved your application to volunteer at ' + event + '. Welcome to the team!',
        'Check your volunteer portal for shift details and messages from the organisers.\n' + url,
        signature].join('\n\n'),
    }
  }
  if (status === 'declined') {
    return {
      status,
      subject: 'Your volunteer application | ' + event,
      body: [greeting,
        'Thank you for offering to volunteer at ' + event + '. We’re unable to offer you a volunteer position this time.',
        'We appreciate the time you took to apply and hope you’ll join us at a future event.', signature].join('\n\n'),
    }
  }
  throw new Error('Choose Approved or Rejected.')
}
