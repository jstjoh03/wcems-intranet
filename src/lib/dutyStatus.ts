import type { ShiftLetter } from '@/types'
import { getCurrentShift } from '@/composables/useShift'

/**
 * Duty status derived from the B → C → A 48-hour rotation (useShift's
 * anchor math) — no schedule-module access needed, so the directory can
 * show it to everyone. Part-time/office people without a shift letter
 * simply have no duty status.
 */

/** The next calendar day (after today) this shift letter is on duty. */
export function nextOnDutyDate(shift: ShiftLetter, from: Date = new Date()): Date {
  for (let i = 1; i <= 6; i++) {
    const d = new Date(from.getTime() + i * 86_400_000)
    if (getCurrentShift(d).shift === shift) return d
  }
  /* 6-day cycle covers every letter; defensive fallback. */
  return from
}

export function fmtDutyDate(d: Date): string {
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

export interface DutyStatus {
  onDuty: boolean
  /** "On duty · Day 2" or "Next on Wed, Dec 3"; null when no shift letter. */
  label: string | null
  /** Just the next-on date label, for detail rows. */
  nextOn: string | null
}

export function dutyStatusFor(shift: ShiftLetter | null, now: Date = new Date()): DutyStatus {
  if (!shift) return { onDuty: false, label: null, nextOn: null }
  const current = getCurrentShift(now)
  if (current.shift === shift) {
    return {
      onDuty: true,
      label: `On duty · Day ${current.day}`,
      nextOn: 'On now',
    }
  }
  const next = fmtDutyDate(nextOnDutyDate(shift, now))
  return { onDuty: false, label: `Next on ${next}`, nextOn: next }
}
