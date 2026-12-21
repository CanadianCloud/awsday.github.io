// Shared by the public subscription and the personal calendar download.
const compact = instant => new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const escape = text => String(text ?? '').replaceAll('\\', '\\\\')
  .replace(/\r\n?|\n/g, '\\n').replace(/[,;]/g, item => '\\' + item)

function fold(text) {
  let result = ''
  let length = 0
  const encoder = new TextEncoder()
  for (const char of text) {
    const bytes = encoder.encode(char).length
    if (length + bytes > 75) {
      result += '\r\n '
      length = 1
    }
    result += char
    length += bytes
  }
  return result
}

export function agendaCalendar(agenda, sessions = agenda.sessions) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AWS Day//Conference agenda//EN',
    'CALSCALE:GREGORIAN', 'X-WR-CALNAME:' + escape(agenda.title)]
  for (const item of sessions) {
    if (!item.startAt) continue
    lines.push('BEGIN:VEVENT', 'UID:' + agenda.key + '-' + item.id + '@awsday.org',
      'DTSTAMP:' + compact(agenda.generatedAt), 'DTSTART:' + compact(item.startAt),
      'DTEND:' + compact(item.endAt || Date.parse(item.startAt) + 30 * 60000),
      'SUMMARY:' + escape(item.title), 'LOCATION:' + escape([item.room, agenda.venue].filter(Boolean).join(' · ')),
      'DESCRIPTION:' + escape([item.speaker, item.streamUrl, item.recordingUrl].filter(Boolean).join('\n')),
      'URL:' + agenda.url + '?session=' + item.id, 'END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}
