/**
 * Minimal iCalendar (.ics) builder — downloads a single VEVENT that
 * opens straight into Outlook (or Apple/Google Calendar) as an event
 * the organizer can save and invite from. Times are written with
 * TZID=America/Chicago plus an embedded VTIMEZONE, so the event stays
 * correct across DST.
 */

const VTIMEZONE_CHICAGO = [
  'BEGIN:VTIMEZONE',
  'TZID:America/Chicago',
  'BEGIN:STANDARD',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0600',
  'TZNAME:CST',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'TZOFFSETFROM:-0600',
  'TZOFFSETTO:-0500',
  'TZNAME:CDT',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
].join('\r\n')

function icsEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

function stampUtc(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

export interface IcsEventInput {
  uid: string
  title: string
  /** ISO date, e.g. "2026-12-16" */
  dateIso: string
  /** "HH:MM" local Central time */
  startTime: string
  endTime: string
  location?: string
  description?: string
}

export function buildEventIcs(ev: IcsEventInput): string {
  const d = ev.dateIso.replace(/-/g, '')
  const t = (hm: string) => `${d}T${hm.replace(':', '')}00`
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//WCEMS Employee Portal//Test Scheduling//EN',
    'METHOD:PUBLISH',
    VTIMEZONE_CHICAGO,
    'BEGIN:VEVENT',
    `UID:${icsEscape(ev.uid)}@employee.wallercountyems.com`,
    `DTSTAMP:${stampUtc()}`,
    `DTSTART;TZID=America/Chicago:${t(ev.startTime)}`,
    `DTEND;TZID=America/Chicago:${t(ev.endTime)}`,
    `SUMMARY:${icsEscape(ev.title)}`,
    ...(ev.location ? [`LOCATION:${icsEscape(ev.location)}`] : []),
    ...(ev.description ? [`DESCRIPTION:${icsEscape(ev.description)}`] : []),
    'STATUS:CONFIRMED',
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Reminder',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.join('\r\n')
}

export function downloadIcs(filename: string, ics: string): void {
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.ics') ? filename : `${filename}.ics`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
