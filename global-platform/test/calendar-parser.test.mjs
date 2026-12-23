import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCalendar } from '../platform/calendar-parser.mjs';

const calendar = (...rows) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...rows, 'END:VCALENDAR'].join('\r\n');
const event = (...rows) => ['BEGIN:VEVENT', ...rows, 'END:VEVENT'].join('\r\n');
const luma = { provider: 'luma', now: Date.parse('2026-12-20T00:00:00Z'), timezone: 'Australia/Brisbane' };
const meetup = { ...luma, provider: 'meetup', groupSlug: 'abc' };
const sample = ['DTSTART:20270101T235959Z', 'SUMMARY:Cloud', 'URL:https://luma.com/sample'];

test('Luma calendar unfolds lines, strips tracking and discards personal and alarm data', () => {
  const feed = calendar(event('UID:evt-123@events.lu.ma', 'CLASS:PUBLIC',
    'SUMMARY:Cloud\\, plat', ' forms\\; Q&A\\nLive', 'ATTENDEE:mailto:private@example.com', 'LOCATION:Private',
    'DTSTART:20270101T235959Z', 'DTEND:20270102T010000Z',
    'DESCRIPTION:Join us at https://lu.ma/wor', '\tk-shop?ref=personal\\nDetails',
    'BEGIN:VALARM', 'DESCRIPTION:Ignore https://luma.com/wrong', 'SUMMARY:Alarm', 'END:VALARM'));
  assert.deepEqual(parseCalendar(feed, luma), [{
    title: 'Cloud, platforms; Q&A Live', url: 'https://luma.com/work-shop',
    startAt: Date.parse('2027-01-01T23:59:59Z'), endAt: Date.parse('2027-01-02T01:00:00Z'),
  }]);
});

test('Meetup handles individual and repeating event links, UID fallback, TZID and floating times', () => {
  const feed = calendar(
    event('SUMMARY:Local', 'DTSTART:20270110T180000', 'UID:event_12345678@meetup.com'),
    event('SUMMARY:Group', 'DTSTART;TZID="America/Toronto":20270102T183000', 'DURATION:PT1H30M',
      'URL;VALUE=URI:https://www.meetup.com/en-AU/abc/events/98765/?share=1'),
    event('SUMMARY:Series', 'DTSTART:20270111T180000Z', 'URL:https://meetup.com/abc/events/bvtzsryjcqbsb/'));
  const rows = parseCalendar(feed, meetup);
  assert.deepEqual(rows.map(row => row.url), ['98765','12345678','bvtzsryjcqbsb'].map(id =>
    'https://www.meetup.com/abc/events/' + id + '/'));
  assert.equal(rows[0].startAt, Date.parse('2027-01-02T23:30:00Z'));
  assert.equal(rows[0].endAt, Date.parse('2027-01-03T01:00:00Z'));
  assert.equal(rows[1].startAt, Date.parse('2027-01-10T08:00:00Z'));
});

test('Only the newest public revision is shown and completed listings expire', () => {
  const feed = calendar(event(...sample, 'UID:1', 'SEQUENCE:1'), event('UID:1','SEQUENCE:2','STATUS:CANCELLED'),
    event(...sample,'CLASS:PRIVATE'), event(...sample,'CLASS:CONFIDENTIAL'), event(...sample,'STATUS:CANCELED'),
    event(...sample,'DTSTART:20261219T230000Z','DTEND:20261220T000000Z'),
    event(...sample,'DTSTART:20270230T230000Z'), event(...sample,'DTSTART;TZID=Invalid/Q:20270101T110000'));
  assert.deepEqual(parseCalendar(feed, luma), []);
  assert.deepEqual(parseCalendar(calendar('METHOD:CANCEL',event(...sample)), luma), []);
  assert.equal(parseCalendar(calendar(event(...sample), event(...sample)), luma).length, 1);
});

test('Only an individual event on the selected platform is linked', () => {
  const urls = ['http://luma.com/abc', 'https://luma.com.attacker.test/a', 'https://example.com@luma.com/a',
    'javascript:alert(1)', 'https://luma.com/', 'https://luma.com:8080/a', 'https://luma.com/a/more',
    'https://www.meetup.com/abc/events/123456789/'];
  assert.deepEqual(parseCalendar(calendar(...urls.map(url => event(...sample, 'URL:' + url))), luma), []);
  assert.deepEqual(parseCalendar(calendar(event(...sample, 'URL:https://www.meetup.com/abc/events/ical/')), meetup), []);
});

test('Reject unexpected or truncated responses, accept an empty calendar', () => {
  for (const body of ['<html>Login</html>', 'BEGIN:VCALENDAR', calendar('BEGIN:VEVENT'), calendar('END:VEVENT'),
    calendar('not a calendar'), calendar('BEGIN:VEVENT', 'BEGIN:VALARM', 'END:VEVENT')]) {
    assert.throws(() => parseCalendar(body, luma), /Invalid or incomplete/);
  }
  assert.deepEqual(parseCalendar(calendar(), luma), []);
});

test('An all-day event ends at the next local midnight even when the clocks change', () => {
  const [row] = parseCalendar(calendar('X-WR-TIMEZONE:America/Toronto',
    event('DTSTART;VALUE=DATE:20270314', ...sample.slice(1))), luma);
  assert.equal(row.startAt, Date.parse('2027-03-14T05:00:00Z'));
  assert.equal(row.endAt, Date.parse('2027-03-15T04:00:00Z'));
});
