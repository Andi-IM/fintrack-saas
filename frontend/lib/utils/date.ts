/**
 * Formats an ISO date string to a datetime-local input value (YYYY-MM-DDTHH:MM).
 * Returns the original string if the input is not a valid date.
 */
export function formatDateForInput(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const JAKARTA_TIME_ZONE = 'Asia/Jakarta'

/**
 * Formats an ISO timestamp to a datetime-local value in Asia/Jakarta (WIB) so
 * the input never shows a UTC instant as if it were the user's local time.
 */
export function toJakartaDateTimeInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: JAKARTA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}T${pick('hour')}:${pick('minute')}`
}

/** Parses a datetime-local value entered in Asia/Jakarta (WIB) into an ISO timestamp. */
export function jakartaDateTimeInputToIso(value: string): string | undefined {
  if (!value) return undefined
  const date = new Date(`${value}:00+07:00`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/**
 * Gets the browser's current timezone offset formatted as an ISO 8601 offset (e.g. +07:00 or -05:00).
 */
export function getBrowserTimezoneOffset(): string {
  const offsetMinutes = new Date().getTimezoneOffset()
  const absOffset = Math.abs(offsetMinutes)
  const hours = String(Math.floor(absOffset / 60)).padStart(2, '0')
  const mins = String(absOffset % 60).padStart(2, '0')
  return `${offsetMinutes <= 0 ? '+' : '-'}${hours}:${mins}`
}
