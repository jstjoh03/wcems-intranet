<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import TimeSelect24 from '@/components/primitives/TimeSelect24.vue'
import {
  useSchedule,
  platoonFor,
  payPeriodFor,
  addDaysIso,
  hhmm,
  tsMs,
  personSortKey,
  OFF_LABELS,
  REQ_TYPE_LABELS,
  BALANCE_TOL_MS,
  type HoursWarning,
  type OpenSeatInfo,
  type SchedRequest,
  type VerificationRow,
} from '@/composables/useSchedule'
import { useScheduleEditor } from '@/composables/useScheduleEditor'

/**
 * The scheduling module's shared modals, rendered ONCE in ScheduleView.
 * Every calendar view opens them via useScheduleEditor(), so clicking a
 * person / open seat / student / event works the same on Month, Day,
 * Week, and Pay-period boards:
 *  - slot modal: crew pickup requests (with hour-threshold warnings) and
 *    the Chief's direct assign (unavailability + hours conflict overlay)
 *  - person modal: the Chief's day editor (off / remove / move / replace)
 *  - student modal: edit label, note, times, or remove a ride-along
 *  - event modal: per-event notes, slot management, delete
 *  - add modals: event / day note / student from any view
 */

const sched = useSchedule()
const editor = useScheduleEditor()

const busy = ref(false)
const err = ref<string | null>(null)
const notice = ref<string | null>(null)
let noticeTimer: number | undefined

function flash(msg: string): void {
  notice.value = msg
  if (noticeTimer) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => (notice.value = null), 4000)
}

function toInput(hhmm4: string): string {
  return `${hhmm4.slice(0, 2)}:${hhmm4.slice(2)}`
}

function fmtLong(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })
}

function fmtShort(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

// ── conflict overlay (unavailability + hour thresholds) ──────────────

const conflict = ref<{
  title: string
  items: string[]
  leaveOpen: boolean
  proceed: () => Promise<void>
  /** When set, these replace "Schedule anyway" — each is a distinct
   *  resolution (rotation swap vs. leave-the-old-seat-open). */
  choices?: { label: string; run: () => Promise<void> }[]
} | null>(null)

async function conflictProceed(): Promise<void> {
  if (!conflict.value) return
  busy.value = true
  await conflict.value.proceed()
  busy.value = false
}

async function conflictChoice(run: () => Promise<void>): Promise<void> {
  busy.value = true
  await run()
  busy.value = false
}

/** Double-booking + unavailability + would-be hours (and, with a seat,
 *  P2-clearance / crew-minimum advisories) for scheduling `userId`
 *  into a window. */
async function gatherConflicts(
  userId: string,
  dateIso: string,
  from: string,
  until: string,
  seatId?: string | null,
): Promise<string[]> {
  const name = sched.personById.value.get(userId)?.fullName ?? 'This member'
  const [un, info, qual] = await Promise.all([
    sched.checkUnavailable(userId, dateIso),
    sched.hoursCheckWindow(userId, dateIso, from, until, name),
    seatId
      ? sched.qualWarnings(userId, seatId, { dateIso }, name)
      : Promise.resolve([]),
  ])
  const items: string[] = []
  for (const o of sched.dayOverlaps(userId, dateIso, from, until)) {
    items.push(
      `${name} already works ${o.label} ${o.window} that day — this would double-book them.`,
    )
  }
  if (un) {
    items.push(
      `${name} marked ${fmtLong(dateIso)} unavailable${un.reason ? ` — "${un.reason}"` : ''}. Scheduling them anyway overrides that.`,
    )
  }
  for (const w of info.warnings) items.push(w.message)
  for (const w of qual) items.push(w.message)
  return items
}

// ── open seat / event slot modal ─────────────────────────────────────

const slotFrom = ref('06:00')
const slotUntil = ref('06:00')
const slotComments = ref('')
const slotAssignee = ref('')
const pickupWarn = ref<HoursWarning[] | null>(null)

watch(editor.slot, (s) => {
  if (!s) return
  slotFrom.value = toInput(s.start)
  slotUntil.value = toInput(s.end)
  slotComments.value = ''
  slotAssignee.value = ''
  pickupWarn.value = null
  err.value = null
  void loadSlotPickups(s)
})

/* Admins opening an open seat see who has already asked for it — name,
   when they asked, and their hours picture, so the drawer answers "who
   should get this?" without a trip to the queue (Justin, 2026-09-24). */
interface SlotPickup {
  id: string
  name: string
  submitted: string
  line: string
  warnings: HoursWarning[]
}
const slotPickups = ref<SlotPickup[]>([])

async function loadSlotPickups(s: { dateIso: string; seatId: string | null; entryId?: string | null }) {
  slotPickups.value = []
  if (!sched.canEdit.value) return
  const matches = sched.requests.value
    .filter(
      (r) =>
        r.type === 'pickup' &&
        r.status === 'pending' &&
        (s.entryId ? r.entryId === s.entryId : r.workDate === s.dateIso && r.seatId === s.seatId),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const out: SlotPickup[] = []
  for (const r of matches) {
    const who = sched.personById.value.get(r.requesterId)
    let line = ''
    let warnings: HoursWarning[] = []
    if (r.workDate && r.startAt && r.endAt) {
      const info = await sched.hoursCheck(
        r.requesterId,
        [{ dateIso: r.workDate, startAt: r.startAt, endAt: r.endAt }],
        who?.fullName ?? 'They',
      )
      line = `${info.weekHours}h week · ${info.periodHours}h period · ${info.consecutiveHours}h consecutive`
      warnings = info.warnings
    }
    out.push({
      id: r.id,
      name: who?.fullName ?? 'Unknown',
      submitted: new Date(r.createdAt).toLocaleString('en-US', {
        timeZone: 'America/Chicago',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
      line,
      warnings,
    })
  }
  slotPickups.value = out
}

function slotWarnShort(w: HoursWarning): string {
  if (w.code === 'weekly') return `${w.hours}h week`
  if (w.code === 'ot') return 'Overtime'
  if (w.code === 'consecutive' || w.code === 'consecutive_confirm') return `${w.hours}h consecutive`
  return w.code
}

watch([slotFrom, slotUntil], () => {
  pickupWarn.value = null
})

const pickupHasConfirm = computed(() =>
  (pickupWarn.value ?? []).some((w) => w.code === 'consecutive_confirm'),
)

async function submitPickup(): Promise<void> {
  const s = editor.slot.value
  if (!s || busy.value) return
  busy.value = true
  err.value = null
  // First pass: compute hour-threshold warnings and make the requester
  // acknowledge them; the acknowledged set is stored on the request so
  // the Chief sees exactly what the crew member saw.
  if (pickupWarn.value === null) {
    const me = sched.myUserId.value
    if (me) {
      const info = await sched.hoursCheckWindow(me, s.dateIso, slotFrom.value, slotUntil.value, 'You')
      if (info.warnings.length > 0) {
        pickupWarn.value = info.warnings
        busy.value = false
        return
      }
    }
    pickupWarn.value = []
  }
  const e = await sched.createPickupRequest({
    dateIso: s.dateIso,
    seatId: s.seatId,
    entryId: s.entryId,
    from: slotFrom.value,
    until: slotUntil.value,
    comments: slotComments.value,
    positionLabel: s.label,
    warnings: pickupWarn.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Pickup request submitted — pending approval.')
}

async function assignDirect(): Promise<void> {
  const s = editor.slot.value
  if (!s || !slotAssignee.value || busy.value) return
  busy.value = true
  const items = await gatherConflicts(slotAssignee.value, s.dateIso, slotFrom.value, slotUntil.value, s.seatId)
  if (items.length > 0) {
    const who = sched.personById.value.get(slotAssignee.value)?.fullName ?? 'This member'
    conflict.value = {
      title: `Before you schedule ${who}`,
      items,
      leaveOpen: false,
      /* Calls the unguarded worker, NOT assignDirect — conflictProceed
         holds `busy` while running this, and assignDirect's re-entry
         guard would silently no-op (Rhonda's bug: "Schedule anyway"
         bounced her back to the assign modal without assigning). */
      proceed: async () => {
        await applyAssign()
      },
    }
    busy.value = false
    return
  }
  await applyAssign()
  busy.value = false
}

/** The actual assignment write — no busy guard so the conflict
 *  overlay's proceed can run it. */
async function applyAssign(): Promise<void> {
  const s = editor.slot.value
  if (!s || !slotAssignee.value) return
  err.value = null
  let e: string | null
  if (s.seatId) {
    e = await sched.assignOpenSeat({
      dateIso: s.dateIso,
      seatId: s.seatId,
      entryId: s.entryId,
      userId: slotAssignee.value,
      from: slotFrom.value,
      until: slotUntil.value,
    })
  } else if (s.entryId) {
    e = await sched.assignEventSlot(s.entryId, slotAssignee.value)
  } else {
    e = 'Nothing to assign.'
  }
  conflict.value = null
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Assigned.')
}

// ── Chief person day-edit modal ──────────────────────────────────────

type EditAction = '' | 'retime' | 'off' | 'remove' | 'move' | 'replace'
const editAction = ref<EditAction>('')
const editOffType = ref('vacation')
const editFrom = ref('06:00')
const editUntil = ref('06:00')
const editScope = ref<'day' | 'permanent'>('day')
const editReplaceWith = ref('')
const editMoveTo = ref('')
const editOpenSeats = ref<OpenSeatInfo[]>([])
const editLeaveBal = ref<number | null>(null)
const editOffArm = ref(false)

/* Balance context for the paid mark-off: the admin may go negative,
   but only past a warning and a second click. */
watch([editor.person, editOffType], async ([pv, ot]) => {
  editLeaveBal.value = null
  editOffArm.value = false
  if (!pv || (ot !== 'vacation' && ot !== 'sick')) return
  const proj = await sched.projectedLeaveBalance(pv.userId, ot as 'vacation' | 'sick', pv.dateIso)
  editLeaveBal.value = proj.projected
})
const editOffHours = computed(() => {
  const [fh, fm] = editFrom.value.split(':').map(Number)
  const [uh, um] = editUntil.value.split(':').map(Number)
  const mins = (uh * 60 + um - (fh * 60 + fm) + 1440) % 1440
  return (mins === 0 ? 1440 : mins) / 60
})
const editLeaveShort = computed(
  () => editLeaveBal.value !== null && editOffHours.value > editLeaveBal.value + 0.01,
)

watch(editor.person, (p) => {
  if (!p) return
  editAction.value = ''
  editOffType.value = 'vacation'
  editFrom.value = toInput(p.start)
  editUntil.value = toInput(p.end)
  editScope.value = 'day'
  editReplaceWith.value = ''
  editMoveTo.value = ''
  conflict.value = null
  err.value = null
  editOpenSeats.value = sched.openSeatsFor(p.dateIso).filter((s) => s.seatId !== p.seatId)
})

/* Picking a move target prefills the window with the target's open
   hours — editable, so a 12-hour ride-up moves just those hours and
   the rest of the shift stays (Justin/Rhonda, 2026-09-28). */
watch(editMoveTo, () => {
  const t = editOpenSeats.value.find((s) => `${s.seatId}|${s.entryId ?? ''}` === editMoveTo.value)
  if (t) {
    editFrom.value = toInput(t.start)
    editUntil.value = toInput(t.end)
  }
})

/* Removing from an EXTRA (optional) seat empties it for the day
   instead of posting open — the remove panel says which it will do. */
const removeSeatIsExtra = computed(() => {
  const p = editor.person.value
  return p ? sched.seats.value.find((s) => s.id === p.seatId)?.extra === true : false
})

/* Every scheduled row this person holds on this seat today. More than
   one means duplicate coverage left behind by re-seating churn (the
   Chief triple-assigned DeLany on S201 10/31 filling stray opens) —
   the modal then lists the rows with one-click deletes. removeEntry
   skips its reopen logic for windows another row still spans, so
   deleting a duplicate never posts a phantom open. */
const personRows = computed(() => {
  const ctx = editor.person.value
  if (!ctx) return []
  return sched.entries.value
    .filter(
      (e) =>
        e.workDate === ctx.dateIso &&
        e.seatId === ctx.seatId &&
        e.userId === ctx.userId &&
        e.status === 'scheduled' &&
        e.kind !== 'timeoff',
    )
    .sort((a, b) => tsMs(a.startAt) - tsMs(b.startAt))
})

const dupArm = ref<string | null>(null)

async function deleteDupRow(entryId: string): Promise<void> {
  if (dupArm.value !== entryId) {
    dupArm.value = entryId
    return
  }
  dupArm.value = null
  busy.value = true
  err.value = null
  const e = await sched.removeEntry(entryId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Row deleted.')
  if (personRows.value.length <= 1) editor.closeAll()
}

async function runEdit(): Promise<void> {
  const ctx = editor.person.value
  if (!ctx) return
  if (
    editAction.value === 'off' &&
    (editOffType.value === 'vacation' || editOffType.value === 'sick') &&
    editLeaveShort.value &&
    !editOffArm.value
  ) {
    editOffArm.value = true
    return
  }
  busy.value = true
  err.value = null
  let e: string | null = null
  try {
    if (editAction.value === 'retime') {
      e = await sched.dayRetime({
        dateIso: ctx.dateIso,
        seatId: ctx.seatId,
        userId: ctx.userId,
        from: editFrom.value,
        until: editUntil.value,
      })
    } else if (editAction.value === 'off') {
      e = await sched.dayMarkOff({
        dateIso: ctx.dateIso,
        seatId: ctx.seatId,
        userId: ctx.userId,
        offType: editOffType.value,
        from: editFrom.value,
        until: editUntil.value,
      })
    } else if (editAction.value === 'remove') {
      if (editScope.value === 'permanent') {
        e = await sched.assignRotation(ctx.seatId, platoonFor(ctx.dateIso), null, ctx.dateIso)
        // template change covers rotation days; entry-backed today needs
        // the day-scope removal too
        if (!e && sched.holdsViaOverride(ctx.userId, ctx.seatId, ctx.dateIso)) {
          e = await sched.dayRemove({ dateIso: ctx.dateIso, seatId: ctx.seatId, userId: ctx.userId })
        }
      } else {
        e = await sched.dayRemove({ dateIso: ctx.dateIso, seatId: ctx.seatId, userId: ctx.userId })
      }
    } else if (editAction.value === 'move') {
      const target = editOpenSeats.value.find(
        (s) => `${s.seatId}|${s.entryId ?? ''}` === editMoveTo.value,
      )
      if (!target) e = 'Pick an open seat to move them to.'
      else {
        e = await sched.dayMove({
          dateIso: ctx.dateIso,
          fromSeatId: ctx.seatId,
          toSeatId: target.seatId,
          toEntryId: target.entryId,
          userId: ctx.userId,
          from: editFrom.value,
          until: editUntil.value,
        })
      }
    } else if (editAction.value === 'replace') {
      if (!editReplaceWith.value) {
        e = 'Pick a replacement.'
      } else {
        const who = sched.personById.value.get(editReplaceWith.value)?.fullName ?? 'This member'
        const items = await gatherConflicts(
          editReplaceWith.value,
          ctx.dateIso,
          editFrom.value,
          editUntil.value,
          ctx.seatId,
        )
        // Permanent replace: if the replacement already holds a rotation
        // seat, Save becomes a choice — swap the two people, or move
        // them here and leave their old seat open.
        const rc =
          editScope.value === 'permanent'
            ? sched.findRotationClashes(
                editReplaceWith.value,
                ctx.seatId,
                platoonFor(ctx.dateIso),
                ctx.dateIso,
              )[0]
            : undefined
        if (rc) {
          const outgoing = sched.personById.value.get(ctx.userId)?.fullName ?? 'The current holder'
          conflict.value = {
            title: `Before you schedule ${who}`,
            items: [
              ...items,
              `${who} currently holds ${rc.seatTitle} on ${rc.platoon} Shift — one person can't hold two rotation seats.`,
            ],
            leaveOpen: false,
            proceed: async () => {},
            choices: [
              {
                label: `Swap the two — ${outgoing} takes ${rc.seatTitle} (${rc.platoon} Shift)`,
                run: () => applyReplaceResolved('swap'),
              },
              {
                label: `Move ${who} here only — leave ${rc.seatTitle} open`,
                run: () => applyReplaceResolved('open'),
              },
            ],
          }
          busy.value = false
          return
        }
        if (items.length > 0) {
          conflict.value = {
            title: `Before you schedule ${who}`,
            items,
            leaveOpen: true,
            proceed: async () => {
              await applyReplace()
            },
          }
          busy.value = false
          return
        }
        await applyReplace()
        busy.value = false
        return
      }
    }
  } finally {
    busy.value = false
  }
  if (e) {
    err.value = e
    return
  }
  finishPersonEdit(ctx)
}

/** Shared close for the person day-edit flows: if the edit left this
 *  rotation holder's day unaccounted (worked + off + traded < their
 *  template window), open Record-time-off prefilled with the gap
 *  instead of closing silently — the 9/15 hole, caught at the moment
 *  it's made (Justin, 2026-09-29). */
function finishPersonEdit(
  ctx: { dateIso: string; userId: string; personName: string },
  doneMsg = 'Done.',
): void {
  const led = sched.dayLedgerFor(ctx.userId, ctx.dateIso)
  if (led && led.shortMs >= BALANCE_TOL_MS) {
    const [gf, gu] = led.gapLabels[0].split('–')
    flash(`Done — ${(led.shortMs / 3_600_000).toFixed(1)}h of ${ctx.personName}'s day is now unaccounted.`)
    editor.openAdd(ctx.dateIso, 'timeoff', null, ctx.userId, hhmmColon(gf), hhmmColon(gu))
    return
  }
  editor.closeAll()
  flash(doneMsg)
}

async function applyReplace(): Promise<void> {
  const ctx = editor.person.value
  if (!ctx) return
  let e: string | null
  if (editScope.value === 'permanent') {
    e = await sched.assignRotation(
      ctx.seatId,
      platoonFor(ctx.dateIso),
      editReplaceWith.value,
      ctx.dateIso,
    )
    // entry-backed today: also swap the day's rows
    if (!e && sched.holdsViaOverride(ctx.userId, ctx.seatId, ctx.dateIso)) {
      e = await sched.dayReplace({
        dateIso: ctx.dateIso,
        seatId: ctx.seatId,
        fromUserId: ctx.userId,
        toUserId: editReplaceWith.value,
        from: '06:00',
        until: '06:00',
      })
    }
  } else {
    e = await sched.dayReplace({
      dateIso: ctx.dateIso,
      seatId: ctx.seatId,
      fromUserId: ctx.userId,
      toUserId: editReplaceWith.value,
      from: editFrom.value,
      until: editUntil.value,
    })
  }
  if (e) {
    err.value = e
    return
  }
  conflict.value = null
  finishPersonEdit(ctx)
}

/** Permanent replace where the replacement holds another rotation seat:
 *  one stroke moves them here and settles their old seat per the choice. */
async function applyReplaceResolved(resolution: 'swap' | 'open'): Promise<void> {
  const ctx = editor.person.value
  if (!ctx) return
  let e = await sched.assignRotationResolved(
    ctx.seatId,
    platoonFor(ctx.dateIso),
    editReplaceWith.value,
    ctx.dateIso,
    resolution,
  )
  // entry-backed today: also swap the day's rows (template covers the
  // rotation days that render from it)
  if (!e && sched.holdsViaOverride(ctx.userId, ctx.seatId, ctx.dateIso)) {
    e = await sched.dayReplace({
      dateIso: ctx.dateIso,
      seatId: ctx.seatId,
      fromUserId: ctx.userId,
      toUserId: editReplaceWith.value,
      from: '06:00',
      until: '06:00',
    })
  }
  if (e) {
    err.value = e
    return
  }
  conflict.value = null
  finishPersonEdit(ctx)
}

async function conflictLeaveOpen(): Promise<void> {
  const ctx = editor.person.value
  if (!ctx) return
  busy.value = true
  // open only the window the blocked replace was for, not the whole day
  const e = await sched.dayOpenWindow({
    dateIso: ctx.dateIso,
    seatId: ctx.seatId,
    userId: ctx.userId,
    from: editFrom.value,
    until: editUntil.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  conflict.value = null
  finishPersonEdit(ctx, 'Seat posted as open.')
}

// ── approved extra-hours editor ──────────────────────────────────────

const exFrom = ref('06:00')
const exUntil = ref('06:00')
const exArm = ref(false)

watch(editor.extra, (x) => {
  if (!x) return
  exFrom.value = toInput(x.start)
  exUntil.value = toInput(x.end)
  exArm.value = false
  err.value = null
})

async function saveExtra(): Promise<void> {
  const x = editor.extra.value
  if (!x || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.updateEntryWindow(x.entryId, x.dateIso, exFrom.value, exUntil.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Extra hours updated.')
}

async function removeExtra(): Promise<void> {
  const x = editor.extra.value
  if (!x || busy.value) return
  if (!exArm.value) {
    exArm.value = true
    return
  }
  busy.value = true
  const e = await sched.removeEntry(x.entryId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash(x.canUnassign ? 'Seat removed.' : 'Extra hours removed.')
}

/** Rider seats: clear the person, keep the seat posted open. */
async function unassignExtra(): Promise<void> {
  const x = editor.extra.value
  if (!x || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.assignEventSlot(x.entryId, null)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Unassigned — the seat is open again.')
}

// ── student modal ────────────────────────────────────────────────────

const stLabel = ref('')
const stNote = ref('')
const stFrom = ref('06:00')
const stUntil = ref('18:00')
const stArm = ref(false)

watch(editor.student, (s) => {
  if (!s) return
  stLabel.value = s.label
  stNote.value = s.note
  stFrom.value = toInput(s.start)
  stUntil.value = toInput(s.end)
  stArm.value = false
  err.value = null
})

async function saveStudent(): Promise<void> {
  const s = editor.student.value
  if (!s || busy.value) return
  if (!stLabel.value.trim()) {
    err.value = 'School / program is required.'
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.updateStudentEntry({
    entryId: s.entryId,
    dateIso: s.dateIso,
    label: stLabel.value,
    note: stNote.value,
    from: stFrom.value,
    until: stUntil.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Student updated.')
}

async function removeStudent(): Promise<void> {
  const s = editor.student.value
  if (!s || busy.value) return
  if (!stArm.value) {
    stArm.value = true
    return
  }
  busy.value = true
  const e = await sched.removeEntry(s.entryId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Student removed.')
}

/** The details card needs the event date spelled out, Aladtec-style. */
const evInfoWhen = computed(() => {
  const i = editor.eventInfo.value
  if (!i) return ''
  const d = new Date(i.dateIso + 'T12:00:00')
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
  const hm = (t: string | null) => (t && t.length === 4 ? t.slice(0, 2) + ':' + t.slice(2) : '')
  return i.ev.start ? `${day} at ${hm(i.ev.start)} \u2013 ${hm(i.ev.end)}` : day
})
function manageFromInfo(): void {
  const i = editor.eventInfo.value
  if (!i) return
  editor.openEvent(i.dateIso, i.ev)
}

// ── event modal ──────────────────────────────────────────────────────

const evNotes = ref('')
const evLocation = ref('')
const evArm = ref(false)

watch(editor.eventEdit, (ev) => {
  if (!ev) return
  evNotes.value = ev.notes ?? ''
  evLocation.value = ev.location ?? ''
  evArm.value = false
  evRetimeId.value = null
  err.value = null
})

/** Live view of the event box (rows change as slots are managed). */
const eventBox = computed(() => {
  const ctx = editor.eventEdit.value
  if (!ctx) return null
  return sched.dayModel(ctx.dateIso).events.find((e) => e.label === ctx.label) ?? null
})

function eventListingArgs(): [string, string, string | null, string | null, string | null] | null {
  const ctx = editor.eventEdit.value
  if (!ctx) return null
  const box = eventBox.value
  // A box with no sched_events listing yet (imported history) gets one
  // created to hold the fields — default its times to the staffing rows.
  const rows = box?.rows ?? []
  const start = box?.start ?? ctx.start ?? rows[0]?.start ?? null
  const end = box?.end ?? ctx.end ?? rows[rows.length - 1]?.end ?? null
  return [ctx.dateIso, ctx.label, box?.eventId ?? ctx.eventId, start, end]
}

async function saveEventNotes(): Promise<void> {
  const args = eventListingArgs()
  if (!args || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.updateEventListing(...args, { notes: evNotes.value, location: evLocation.value })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Event details saved.')
}

async function toggleEventDouble(val: boolean): Promise<void> {
  const args = eventListingArgs()
  if (!args || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.updateEventListing(...args, { doubleTime: val })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash(val ? 'Marked double time.' : 'Marked regular pay.')
}

async function evAddSlot(title: string): Promise<void> {
  const ctx = editor.eventEdit.value
  if (!ctx || busy.value) return
  busy.value = true
  err.value = null
  const from = ctx.start ? toInput(ctx.start) : '06:00'
  const until = ctx.end ? toInput(ctx.end) : '06:00'
  const e = await sched.addEventSlot(ctx.dateIso, ctx.label, title, from, until)
  busy.value = false
  if (e) err.value = e
}

async function evUnassign(entryId: string | null): Promise<void> {
  if (!entryId || busy.value) return
  busy.value = true
  const e = await sched.assignEventSlot(entryId, null)
  busy.value = false
  if (e) err.value = e
}

/* Retime one staffing row in place (Justin, 2026-10-20 — assigned
   event times used to be view-only). */
const evRetimeId = ref<string | null>(null)
const evRetimeFrom = ref('06:00')
const evRetimeUntil = ref('18:00')

function evStartRetime(row: { entryId: string | null; start: string; end: string }): void {
  if (!row.entryId) return
  evRetimeId.value = row.entryId
  evRetimeFrom.value = toInput(row.start)
  evRetimeUntil.value = toInput(row.end)
}

async function evSaveRetime(): Promise<void> {
  const ctx = editor.eventEdit.value
  if (!ctx || !evRetimeId.value || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.updateEntryWindow(evRetimeId.value, ctx.dateIso, evRetimeFrom.value, evRetimeUntil.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  evRetimeId.value = null
  flash('Times updated.')
}

async function evRemoveRow(entryId: string | null): Promise<void> {
  if (!entryId || busy.value) return
  busy.value = true
  const e = await sched.removeEntry(entryId)
  busy.value = false
  if (e) err.value = e
}

async function evDelete(): Promise<void> {
  const ctx = editor.eventEdit.value
  if (!ctx || busy.value) return
  if (!evArm.value) {
    evArm.value = true
    return
  }
  busy.value = true
  const e = await sched.deleteEventBox(ctx.dateIso, ctx.label, eventBox.value?.eventId ?? ctx.eventId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Event deleted.')
}

// ── add modals (event / note / student) ──────────────────────────────

const aeLabel = ref('')
const aeFrom = ref('17:00')
const aeUntil = ref('21:00')
const aeMedics = ref(1)
const aeAttendants = ref(1)
const aeNotes = ref('')
const aeLocation = ref('')
const aeDouble = ref(true)

const noteText = ref('')
const noteUnit = ref('')
const noteRemind = ref(false)

const asProgram = ref('')
const asComment = ref('')
const asFrom = ref('06:00')
const asUntil = ref('18:00')
const asUnit = ref('')

const rsUnit = ref('')
const riderOptions = computed(() => sched.riderPositions())
const rsLabelChoice = ref<string>('Attendant') // '__other' = free text
const rsLabelCustom = ref('')
const rsCount = ref(1)
const rsFrom = ref('06:00')
const rsUntil = ref('06:00')
const rsStart = ref('')
const rsEnd = ref('')

watch(editor.add, (a) => {
  if (!a) return
  err.value = null
  aeLabel.value = aeNotes.value = ''
  aeFrom.value = '17:00'
  aeUntil.value = '21:00'
  aeMedics.value = 1
  aeAttendants.value = 1
  aeDouble.value = true
  noteText.value = ''
  noteUnit.value = ''
  noteRemind.value = false
  asProgram.value = asComment.value = ''
  asFrom.value = '06:00'
  asUntil.value = '18:00'
  asUnit.value = a.unitId ?? ''
  rsUnit.value = a.unitId ?? ''
  rsLabelChoice.value = riderOptions.value[0] ?? 'Attendant'
  rsLabelCustom.value = ''
  rsCount.value = 1
  rsFrom.value = '06:00'
  rsUntil.value = '06:00'
  rsStart.value = a.dateIso
  rsEnd.value = a.dateIso
})

function pickAdd(kind: 'event' | 'note' | 'student' | 'seat' | 'timeoff' | 'extra'): void {
  if (!editor.add.value) return
  if (kind === 'timeoff') {
    aoUser.value = editor.add.value.userId ?? ''
    aoType.value = 'sick'
    aoFrom.value = '06:00'
    aoUntil.value = '06:00'
  }
  if (kind === 'extra') initAddExtra(editor.add.value)
  editor.add.value.kind = kind
}

/* ── record time off directly (Chief, 2026-09-25) ────────────────────
   No request, no approval step, no board changes — for the member who
   left sick after their seat was already covered. My schedule hands a
   preselected person in; the month add menu offers a picker. */
const aoUser = ref('')
const aoType = ref('sick')
const aoFrom = ref('06:00')
const aoUntil = ref('06:00')
const aoBal = ref<{ vacation: number | null; sick: number | null }>({ vacation: null, sick: null })

const aoPeople = computed(() =>
  sched.allPeople.value
    .filter((p) => p.active)
    .sort((a, b) => personSortKey(a.fullName).localeCompare(personSortKey(b.fullName))),
)

watch(
  () => editor.add.value,
  (a) => {
    if (a && a.kind === 'timeoff') {
      aoUser.value = a.userId ?? ''
      aoType.value = 'sick'
      aoFrom.value = a.from ?? '06:00'
      aoUntil.value = a.until ?? '06:00'
    }
  },
)

/* Day-balance readout for the record-off drawer: a rotation holder's
   worked + off + traded-away hours should cover their template window
   (Justin, 2026-09-29). Live — updates as records land. */
const aoLedger = computed(() => {
  const a = editor.add.value
  if (!a || a.kind !== 'timeoff' || !aoUser.value) return null
  return sched.dayLedgerFor(aoUser.value, a.dateIso)
})
const hrs = (ms: number): string => (ms / 3_600_000).toFixed(1)

watch(aoUser, async (id) => {
  aoBal.value = { vacation: null, sick: null }
  if (!id) return
  const rows = await sched.fetchLeaveBalances(id)
  aoBal.value = {
    vacation: rows.find((b) => b.kind === 'vacation')?.balance ?? null,
    sick: rows.find((b) => b.kind === 'sick')?.balance ?? null,
  }
})

async function submitAssignOff(): Promise<void> {
  const a = editor.add.value
  if (!a || !aoUser.value || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.assignTimeOff(aoUser.value, a.dateIso, aoType.value, aoFrom.value, aoUntil.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  // Day balance: if their rotation day is still short, stay open with
  // the next gap prefilled instead of closing on an unbalanced day.
  const led = sched.dayLedgerFor(aoUser.value, a.dateIso)
  if (led && led.shortMs >= BALANCE_TOL_MS) {
    const [gf, gu] = led.gapLabels[0].split('–')
    aoFrom.value = hhmmColon(gf)
    aoUntil.value = hhmmColon(gu)
    flash(`Recorded — ${hrs(led.shortMs)}h of their day is still unaccounted.`)
    return
  }
  flash('Time off recorded.')
  editor.closeAll()
}

/* ── record extra hours directly (Justin, 2026-10-20) ────────────────
   The admin twin of the extra-hours request: no request, no approval
   step. Reached from the month add menu and the My-schedule button,
   with the viewed member preselected. Start and end carry their own
   dates so overnight and multi-day windows (deployments) are explicit. */
const axUser = ref('')
const axDate = ref('')
const axEndDate = ref('')
const axFrom = ref('06:00')
const axUntil = ref('18:00')
const axUnit = ref('')
const axType = ref('regular')
const axNote = ref('')

function initAddExtra(a: { dateIso: string; userId: string | null }): void {
  axUser.value = a.userId ?? ''
  axDate.value = a.dateIso
  axEndDate.value = a.dateIso
  axFrom.value = '06:00'
  axUntil.value = '18:00'
  axUnit.value = ''
  axType.value = 'regular'
  axNote.value = ''
}

watch(
  () => editor.add.value,
  (a) => {
    if (a && a.kind === 'extra') initAddExtra(a)
  },
)

/* keep the end date sensible as they type — an until at or before the
   from crosses midnight (same rule as the request form) */
watch([axDate, axFrom, axUntil], () => {
  if (!axDate.value) return
  axEndDate.value = axUntil.value <= axFrom.value ? addDaysIso(axDate.value, 1) : axDate.value
})

/* Live hour/overlap warnings for the direct booking — the admin twin of
   the request-form check (Justin, 2026-11-12: Sarah Reyes' stay-late was
   hand-booked onto a day she was already scheduled and the export
   absorbed it). Non-blocking: admins can still book anything, but they
   see it. */
const axWarn = ref<HoursWarning[]>([])
let axWarnTimer: number | undefined
watch([axUser, axDate, axEndDate, axFrom, axUntil], () => {
  axWarn.value = []
  window.clearTimeout(axWarnTimer)
  if (!axUser.value || !axDate.value) return
  const snapshot = `${axUser.value}|${axDate.value}|${axEndDate.value}|${axFrom.value}|${axUntil.value}`
  axWarnTimer = window.setTimeout(async () => {
    const name = sched.personById.value.get(axUser.value)?.fullName ?? 'They'
    const info = await sched.hoursCheckWindow(
      axUser.value, axDate.value, axFrom.value, axUntil.value, name, axEndDate.value || null,
    )
    const still = `${axUser.value}|${axDate.value}|${axEndDate.value}|${axFrom.value}|${axUntil.value}`
    if (still === snapshot) axWarn.value = info.warnings
  }, 450)
})

function axApplySuggest() {
  const s = axWarn.value.find((w) => w.suggest)?.suggest
  if (!s) return
  axDate.value = s.dateIso
  axFrom.value = s.from
  axUntil.value = s.until
  axEndDate.value = s.endDateIso
}

/** Time-type choices: the built-ins plus Deployment and any custom pay
 *  categories from Setup. */
const timeTypeOptions = computed(() => sched.extraTimeTypes())

async function submitAddExtra(): Promise<void> {
  const a = editor.add.value
  if (!a || !axUser.value || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.addExtraHours({
    userId: axUser.value,
    dateIso: axDate.value || a.dateIso,
    endDateIso: axEndDate.value || axDate.value || a.dateIso,
    from: axFrom.value,
    until: axUntil.value,
    unitId: axUnit.value || null,
    timeType: axType.value,
    note: axNote.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Extra hours recorded.')
  editor.closeAll()
}

/* ── edit an existing time-off record (Chief, 2026-09-25) ────────────
   Clicked from any board's Time Off box: retime it, change the type,
   or delete it. Deletion goes through removeEntry, which also
   auto-voids the approved request the record came from. */
const OFF_TYPES = ['vacation', 'sick', 'unpaid', 'bereavement', 'deployment']
const toType = ref('sick')
const toFrom = ref('06:00')
const toUntil = ref('06:00')
const toConfirmDelete = ref(false)

function hhmmColon(s: string): string {
  return /^\d{4}$/.test(s) ? `${s.slice(0, 2)}:${s.slice(2)}` : s
}

watch(
  () => editor.timeOff.value,
  (t) => {
    toConfirmDelete.value = false
    if (t) {
      toType.value = t.offType && OFF_TYPES.includes(t.offType) ? t.offType : 'sick'
      toFrom.value = hhmmColon(t.start)
      toUntil.value = hhmmColon(t.end)
    }
  },
)

async function saveTimeOffEdit(): Promise<void> {
  const t = editor.timeOff.value
  if (!t || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.updateTimeOff(t.entryId, t.dateIso, toType.value, toFrom.value, toUntil.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  const led = t.userId ? sched.dayLedgerFor(t.userId, t.dateIso) : null
  if (led && led.shortMs >= BALANCE_TOL_MS) {
    flash(`Updated — ${t.name}'s day now has ${hrs(led.shortMs)}h unaccounted (${led.gapLabels.join(', ')}).`)
  } else {
    flash('Time off updated.')
  }
  editor.closeAll()
}

async function deleteTimeOffEdit(): Promise<void> {
  const t = editor.timeOff.value
  if (!t || busy.value) return
  if (!toConfirmDelete.value) {
    toConfirmDelete.value = true
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.removeEntry(t.entryId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  const led = t.userId ? sched.dayLedgerFor(t.userId, t.dateIso) : null
  if (led && led.shortMs >= BALANCE_TOL_MS) {
    flash(`Removed — ${t.name}'s day now has ${hrs(led.shortMs)}h unaccounted (${led.gapLabels.join(', ')}).`)
  } else {
    flash('Time off removed — balance restored.')
  }
  editor.closeAll()
}

/* ── per-truck attestation drawer (Justin, 2026-09-28) ───────────────
   One row per truck per work date — per truck because S201 may not
   know about a change on S202's side of the county. Supervisors
   confirm each unit's roster matched who actually worked; a flag
   takes a note and files a discrepancy for the schedulers. */
const attRows = ref<VerificationRow[]>([])
const attFlagUnit = ref<string | null>(null)
const attNote = ref('')
const attBusyUnit = ref<string | null>(null)
/* Unit whose EXISTING attestation is being amended (late call after a
   "roster matched" attest). Distinct from attFlagUnit, which is the
   first-time flag form on an unattested truck. */
const attEditUnit = ref<string | null>(null)

const canAttest = computed(() => sched.canEdit.value || sched.level.value === 'supervisor')

/** Editors touch any attestation; a supervisor only their own. */
function canAmendRow(v: VerificationRow): boolean {
  return (
    sched.canEdit.value ||
    (v.userId === sched.myUserId.value && sched.level.value === 'supervisor')
  )
}

const attUnits = computed(() => {
  const a = editor.attest.value
  if (!a) return []
  return sched.dayModel(a.dateIso).units.map((um) => ({
    unit: um.unit,
    rows: um.seats.flatMap((sm) =>
      sm.rows.map((r, i) => ({
        key: `${sm.seat.id}-${i}`,
        text: `${sm.seat.label}: ${r.open ? 'Open' : r.name} · ${r.start} – ${r.end}`,
        open: r.open,
      })),
    ),
    state: attRows.value.find((v) => v.unitId === um.unit.id) ?? null,
  }))
})

const attDone = computed(() => attUnits.value.filter((u) => u.state).length)

async function loadAttest(): Promise<void> {
  const a = editor.attest.value
  if (!a) return
  // deep links can land outside the loaded board window
  if (a.dateIso < sched.rangeStart.value || a.dateIso > sched.rangeEnd.value) {
    await sched.loadRange(addDaysIso(a.dateIso, -7), addDaysIso(a.dateIso, 7))
  }
  attRows.value = await sched.fetchAttestDay(a.dateIso)
}

watch(
  () => editor.attest.value?.dateIso,
  (d) => {
    attFlagUnit.value = null
    attEditUnit.value = null
    attNote.value = ''
    attRows.value = []
    if (d) void loadAttest()
  },
  // immediate: deep links open the drawer BEFORE this component mounts
  // (it sits behind the shell's ready gate) — without it the watch
  // registers after the value is already set and never fires
  { immediate: true },
)

async function attestOne(unitId: string, flagged: boolean): Promise<void> {
  const a = editor.attest.value
  if (!a || attBusyUnit.value) return
  attBusyUnit.value = unitId
  err.value = null
  const e = await sched.attestTruck(a.dateIso, unitId, flagged, flagged ? attNote.value : '')
  attBusyUnit.value = null
  if (e) {
    err.value = e
    await loadAttest() // someone else may have gotten there first
    return
  }
  attFlagUnit.value = null
  attNote.value = ''
  await loadAttest()
}

async function attestUndo(rowId: string): Promise<void> {
  err.value = null
  const e = await sched.deleteVerification(rowId)
  if (e) {
    err.value = e
    return
  }
  attEditUnit.value = null
  await loadAttest()
}

function startAmend(unitId: string, state: VerificationRow): void {
  attFlagUnit.value = null
  attEditUnit.value = unitId
  attNote.value = state.note ?? ''
}

async function amendOne(state: VerificationRow, flagged: boolean): Promise<void> {
  if (!state.unitId || attBusyUnit.value) return
  attBusyUnit.value = state.unitId
  err.value = null
  const e = await sched.amendAttest(state, flagged, flagged ? attNote.value : '')
  attBusyUnit.value = null
  if (e) {
    err.value = e
    return
  }
  attEditUnit.value = null
  attNote.value = ''
  await loadAttest()
}

function attWho(v: VerificationRow): string {
  const n = sched.personById.value.get(v.userId)?.fullName ?? 'Unknown'
  const t = new Date(v.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const amended = Array.isArray(v.snapshot?.history) && (v.snapshot.history as unknown[]).length > 0
  return `${n} · ${t}${amended ? ' · amended' : ''}`
}

/* ── pay-period sign-off drawer ──────────────────────────────────────
   Crew approve their own hours before HR keys Paycom Monday morning;
   the crew-facing deadline is 10:00 Sunday. A dispute picks the day,
   carries a note into the discrepancy queue, and still records the
   sign-off row (as 'disputed') so the payroll board shows it. */
const soRows = ref<{ dateIso: string; window: string; hours: number; label?: string }[]>([])
const soTotal = ref(0)
const soLoaded = ref(false)
const soDone = ref<string | null>(null)
const soMode = ref<'review' | 'dispute'>('review')
const soDisputeDate = ref('')
const soDisputeNote = ref('')

const soPeriod = computed(() => {
  const s = editor.signoff.value
  return s ? payPeriodFor(s.periodEnd) : null
})

const soDates = computed(() => {
  if (!soPeriod.value) return []
  const out: string[] = []
  for (let d = soPeriod.value.start; d <= soPeriod.value.end; d = addDaysIso(d, 1)) out.push(d)
  return out
})

watch(
  () => editor.signoff.value?.periodEnd,
  async (pe) => {
    soLoaded.value = false
    soDone.value = null
    soMode.value = 'review'
    soDisputeDate.value = ''
    soDisputeNote.value = ''
    if (!pe || !soPeriod.value) return
    const res = await sched.fetchMyPeriodBreakdown(soPeriod.value)
    soRows.value = res.rows
    soTotal.value = res.total
    soLoaded.value = true
    if (res.error) err.value = res.error
  },
  // immediate: deep links set the drawer state before this mounts
  { immediate: true },
)

async function soApprove(): Promise<void> {
  if (!soPeriod.value || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.signoffPeriod(soPeriod.value, soTotal.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  soDone.value = 'approved'
  flash('Hours approved — payroll sees your sign-off.')
}

async function soDisputeSend(): Promise<void> {
  if (!soPeriod.value || busy.value) return
  if (!soDisputeDate.value || !soDisputeNote.value.trim()) {
    err.value = 'Pick the day and say what is wrong.'
    return
  }
  busy.value = true
  err.value = null
  let e = await sched.fileDiscrepancy({ workDate: soDisputeDate.value, note: soDisputeNote.value })
  if (!e) e = await sched.signoffPeriod(soPeriod.value, soTotal.value, true, soDisputeNote.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  soDone.value = 'disputed'
  flash('Sent — the schedulers will straighten it out before payroll.')
}

async function submitAddSeat(): Promise<void> {
  const a = editor.add.value
  if (!a || busy.value) return
  const label = rsLabelChoice.value === '__other' ? rsLabelCustom.value.trim() : rsLabelChoice.value
  if (!label) {
    err.value = 'Give the seat a position label.'
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.addRiderSeats({
    unitId: rsUnit.value,
    label,
    from: rsFrom.value,
    until: rsUntil.value,
    startDate: rsStart.value,
    endDate: rsEnd.value,
    count: rsCount.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Extra seat added — it shows open on the unit until filled.')
}

async function submitAddEvent(): Promise<void> {
  const a = editor.add.value
  if (!a) return
  if (!aeLabel.value.trim()) {
    err.value = 'Event name is required.'
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.addEvent({
    dateIso: a.dateIso,
    label: aeLabel.value.trim(),
    from: aeFrom.value,
    until: aeUntil.value,
    paramedicSlots: Math.max(0, aeMedics.value),
    attendantSlots: Math.max(0, aeAttendants.value),
    notes: aeNotes.value,
    location: aeLocation.value,
    doubleTime: aeDouble.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Event created.')
}

async function submitAddNote(): Promise<void> {
  const a = editor.add.value
  if (!a || !noteText.value.trim()) return
  busy.value = true
  err.value = null
  const e = await sched.addDayNote({
    dateIso: a.dateIso,
    unitId: noteUnit.value || null,
    note: noteText.value.trim(),
    includeInReminders: noteRemind.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Note saved.')
}

async function submitAddStudent(): Promise<void> {
  const a = editor.add.value
  if (!a) return
  if (!asProgram.value.trim()) {
    err.value = 'School / program is required.'
    return
  }
  if (!asUnit.value) {
    err.value = 'Pick the unit the student rides with.'
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.addStudent({
    dateIso: a.dateIso,
    unitId: asUnit.value,
    program: asProgram.value.trim(),
    comment: asComment.value.trim(),
    from: asFrom.value,
    until: asUntil.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  editor.closeAll()
  flash('Student added.')
}
// ── my-shift self-service (crew: time off / trade / giveaway) ───────

type MyShiftMode = 'menu' | 'off' | 'trade' | 'giveaway'
const msMode = ref<MyShiftMode>('menu')
const msOffType = ref('vacation')
const msFrom = ref('06:00')
const msUntil = ref('06:00')
const msComment = ref('')
/* '' = the public trade board; a user id = sent directly to that
   member (they already talked it out — the system catches up). */
const msTo = ref('')

/* people arrives last-name sorted from the store (personSortKey). */
const msToCandidates = computed(() =>
  sched.people.value.filter((p) => p.id !== sched.myUserId.value),
)

watch(
  () => editor.myShift.value,
  (v) => {
    msMode.value = 'menu'
    msOffType.value = 'vacation'
    msComment.value = ''
    msTo.value = ''
    err.value = null
    if (v) {
      msFrom.value = toInput(v.start)
      msUntil.value = toInput(v.end)
    }
  },
)

async function msSubmit() {
  const ctx = editor.myShift.value
  if (!ctx || msMode.value === 'menu') return
  busy.value = true
  err.value = null
  let e: string | null
  if (msMode.value === 'off') {
    e = await sched.createTimeOffRequests(
      msOffType.value,
      [{ dateIso: ctx.dateIso, from: msFrom.value, until: msUntil.value, seatId: ctx.seatId }],
      msComment.value,
    )
  } else {
    e = await sched.createTradePosting({
      type: msMode.value,
      dateIso: ctx.dateIso,
      seatId: ctx.seatId,
      from: msFrom.value,
      until: msUntil.value,
      comments: msComment.value,
      toUserId: msTo.value || null,
    })
  }
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  const toName = msTo.value ? (sched.personById.value.get(msTo.value)?.fullName ?? '') : ''
  flash(
    msMode.value === 'off'
      ? 'Time-off request submitted — pending approval.'
      : toName
        ? `Sent to ${toName} — they'll get a notification to respond.`
        : msMode.value === 'trade'
          ? 'Trade posted — offers land on the Trades tab.'
          : 'Giveaway posted — claims land on the Trades tab.',
  )
  editor.closeAll()
}

// ── note viewer / editor ─────────────────────────────────────────────

const noteBody = ref('')

watch(
  () => editor.note.value,
  (v) => {
    noteBody.value = v?.text ?? ''
    err.value = null
  },
)

async function noteSave() {
  const ctx = editor.note.value
  if (!ctx?.event) return
  busy.value = true
  err.value = null
  const ev = ctx.event
  const e = await sched.updateEventListing(ev.dateIso, ev.label, ev.eventId, ev.startHm, ev.endHm, {
    notes: noteBody.value,
  })
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Note saved.')
  editor.closeAll()
}

// unit/day notes (sched_day_notes rows) edit in the same modal
const unitNoteDrafts = ref<{ id: string; text: string }[]>([])
const noteDelArm = ref<string | null>(null)

watch(
  () => editor.note.value,
  (v) => {
    unitNoteDrafts.value = (v?.dayNotes ?? []).map((n) => ({ id: n.id, text: n.note }))
    noteDelArm.value = null
  },
)

async function unitNoteSave(d: { id: string; text: string }) {
  busy.value = true
  err.value = null
  const e = await sched.updateDayNote(d.id, d.text.trim())
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Note saved.')
  editor.closeAll()
}

async function unitNoteDelete(d: { id: string }) {
  if (noteDelArm.value !== d.id) {
    noteDelArm.value = d.id
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.deleteDayNote(d.id)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Note deleted.')
  editor.closeAll()
}

// ── pending request (opened from the red calendar rows) ─────────────

const reqObj = computed(() =>
  editor.request.value
    ? (sched.requests.value.find((r) => r.id === editor.request.value?.requestId) ?? null)
    : null,
)
const reqHours = ref<{ lines: string[]; warnings: HoursWarning[] }>({ lines: [], warnings: [] })
const reqConfirm = ref(false)

watch(reqObj, (r) => {
  err.value = null
  reqConfirm.value = false
  reqHours.value = { lines: [], warnings: [] }
  if (r && sched.canEdit.value && (r.status === 'pending' || r.status === 'partner_accepted')) {
    void computeReqHours(r)
  }
})

function personName(id: string | null): string {
  return (id && sched.personById.value.get(id)?.fullName) || 'Unknown'
}

/** Live would-be hours for whoever GAINS time — same subjects the
 *  Requests queue computes, so the inline decision sees the same
 *  numbers as the dedicated tab. */
async function computeReqHours(r: SchedRequest) {
  const subs: { userId: string; dateIso: string; startAt: string; endAt: string; name: string }[] = []
  if ((r.type === 'pickup' || r.type === 'extra_hours') && r.workDate && r.startAt && r.endAt) {
    subs.push({ userId: r.requesterId, dateIso: r.workDate, startAt: r.startAt, endAt: r.endAt, name: personName(r.requesterId) })
  } else if (r.type === 'giveaway' && r.counterpartyId && r.workDate && r.startAt && r.endAt) {
    subs.push({ userId: r.counterpartyId, dateIso: r.workDate, startAt: r.startAt, endAt: r.endAt, name: personName(r.counterpartyId) })
  } else if (r.type === 'trade') {
    if (r.counterpartyId && r.workDate && r.startAt && r.endAt) {
      subs.push({ userId: r.counterpartyId, dateIso: r.workDate, startAt: r.startAt, endAt: r.endAt, name: personName(r.counterpartyId) })
    }
    if (r.counterpartyId && r.counterWorkDate && r.counterStartAt && r.counterEndAt) {
      subs.push({ userId: r.requesterId, dateIso: r.counterWorkDate, startAt: r.counterStartAt, endAt: r.counterEndAt, name: personName(r.requesterId) })
    }
  }
  const lines: string[] = []
  const warnings: HoursWarning[] = []
  for (const s of subs) {
    const info = await sched.hoursCheck(s.userId, [{ dateIso: s.dateIso, startAt: s.startAt, endAt: s.endAt }], s.name)
    lines.push(`${s.name}: ${info.weekHours}h week · ${info.periodHours}h period · ${info.consecutiveHours}h consecutive`)
    warnings.push(...info.warnings)
  }
  /* Paid time off: the requester's balance rides with the hours chips,
     and a shortage arms the same second-click confirm (going negative
     is the approver's deliberate call). */
  if (r.type === 'time_off' && (r.offType === 'vacation' || r.offType === 'sick') && r.startAt && r.endAt && r.workDate) {
    const hrs = (Date.parse(r.endAt) - Date.parse(r.startAt)) / 3600e3
    const proj = await sched.projectedLeaveBalance(r.requesterId, r.offType, r.workDate)
    lines.push(
      `${OFF_LABELS[r.offType] ?? r.offType} balance ${proj.today.toFixed(1)}h` +
      (proj.accruing > 0 ? ` → ${proj.projected.toFixed(1)}h by ${fmtShort(r.workDate)} with accruals` : '') +
      ` — this request ${hrs.toFixed(1)}h → ${(proj.projected - hrs).toFixed(1)}h after`,
    )
    if (hrs > proj.projected + 0.01) {
      warnings.push({ code: 'leave_short', hours: hrs, limit: proj.projected, message: `Only ${proj.projected.toFixed(1)} ${OFF_LABELS[r.offType] ?? r.offType} hrs by ${fmtShort(r.workDate)} (accruals counted) — approving goes ${(hrs - proj.projected).toFixed(1)}h negative.` })
    }
  }
  if (reqObj.value?.id === r.id) reqHours.value = { lines, warnings }
}

/** Chips shown before deciding: live warnings win over stored ones. */
const reqChips = computed<HoursWarning[]>(() => {
  const r = reqObj.value
  if (!r) return []
  const stored = (r.warnings as HoursWarning[]).filter(
    (w) => w && typeof w === 'object' && 'code' in w && 'message' in w,
  )
  const live = reqHours.value.warnings
  const seen = new Set(live.map((w) => w.code))
  return [...live, ...stored.filter((w) => !seen.has(w.code))]
})

const reqTitle = computed(() => {
  const r = reqObj.value
  if (!r) return 'Request'
  return `${REQ_TYPE_LABELS[r.type] ?? r.type} — ${personName(r.requesterId)}`
})

const reqRows = computed<[string, string][]>(() => {
  const r = reqObj.value
  if (!r) return []
  const rows: [string, string][] = []
  if (r.workDate) rows.push(['Date', fmtShort(r.workDate)])
  if (r.startAt && r.endAt) rows.push(['Time', `${hhmm(r.startAt)} – ${hhmm(r.endAt)}`])
  if (r.type === 'time_off') rows.push(['Type', OFF_LABELS[r.offType ?? ''] ?? r.offType ?? '—'])
  const pos = [r.unitCode, r.positionLabel].filter(Boolean).join(' ')
  if (pos) rows.push(['Shift', pos])
  if (r.type === 'extra_hours' && r.timeType) rows.push(['Time type', r.timeType])
  if (r.counterpartyId)
    rows.push([
      r.type === 'trade'
        ? 'Partner'
        : r.type === 'discrepancy'
          ? 'About'
          : r.type === 'giveaway' && r.status === 'pending'
            ? 'Sent to'
            : 'Claimed by',
      personName(r.counterpartyId),
    ])
  if (r.type === 'trade' && r.counterWorkDate && r.counterStartAt && r.counterEndAt) {
    const cSeat = sched.seats.value.find((s) => s.id === r.counterSeatId)
    const cUnit = sched.units.value.find((u) => u.id === cSeat?.unitId)
    const cWho = r.counterpartyId
      ? (sched.personById.value.get(r.counterpartyId)?.fullName ?? 'Partner')
      : 'Partner'
    const cSeatTitle = `${cUnit?.code ?? ''} ${cSeat?.label ?? ''}`.trim()
    rows.push([
      'In return',
      `${cWho} gives ${fmtShort(r.counterWorkDate)}${cSeatTitle ? ` ${cSeatTitle}` : ''} ${hhmm(r.counterStartAt)} – ${hhmm(r.counterEndAt)}`,
    ])
    if (r.workDate && payPeriodFor(r.workDate).start !== payPeriodFor(r.counterWorkDate).start) {
      rows.push([
        'Pay periods',
        `Crosses periods (${payPeriodFor(r.workDate).label} ⇄ ${payPeriodFor(r.counterWorkDate).label}) — same-period swaps preferred, your call.`,
      ])
    }
  }
  if (r.comments) rows.push(['Comments', r.comments])
  rows.push(['Status', r.status === 'partner_accepted' ? 'Partner accepted — awaiting approval' : r.status === 'pending' ? 'Pending approval' : r.status])
  return rows
})

const reqIsMine = computed(() => reqObj.value?.requesterId === sched.myUserId.value)
/** Trades/giveaways aren't approvable until both members agree —
 *  a still-pending swap must not show Approve here (or in the queue). */
const reqDecidable = computed(() => {
  const r = reqObj.value
  if (!r || !sched.canEdit.value) return false
  if (r.status === 'partner_accepted') return true
  if (r.status !== 'pending') return false
  return r.type !== 'trade' && r.type !== 'giveaway'
})
const reqAwaitingMembers = computed(() => {
  const r = reqObj.value
  return (
    !!r &&
    sched.canEdit.value &&
    r.status === 'pending' &&
    (r.type === 'trade' || r.type === 'giveaway')
  )
})

async function reqDecide(approve: boolean) {
  const r = reqObj.value
  if (!r) return
  if (approve) {
    const needsConfirm = reqChips.value.some(
      (w) => w.code === 'consecutive_confirm' || w.code === 'check_failed' || w.code === 'leave_short',
    )
    if (needsConfirm && !reqConfirm.value) {
      reqConfirm.value = true
      return
    }
  }
  busy.value = true
  err.value = null
  const e = await sched.decideRequest(r, approve, '')
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash(approve ? 'Request approved.' : 'Request denied.')
  editor.closeAll()
}

/** The Chief already made this change by hand on the boards — close the
 *  request as approved without writing anything to the calendar. She
 *  decides from the month view's request drawer, so the third
 *  disposition lives here too (2026-09-25). */
async function reqMarkHandled() {
  const r = reqObj.value
  if (!r) return
  busy.value = true
  err.value = null
  const e = await sched.decideRequest(r, true, '', true)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Marked handled — the calendar was left as-is.')
  editor.closeAll()
}

/* ── open-seat cleanup + blocked windows (Rhonda, 2026-09-28) ────────
   Re-seating strays left extra open rows nobody could delete, and a
   covered call-out (S201 rides the seat, already punched there) needs
   to read "covered" without a second person entry. */
const slotBlockNote = ref('')
const slotRemoveArm = ref(false)

watch(
  () => editor.slot.value,
  () => {
    slotBlockNote.value = ''
    slotRemoveArm.value = false
  },
)

/* Aladtec habit (Rhonda): "Blocked time" is picked from the top of the
   assign selector, which then prompts for the note. */

async function submitBlock() {
  const s = editor.slot.value
  if (!s || !s.seatId || busy.value) return
  busy.value = true
  err.value = null
  const e = await sched.blockOpenWindow(s.dateIso, s.seatId, slotFrom.value, slotUntil.value, slotBlockNote.value)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Window marked covered — no punch expected, no gap shown.')
  editor.closeAll()
}

async function removeOpenSeat() {
  const s = editor.slot.value
  if (!s || !s.entryId || busy.value) return
  if (!slotRemoveArm.value) {
    slotRemoveArm.value = true
    return
  }
  busy.value = true
  err.value = null
  const e = await sched.removeEntry(s.entryId)
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Open seat removed from the day.')
  editor.closeAll()
}

async function reqCancel() {
  const r = reqObj.value
  if (!r) return
  busy.value = true
  err.value = null
  // Editors clearing someone else's moot posting also notify them —
  // cancelling your own stays silent.
  const e = await sched.cancelRequest(
    r.id,
    reqIsMine.value ? undefined : { forMember: true },
  )
  busy.value = false
  if (e) {
    err.value = e
    return
  }
  flash('Request cancelled.')
  editor.closeAll()
}
</script>

<template>
  <div class="em">
    <!-- toast -->
    <transition name="em-toast">
      <p v-if="notice" class="em__toast">{{ notice }}</p>
    </transition>

    <!-- conflict overlay (unavailability + hour thresholds) -->
    <div v-if="conflict" class="em__overlay">
      <div class="em__modal">
        <h3 class="em__title">{{ conflict.title }}</h3>
        <ul class="em__warnlist">
          <li v-for="(item, i) in conflict.items" :key="i">{{ item }}</li>
        </ul>
        <p v-if="err" class="em__error">{{ err }}</p>
        <template v-if="conflict.choices">
          <button
            v-for="(c, i) in conflict.choices"
            :key="i"
            class="em__btn"
            :class="{ 'em__btn--primary': i === 0 }"
            :disabled="busy"
            @click="conflictChoice(c.run)"
          >
            {{ c.label }}
          </button>
        </template>
        <template v-else>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="conflictProceed">
            Schedule anyway
          </button>
          <button
            v-if="conflict.leaveOpen && editor.person.value"
            class="em__btn"
            :disabled="busy"
            @click="conflictLeaveOpen"
          >
            Post the seat as open instead
          </button>
        </template>
        <button class="em__btn em__btn--ghost" @click="conflict = null">Go back</button>
      </div>
    </div>

    <!-- open seat / event slot -->
    <div
      v-else-if="editor.slot.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <h3 class="em__title">{{ editor.slot.value.label }}</h3>
        <p class="em__sub">
          {{ fmtShort(editor.slot.value.dateIso) }} ·
          {{ editor.slot.value.start }} – {{ editor.slot.value.end }}
        </p>
        <div class="em__times">
          <label>From <TimeSelect24 v-model="slotFrom" class="em__input em__input--time" /></label>
          <label>Until <TimeSelect24 v-model="slotUntil" class="em__input em__input--time" /></label>
        </div>
        <input v-model="slotComments" type="text" class="em__input" placeholder="Comments (optional)" />
        <div v-if="pickupWarn && pickupWarn.length" class="em__warnbox">
          <p class="em__warnhead">Before you request this:</p>
          <ul class="em__warnlist">
            <li v-for="(w, i) in pickupWarn" :key="i">{{ w.message }}</li>
          </ul>
        </div>
        <p v-if="err" class="em__error">{{ err }}</p>

        <!-- who has already asked for this shift, in arrival order -->
        <div v-if="sched.canEdit.value && slotPickups.length" class="em__pickups">
          <p class="em__pickhead">Pickup requests — first come, first listed</p>
          <div v-for="pk in slotPickups" :key="pk.id" class="em__pickrow">
            <p class="em__pickmain">
              <span class="em__pickname">{{ pk.name }}</span>
              <span class="em__picksub">asked {{ pk.submitted }}</span>
            </p>
            <p class="em__pickhours">
              {{ pk.line }}
              <span v-for="(w, i) in pk.warnings" :key="i" class="em__pickwarn" :title="w.message">{{ slotWarnShort(w) }}</span>
            </p>
          </div>
          <p class="em__picknote">Approve or deny on the Requests tab — approving fills this seat.</p>
        </div>

        <!-- Editors lead with assignment (their actual job); the crew's
             request-a-shift flow is the secondary path for them. -->
        <template v-if="sched.canEdit.value">
          <select v-model="slotAssignee" class="em__input">
            <option value="">— assign a member —</option>
            <option v-if="editor.slot.value.seatId" value="__blocked">Blocked time</option>
            <option v-for="p in sched.people.value" :key="p.id" :value="p.id">
              {{ p.fullName }}<template v-if="p.credential"> - {{ p.credential }}</template>
            </option>
          </select>
          <input
            v-if="slotAssignee === '__blocked'"
            v-model="slotBlockNote"
            type="text"
            class="em__input"
            placeholder="Note — who has it? e.g. S201 covering, no extra punch"
          />
          <button
            class="em__btn em__btn--primary"
            :disabled="busy || !slotAssignee"
            @click="slotAssignee === '__blocked' ? submitBlock() : assignDirect()"
          >
            {{ slotAssignee === '__blocked' ? 'Save blocked time' : 'Assign to this shift' }}
          </button>
          <div class="em__div">or file it as a request for yourself</div>
          <button class="em__btn" :disabled="busy" @click="submitPickup">
            {{
              pickupWarn && pickupWarn.length
                ? pickupHasConfirm
                  ? 'I understand — request admin approval'
                  : 'Request anyway'
                : 'Request this shift'
            }}
          </button>
          <button
            v-if="editor.slot.value.seatId && editor.slot.value.entryId"
            class="em__btn em__btn--danger"
            :disabled="busy"
            title="Deletes this open row from the day — for strays left behind by re-seating"
            @click="removeOpenSeat"
          >
            {{ slotRemoveArm ? 'Really remove this open seat?' : 'Remove this open seat from the day' }}
          </button>
        </template>
        <button
          v-else-if="sched.canRequest.value"
          class="em__btn em__btn--primary"
          :disabled="busy"
          @click="submitPickup"
        >
          {{
            pickupWarn && pickupWarn.length
              ? pickupHasConfirm
                ? 'I understand — request admin approval'
                : 'Request anyway'
              : 'Request this shift'
          }}
        </button>
        <p v-else class="em__sub">
          Your access is view-only — contact the office if you need to pick up a shift.
        </p>

        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- approved extra-hours editor -->
    <div
      v-else-if="editor.extra.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <h3 class="em__title">{{ editor.extra.value.name }}</h3>
        <p class="em__sub">
          {{ editor.extra.value.canUnassign ? '' : 'Extra hours · ' }}{{ fmtShort(editor.extra.value.dateIso) }}
          <template v-if="editor.extra.value.sub"> · {{ editor.extra.value.sub }}</template>
        </p>
        <div class="em__times">
          <label>From <TimeSelect24 v-model="exFrom" class="em__input em__input--time" /></label>
          <label>Until <TimeSelect24 v-model="exUntil" class="em__input em__input--time" /></label>
        </div>
        <p v-if="err" class="em__error">{{ err }}</p>
        <button class="em__btn em__btn--primary" :disabled="busy" @click="saveExtra">
          {{ busy ? 'Working…' : 'Save new times' }}
        </button>
        <button
          v-if="editor.extra.value.canUnassign"
          class="em__btn"
          :disabled="busy"
          @click="unassignExtra"
        >
          Unassign — post the seat open again
        </button>
        <button class="em__btn em__btn--danger" :disabled="busy" @click="removeExtra">
          {{
            exArm
              ? editor.extra.value.canUnassign
                ? 'Confirm — remove this seat'
                : 'Confirm — remove these hours'
              : editor.extra.value.canUnassign
                ? 'Remove this seat entirely'
                : 'Delete these hours'
          }}
        </button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- Chief person day editor -->
    <div
      v-else-if="editor.person.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <h3 class="em__title">{{ editor.person.value.personName }}</h3>
        <p class="em__sub">
          {{ editor.person.value.unitCode }} {{ editor.person.value.seatLabel }} ·
          {{ fmtShort(editor.person.value.dateIso) }} ·
          {{ editor.person.value.start }} – {{ editor.person.value.end }}
        </p>

        <!-- duplicate coverage from re-seating churn: list + delete -->
        <div v-if="personRows.length > 1" class="em__warnbox">
          <p class="em__warnhead">
            {{ editor.person.value.personName }} holds {{ personRows.length }} separate rows on
            this seat today — usually duplicates left behind by re-seating. Delete the extras:
          </p>
          <div v-for="r in personRows" :key="r.id" class="em__pickrow">
            <p class="em__pickmain">
              <span class="em__pickname">{{ toInput(hhmm(r.startAt)) }} – {{ toInput(hhmm(r.endAt)) }}</span>
              <span class="em__picksub">{{ r.kind }}</span>
            </p>
            <button class="em__mini em__mini--danger" :disabled="busy" @click="deleteDupRow(r.id)">
              {{ dupArm === r.id ? 'Really delete?' : 'Delete this row' }}
            </button>
          </div>
        </div>

        <div class="em__actions">
          <button
            v-for="[k, label] in ([['retime','Change times'],['off','Mark time off'],['remove','Remove from day'],['move','Move to open seat'],['replace','Replace with…']] as const)"
            :key="k"
            class="em__btn"
            :class="{ 'em__btn--primary': editAction === k }"
            @click="editAction = editAction === k ? '' : k"
          >
            {{ label }}
          </button>
        </div>

        <template v-if="editAction === 'retime'">
          <div class="em__times">
            <label>From <TimeSelect24 v-model="editFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="editUntil" class="em__input em__input--time" /></label>
          </div>
          <p class="em__notetext">
            Their coverage on this seat becomes exactly this window. Hours they give
            up post as open (and merge with adjacent opens); extending only works
            into hours nobody else covers. Hours on other units aren't touched.
          </p>
        </template>

        <template v-else-if="editAction === 'off'">
          <select v-model="editOffType" class="em__input">
            <option value="vacation">Vacation</option>
            <option value="sick">Sick</option>
            <option value="unpaid">Unpaid time off</option>
            <option value="bereavement">Bereavement</option>
            <option value="deployment">Deployment</option>
            <option value="other">Other</option>
          </select>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="editFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="editUntil" class="em__input em__input--time" /></label>
          </div>
          <p v-if="editLeaveBal !== null" class="em__leavebal" :class="{ 'em__leavebal--short': editLeaveShort }">
            {{ editOffType === 'vacation' ? 'Vacation' : 'Sick' }} balance by this date (accruals counted): {{ editLeaveBal.toFixed(1) }}h —
            this marks off {{ editOffHours.toFixed(1) }}h → {{ (editLeaveBal - editOffHours).toFixed(1) }}h after.
            <template v-if="editOffArm"> Click Apply again to confirm the negative balance.</template>
          </p>
        </template>

        <template v-else-if="editAction === 'remove'">
          <div class="em__scope">
            <label><input v-model="editScope" type="radio" value="day" /> This day only</label>
            <label><input v-model="editScope" type="radio" value="permanent" /> Permanent from this date (template change)</label>
          </div>
          <p class="em__notetext">
            {{ removeSeatIsExtra
              ? 'Optional rider seat — the seat comes off the day entirely. Nothing posts open, and the rotation rider resumes on their next scheduled day.'
              : 'The hours they held post as open on the seat.' }}
          </p>
        </template>

        <template v-else-if="editAction === 'move'">
          <select v-model="editMoveTo" class="em__input">
            <option value="" disabled>— open seats today —</option>
            <option v-for="s in editOpenSeats" :key="s.seatId + (s.entryId ?? '')" :value="`${s.seatId}|${s.entryId ?? ''}`">
              {{ s.unitCode }} {{ s.seatLabel }} · {{ s.start }} – {{ s.end }}
            </option>
          </select>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="editFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="editUntil" class="em__input em__input--time" /></label>
          </div>
          <p class="em__sub">
            Only this window moves — the rest of their shift stays on the current seat.
          </p>
          <p v-if="editOpenSeats.length === 0" class="em__empty">No open seats today.</p>
        </template>

        <template v-else-if="editAction === 'replace'">
          <select v-model="editReplaceWith" class="em__input">
            <option value="">— choose a member —</option>
            <option
              v-for="p in sched.people.value.filter((x) => x.id !== editor.person.value!.userId)"
              :key="p.id"
              :value="p.id"
            >
              {{ p.fullName }}<template v-if="p.credential"> - {{ p.credential }}</template>
            </option>
          </select>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="editFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="editUntil" class="em__input em__input--time" /></label>
          </div>
          <div class="em__scope">
            <label><input v-model="editScope" type="radio" value="day" /> This day only</label>
            <label><input v-model="editScope" type="radio" value="permanent" /> Permanent from this date (template change)</label>
          </div>
        </template>

        <p v-if="err" class="em__error">{{ err }}</p>
        <button v-if="editAction" class="em__btn em__btn--primary" :disabled="busy" @click="runEdit">
          {{ busy ? 'Working…' : 'Apply' }}
        </button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- student editor -->
    <div
      v-else-if="editor.student.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <h3 class="em__title">Student rider</h3>
        <p class="em__sub">{{ fmtShort(editor.student.value.dateIso) }}</p>
        <label class="em__field">
          <span>School / program (and name)</span>
          <input v-model="stLabel" type="text" class="em__input" placeholder="Lonestar (J. Smith)" />
        </label>
        <label class="em__field">
          <span>Note</span>
          <input v-model="stNote" type="text" class="em__input" placeholder="Pertinent info — precepting goals, contact…" />
        </label>
        <div class="em__times">
          <label>From <TimeSelect24 v-model="stFrom" class="em__input em__input--time" /></label>
          <label>Until <TimeSelect24 v-model="stUntil" class="em__input em__input--time" /></label>
        </div>
        <p v-if="err" class="em__error">{{ err }}</p>
        <button class="em__btn em__btn--primary" :disabled="busy" @click="saveStudent">
          {{ busy ? 'Working…' : 'Save changes' }}
        </button>
        <button class="em__btn em__btn--danger" :disabled="busy" @click="removeStudent">
          {{ stArm ? 'Confirm — remove from schedule' : 'Remove from schedule' }}
        </button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- event editor -->
    <div
      v-else-if="editor.eventEdit.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <h3 class="em__title">{{ editor.eventEdit.value.label }}</h3>
        <p class="em__sub">
          {{ fmtShort(editor.eventEdit.value.dateIso) }}
          <template v-if="editor.eventEdit.value.start">
            · {{ editor.eventEdit.value.start }} – {{ editor.eventEdit.value.end }}
          </template>
        </p>

        <label class="em__field">
          <span>Location</span>
          <input v-model="evLocation" type="text" class="em__input" placeholder="Royal High School - Falcon Stadium" />
        </label>
        <label class="em__field">
          <span>Description (shows on hover everywhere)</span>
          <textarea v-model="evNotes" class="em__input em__textarea" rows="3" placeholder="Non-dedicated event, contacts, radio channel…" />
        </label>
        <button class="em__btn" :disabled="busy" @click="saveEventNotes">Save details</button>
        <label class="em__check">
          <input
            type="checkbox"
            :checked="(eventBox?.doubleTime ?? true)"
            :disabled="busy"
            @change="toggleEventDouble(($event.target as HTMLInputElement).checked)"
          />
          Double-time event (staffed hours pay 2× on the Paycom export)
        </label>

        <template v-if="eventBox">
          <div class="em__div">staffing</div>
          <p v-if="eventBox.rows.length === 0" class="em__empty">No slots yet.</p>
          <template v-for="row in eventBox.rows" :key="row.entryId ?? row.name">
            <div class="em__evrow">
              <span class="em__evname" :class="{ 'em__evname--open': row.open }">
                {{ row.open ? `${row.name} — open` : row.name }}
              </span>
              <span class="em__evtime">{{ row.start }} – {{ row.end }}</span>
              <span class="em__evtools">
                <button
                  v-if="row.entryId"
                  class="em__mini"
                  :disabled="busy"
                  @click="evRetimeId === row.entryId ? (evRetimeId = null) : evStartRetime(row)"
                >
                  Retime
                </button>
                <button v-if="!row.open" class="em__mini" :disabled="busy" @click="evUnassign(row.entryId)">Unassign</button>
                <button class="em__mini em__mini--danger" :disabled="busy" @click="evRemoveRow(row.entryId)">Remove</button>
              </span>
            </div>
            <div v-if="evRetimeId && evRetimeId === row.entryId" class="em__evretime">
              <label>From <TimeSelect24 v-model="evRetimeFrom" class="em__input em__input--time" /></label>
              <label>Until <TimeSelect24 v-model="evRetimeUntil" class="em__input em__input--time" /></label>
              <button class="em__mini em__mini--save" :disabled="busy" @click="evSaveRetime">
                {{ busy ? 'Saving…' : 'Save times' }}
              </button>
            </div>
          </template>
          <div class="em__evadd">
            <button class="em__btn" :disabled="busy" @click="evAddSlot('Paramedic')">+ Paramedic</button>
            <button class="em__btn" :disabled="busy" @click="evAddSlot('Attendant')">+ Attendant</button>
          </div>
        </template>

        <p v-if="err" class="em__error">{{ err }}</p>
        <button class="em__btn em__btn--danger" :disabled="busy" @click="evDelete">
          {{ evArm ? 'Confirm — delete event and its slots' : 'Delete event' }}
        </button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- add: menu / event / note / student -->
    <div
      v-else-if="editor.add.value"
      class="em__overlay"
      @click.self="editor.closeAll()"
    >
      <div class="em__modal">
        <template v-if="editor.add.value.kind === 'menu'">
          <h3 class="em__title">{{ fmtLong(editor.add.value.dateIso) }}</h3>
          <p class="em__sub">Add to this day</p>
          <button class="em__btn" @click="pickAdd('event')">Add a special event</button>
          <button class="em__btn" @click="pickAdd('note')">Add a note</button>
          <button class="em__btn" @click="pickAdd('student')">Add a student</button>
          <button class="em__btn" @click="pickAdd('seat')">Add an extra seat (3rd rider)</button>
          <button class="em__btn" @click="pickAdd('timeoff')">Record time off for a member</button>
          <button class="em__btn" @click="pickAdd('extra')">Record extra hours for a member</button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
        </template>

        <template v-else-if="editor.add.value.kind === 'extra'">
          <h3 class="em__title">Record extra hours</h3>
          <p class="em__sub">
            Books the hours directly onto the schedule — no request, no approval step. They
            show in the day's Extra Hours box, count toward the member's hour ledger, and
            ride the Paycom export under the time type you pick.
          </p>
          <p v-if="err" class="em__error">{{ err }}</p>
          <label class="em__field">
            <span>Member</span>
            <select v-model="axUser" class="em__input">
              <option value="" disabled>— choose —</option>
              <option v-for="p in aoPeople" :key="p.id" :value="p.id">{{ p.fullName }}</option>
            </select>
          </label>
          <div class="em__times">
            <label>Starts <input v-model="axDate" type="date" class="em__input" /></label>
            <label>From <TimeSelect24 v-model="axFrom" class="em__input em__input--time" /></label>
          </div>
          <div class="em__times">
            <label>Ends <input v-model="axEndDate" type="date" class="em__input" :min="axDate" /></label>
            <label>Until <TimeSelect24 v-model="axUntil" class="em__input em__input--time" /></label>
          </div>
          <div class="em__times">
            <label class="em__field">
              <span>Time type</span>
              <select v-model="axType" class="em__input">
                <option v-for="t in timeTypeOptions" :key="t.key" :value="t.key">{{ t.label }}</option>
              </select>
            </label>
            <label class="em__field">
              <span>Unit (optional)</span>
              <select v-model="axUnit" class="em__input">
                <option value="">—</option>
                <option v-for="u in sched.units.value.filter((x) => x.active)" :key="u.id" :value="u.id">{{ u.code }}</option>
              </select>
            </label>
          </div>
          <label class="em__field">
            <span>Comment (optional)</span>
            <input v-model="axNote" type="text" class="em__input" placeholder="e.g. Held over on a late call" />
          </label>
          <div v-if="axWarn.length" class="em__warnbox">
            <p class="em__warnhead">Before you book this:</p>
            <ul class="em__warnlist">
              <li v-for="(w, i) in axWarn" :key="i">{{ w.message }}</li>
            </ul>
            <button
              v-if="axWarn.some((w) => w.suggest)"
              type="button"
              class="em__btn em__btn--ghost"
              @click="axApplySuggest"
            >
              Fix the dates for me
            </button>
          </div>
          <button class="em__btn em__btn--primary" :disabled="busy || !axUser" @click="submitAddExtra">
            {{ busy ? 'Working…' : 'Record extra hours' }}
          </button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>

        <template v-else-if="editor.add.value.kind === 'timeoff'">
          <h3 class="em__title">Record time off</h3>
          <p class="em__sub">
            {{ fmtLong(editor.add.value.dateIso) }} — books the hours directly: no request,
            no approval step, and the boards stay exactly as they are (any cover you've
            assigned keeps its shift). To open the seat up for pickup instead, use Mark off
            on the person's row.
          </p>
          <p v-if="err" class="em__error">{{ err }}</p>
          <label class="em__field">
            <span>Member</span>
            <select v-model="aoUser" class="em__input">
              <option value="" disabled>— choose —</option>
              <option v-for="p in aoPeople" :key="p.id" :value="p.id">{{ p.fullName }}</option>
            </select>
          </label>
          <label class="em__field">
            <span>Type</span>
            <select v-model="aoType" class="em__input">
              <option value="sick">Sick</option>
              <option value="vacation">Vacation</option>
              <option value="unpaid">Unpaid time off</option>
              <option value="bereavement">Bereavement</option>
            <option value="deployment">Deployment</option>
            </select>
          </label>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="aoFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="aoUntil" class="em__input em__input--time" /></label>
          </div>
          <p v-if="aoUser && (aoType === 'sick' || aoType === 'vacation')" class="em__notetext">
            {{ aoType === 'sick' ? 'Sick' : 'Vacation' }} balance today:
            {{ (aoType === 'sick' ? aoBal.sick : aoBal.vacation)?.toFixed(1) ?? '…' }} hrs
          </p>
          <p v-if="aoLedger && aoLedger.shortMs >= BALANCE_TOL_MS" class="em__notetext em__notetext--short">
            Day balance: accounts for {{ hrs(aoLedger.expectedMs - aoLedger.shortMs) }}h of
            {{ hrs(aoLedger.expectedMs) }}h on this rotation day
            (worked {{ hrs(aoLedger.workedMs) }}h · time off {{ hrs(aoLedger.offMs) }}h<template v-if="aoLedger.tradedMs > 0"> · traded away {{ hrs(aoLedger.tradedMs) }}h</template>).
            Unaccounted: {{ aoLedger.gapLabels.join(', ') }}.
          </p>
          <p v-else-if="aoLedger" class="em__notetext">
            Day balance: their rotation day is fully accounted for.
          </p>
          <button class="em__btn em__btn--primary" :disabled="busy || !aoUser" @click="submitAssignOff">
            {{ busy ? 'Working…' : 'Record time off' }}
          </button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>

        <template v-else-if="editor.add.value.kind === 'seat'">
          <h3 class="em__title">Add an extra seat</h3>
          <p class="em__sub">
            A third-rider seat on a unit — observers, new hires in field training. It shows
            open on the unit until someone claims it or you assign them.
          </p>
          <label class="em__field">
            <span>Unit</span>
            <select v-model="rsUnit" class="em__input">
              <option value="" disabled>— choose a unit —</option>
              <option v-for="u in sched.units.value.filter((x) => x.active)" :key="u.id" :value="u.id">{{ u.code }}</option>
            </select>
          </label>
          <div class="em__times">
            <label class="em__field">
              <span>Position</span>
              <select v-model="rsLabelChoice" class="em__input">
                <option v-for="p in riderOptions" :key="p" :value="p">{{ p }}</option>
                <option value="__other">Other…</option>
              </select>
            </label>
            <label class="em__field">
              <span>Seats</span>
              <input v-model.number="rsCount" type="number" min="1" max="4" class="em__input em__input--num" />
            </label>
          </div>
          <label v-if="rsLabelChoice === '__other'" class="em__field">
            <span>Position label</span>
            <input v-model="rsLabelCustom" type="text" class="em__input" placeholder="e.g. Ride-along RN" />
          </label>
          <div class="em__times">
            <label>Start date <input v-model="rsStart" type="date" class="em__input" /></label>
            <label>End date <input v-model="rsEnd" type="date" class="em__input" /></label>
          </div>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="rsFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="rsUntil" class="em__input em__input--time" /></label>
          </div>
          <p v-if="err" class="em__error">{{ err }}</p>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="submitAddSeat">
            {{ busy ? 'Working…' : 'Add extra seat' }}
          </button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>

        <template v-else-if="editor.add.value.kind === 'event'">
          <h3 class="em__title">Add event</h3>
          <p class="em__sub">{{ fmtLong(editor.add.value.dateIso) }}</p>
          <label class="em__field">
            <span>Event name</span>
            <input v-model="aeLabel" type="text" class="em__input" placeholder="Royal HS Football" />
          </label>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="aeFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="aeUntil" class="em__input em__input--time" /></label>
          </div>
          <div class="em__times">
            <label>Paramedic seats <input v-model.number="aeMedics" type="number" min="0" max="10" class="em__input em__input--num" /></label>
            <label>Attendant seats <input v-model.number="aeAttendants" type="number" min="0" max="10" class="em__input em__input--num" /></label>
          </div>
          <label class="em__field">
            <span>Location</span>
            <input v-model="aeLocation" type="text" class="em__input" placeholder="Royal High School - Falcon Stadium" />
          </label>
          <label class="em__field">
            <span>Notes</span>
            <input v-model="aeNotes" type="text" class="em__input" placeholder="Optional" />
          </label>
          <label class="em__check">
            <input v-model="aeDouble" type="checkbox" />
            Double-time event (staffed hours pay 2× on the Paycom export)
          </label>
          <p v-if="err" class="em__error">{{ err }}</p>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="submitAddEvent">Create event</button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>

        <template v-else-if="editor.add.value.kind === 'note'">
          <h3 class="em__title">Add note</h3>
          <p class="em__sub">{{ fmtLong(editor.add.value.dateIso) }}</p>
          <label class="em__field">
            <span>Note</span>
            <input v-model="noteBody" type="text" class="em__input" placeholder="Note for the day" />
          </label>
          <label class="em__field">
            <span>Attach to</span>
            <select v-model="noteUnit" class="em__input">
              <option value="">Whole day</option>
              <option v-for="u in sched.units.value.filter((x) => x.active)" :key="u.id" :value="u.id">{{ u.code }}</option>
            </select>
          </label>
          <label class="em__check">
            <input v-model="noteRemind" type="checkbox" /> Include in shift reminders
          </label>
          <p v-if="err" class="em__error">{{ err }}</p>
          <button class="em__btn em__btn--primary" :disabled="busy || !noteBody.trim()" @click="submitAddNote">Save note</button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>

        <template v-else>
          <h3 class="em__title">Add student</h3>
          <p class="em__sub">{{ fmtLong(editor.add.value.dateIso) }}</p>
          <label class="em__field">
            <span>Rides with</span>
            <select v-model="asUnit" class="em__input">
              <option value="" disabled>— choose a unit —</option>
              <option v-for="u in sched.units.value.filter((x) => x.active)" :key="u.id" :value="u.id">{{ u.code }}</option>
            </select>
          </label>
          <label class="em__field">
            <span>School / program</span>
            <input v-model="asProgram" type="text" class="em__input" placeholder="Lonestar" />
          </label>
          <label class="em__field">
            <span>Student name (optional)</span>
            <input v-model="asComment" type="text" class="em__input" />
          </label>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="asFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="asUntil" class="em__input em__input--time" /></label>
          </div>
          <p v-if="err" class="em__error">{{ err }}</p>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="submitAddStudent">Add student</button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Cancel</button>
        </template>
      </div>
    </div>

    <!-- ── my shift: crew self-service (Aladtec's tap-your-shift trio) ── -->
    <div v-if="editor.myShift.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">Your shift</h3>
        <p class="em__sub">
          {{ editor.myShift.value.unitCode }} {{ editor.myShift.value.seatLabel }} ·
          {{ fmtLong(editor.myShift.value.dateIso) }} ·
          {{ editor.myShift.value.start }}-{{ editor.myShift.value.end }}
        </p>
        <p v-if="err" class="em__error">{{ err }}</p>

        <template v-if="msMode === 'menu'">
          <button class="em__btn em__btn--primary" @click="msMode = 'off'">Request time off</button>
          <button class="em__btn" @click="msMode = 'trade'">Post as a trade (swap)</button>
          <button class="em__btn" @click="msMode = 'giveaway'">Give this shift away</button>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
        </template>

        <template v-else>
          <select v-if="msMode === 'off'" v-model="msOffType" class="em__input" aria-label="Time-off type">
            <option value="vacation">Vacation</option>
            <option value="sick">Sick</option>
            <option value="unpaid">Unpaid time off</option>
            <option value="bereavement">Bereavement</option>
            <option value="deployment">Deployment</option>
          </select>
          <div class="em__times">
            <label>From <TimeSelect24 v-model="msFrom" class="em__input em__input--time" /></label>
            <label>Until <TimeSelect24 v-model="msUntil" class="em__input em__input--time" /></label>
          </div>
          <select
            v-if="msMode !== 'off'"
            v-model="msTo"
            class="em__input"
            aria-label="Send to"
          >
            <option value="">Post to the trade board — anyone can respond</option>
            <option v-for="p in msToCandidates" :key="p.id" :value="p.id">
              {{ p.fullName }}
            </option>
          </select>
          <input
            v-model="msComment"
            type="text"
            class="em__input"
            :placeholder="msMode === 'off' ? 'Comments (optional)' : 'Anything claimants should know (optional)'"
          />
          <p class="em__notetext">
            {{
              msMode === 'off'
                ? 'Goes to the Chief for approval; the approved window posts your seat open.'
                : msTo
                  ? msMode === 'trade'
                    ? 'They get a notification to offer a shift back or decline; once you both agree, the Chief gives final approval.'
                    : 'They get a notification to accept or decline; once they accept, the Chief gives final approval.'
                  : msMode === 'trade'
                    ? 'Posts to the Trades board — you accept an offer, then the Chief approves the swap.'
                    : 'Posts to the Trades board — you accept a claim, then the Chief approves the coverage.'
            }}
          </p>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="msSubmit">
            {{ busy ? 'Submitting…' : msMode === 'off' ? 'Submit time-off request' : msTo ? 'Send the request' : msMode === 'trade' ? 'Post trade' : 'Post giveaway' }}
          </button>
          <button class="em__btn" :disabled="busy" @click="msMode = 'menu'">Back</button>
        </template>
      </div>
    </div>

    <!-- ── pending request — approve/deny in place, cancel your own ── -->
    <div v-if="editor.request.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <template v-if="reqObj">
          <h3 class="em__title">{{ reqTitle }}</h3>
          <p v-if="err" class="em__error">{{ err }}</p>
          <p v-for="[k, v] in reqRows" :key="k" class="em__notetext">
            <strong>{{ k }}:</strong> {{ v }}
          </p>
          <!-- Only SWAPS need both members to agree. A giveaway never
               waits on its originator (Justin, 2026-12-12): a directed
               one waits on the recipient's accept; a board posting goes
               straight to the queue on the first claim. -->
          <p v-if="reqAwaitingMembers && reqObj.type === 'trade'" class="em__notetext">
            <strong>Waiting on the members</strong> — this swap becomes approvable once both
            have agreed (it moves to "Partner accepted"). Offers live on the Trades tab;
            if it's moot — already covered by hand, or no longer needed — cancel it below.
          </p>
          <p v-else-if="reqAwaitingMembers && reqObj.counterpartyId" class="em__notetext">
            <strong>Waiting on {{ personName(reqObj.counterpartyId) }}</strong> —
            {{ personName(reqObj.requesterId) }} sent this giveaway directly to them, so it
            becomes approvable the moment they accept. Nothing is waiting on
            {{ personName(reqObj.requesterId) }}. If it's moot, cancel it below.
          </p>
          <p v-else-if="reqAwaitingMembers" class="em__notetext">
            <strong>Posted on the Trades board</strong> — the first qualified member to claim
            this giveaway sends it straight to your approval queue; the giver has nothing
            further to approve. If it's moot, cancel it below.
          </p>
          <template v-if="reqDecidable">
            <p v-for="(line, i) in reqHours.lines" :key="i" class="em__notetext">{{ line }}</p>
            <div v-if="reqChips.length" class="em__warnbox">
              <p class="em__warnhead">Check before approving:</p>
              <ul class="em__warnlist">
                <li v-for="w in reqChips" :key="w.code + w.message">{{ w.message }}</li>
              </ul>
            </div>
            <!-- a discrepancy has nothing to apply — the fix happens by
                 hand with the day tools, then the flag gets closed -->
            <template v-if="reqObj.type === 'discrepancy'">
              <button class="em__btn em__btn--primary" :disabled="busy" @click="reqMarkHandled">
                {{ busy ? 'Working…' : 'Already handled — schedule updated by hand' }}
              </button>
              <button class="em__btn em__btn--danger" :disabled="busy" @click="reqDecide(false)">
                Dismiss — no change needed
              </button>
            </template>
            <template v-else>
              <button class="em__btn em__btn--primary" :disabled="busy" @click="reqDecide(true)">
                {{ busy ? 'Working…' : reqConfirm ? 'Approve anyway' : 'Approve' }}
              </button>
              <button class="em__btn em__btn--danger" :disabled="busy" @click="reqDecide(false)">
                Deny
              </button>
              <button
                class="em__btn em__btn--ghost"
                :disabled="busy"
                title="Close this request without changing the schedule — for a change you already made by hand"
                @click="reqMarkHandled"
              >
                Already handled — schedule updated by hand
              </button>
            </template>
          </template>
          <template v-else-if="(reqIsMine || sched.canEdit.value) && reqObj.status === 'pending'">
            <p v-if="!reqIsMine" class="em__notetext">
              Cancelling clears it from the boards and sends
              {{ personName(reqObj.requesterId) }} a "request cancelled" notification.
            </p>
            <button class="em__btn em__btn--danger" :disabled="busy" @click="reqCancel">
              {{
                busy
                  ? 'Working…'
                  : reqIsMine
                    ? 'Cancel this request'
                    : `Cancel ${personName(reqObj.requesterId).split(' ')[0]}'s request`
              }}
            </button>
          </template>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
        </template>
        <template v-else>
          <h3 class="em__title">Request</h3>
          <p class="em__notetext">
            This request has already been decided or withdrawn — the board refreshes on its own.
          </p>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
        </template>
      </div>
    </div>

    <!-- ── time-off record editor (chief) ─────────────────────────── -->
    <div v-if="editor.timeOff.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">{{ editor.timeOff.value.name }} — time off</h3>
        <p class="em__sub">
          {{ fmtLong(editor.timeOff.value.dateIso) }}. Changes post straight to the calendar
          and the member is notified. Deleting removes the record and restores their balance.
        </p>
        <p v-if="err" class="em__error">{{ err }}</p>
        <label class="em__field">
          <span>Type</span>
          <select v-model="toType" class="em__input">
            <option value="sick">Sick</option>
            <option value="vacation">Vacation</option>
            <option value="unpaid">Unpaid time off</option>
            <option value="bereavement">Bereavement</option>
            <option value="deployment">Deployment</option>
          </select>
        </label>
        <div class="em__times">
          <label>From <TimeSelect24 v-model="toFrom" class="em__input em__input--time" /></label>
          <label>Until <TimeSelect24 v-model="toUntil" class="em__input em__input--time" /></label>
        </div>
        <button class="em__btn em__btn--primary" :disabled="busy" @click="saveTimeOffEdit">
          {{ busy ? 'Working…' : 'Save changes' }}
        </button>
        <button class="em__btn em__btn--danger" :disabled="busy" @click="deleteTimeOffEdit">
          {{ toConfirmDelete ? 'Really delete this time off?' : 'Delete — remove it from this day' }}
        </button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- ── per-truck attestation (supervisors + editors) ──────────── -->
    <div v-if="editor.attest.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">Attest the trucks — {{ fmtLong(editor.attest.value.dateIso) }}</h3>
        <p class="em__sub">
          Confirm each truck's roster matched who actually worked. Flag a truck to say what
          changed — the note goes straight to the schedulers, and payroll sees the attestation.
          Attested too soon (late call, held-over crew)? Amend or remove your own attestation —
          every change is logged.
        </p>
        <p class="em__attprog">{{ attDone }} of {{ attUnits.length }} attested</p>
        <p v-if="err" class="em__error">{{ err }}</p>
        <div v-for="u in attUnits" :key="u.unit.id" class="em__attunit">
          <div class="em__atthead">
            <b>{{ u.unit.code }}</b>
            <span
              v-if="u.state"
              class="em__attstate"
              :class="{ 'em__attstate--flag': u.state.status === 'flagged' }"
            >
              {{ u.state.status === 'flagged' ? 'Flagged' : 'Matched' }} — {{ attWho(u.state) }}
              <button
                v-if="canAmendRow(u.state)"
                class="em__attundo"
                title="Remove this attestation"
                @click="attestUndo(u.state.id)"
              >✕</button>
            </span>
          </div>
          <p v-for="row in u.rows" :key="row.key" class="em__attrow" :class="{ 'em__attrow--open': row.open }">
            {{ row.text }}
          </p>
          <p v-if="u.state?.note" class="em__attnote">"{{ u.state.note }}"</p>
          <!-- amend an existing attestation (own row, or any for editors) -->
          <template v-if="u.state && canAmendRow(u.state)">
            <template v-if="attEditUnit === u.unit.id">
              <textarea
                v-model="attNote"
                class="em__input em__textarea"
                rows="2"
                placeholder="What actually happened? e.g. 'Late call — crew off 0745, extra-hours request filed'"
              ></textarea>
              <div class="em__attbtns">
                <button
                  class="em__btn em__btn--primary"
                  :disabled="attBusyUnit === u.unit.id"
                  @click="amendOne(u.state, false)"
                >
                  {{ attBusyUnit === u.unit.id ? 'Working…' : 'Roster matched' }}
                </button>
                <button
                  class="em__btn em__btn--danger"
                  :disabled="attBusyUnit === u.unit.id"
                  @click="amendOne(u.state, true)"
                >
                  {{ attBusyUnit === u.unit.id ? 'Working…' : 'Save flag' }}
                </button>
                <button class="em__btn em__btn--ghost" @click="attEditUnit = null; attNote = ''">Cancel</button>
              </div>
            </template>
            <div v-else class="em__attbtns">
              <button class="em__btn" @click="startAmend(u.unit.id, u.state)">Amend</button>
            </div>
          </template>
          <template v-if="!u.state && canAttest">
            <template v-if="attFlagUnit === u.unit.id">
              <textarea
                v-model="attNote"
                class="em__input em__textarea"
                rows="2"
                placeholder="What changed? e.g. 'Dodd left sick 1400 — covered by Herrera, no extra punch'"
              ></textarea>
              <div class="em__attbtns">
                <button class="em__btn em__btn--danger" :disabled="attBusyUnit === u.unit.id" @click="attestOne(u.unit.id, true)">
                  {{ attBusyUnit === u.unit.id ? 'Working…' : 'Save flag' }}
                </button>
                <button class="em__btn em__btn--ghost" @click="attFlagUnit = null; attNote = ''">Cancel</button>
              </div>
            </template>
            <div v-else class="em__attbtns">
              <button class="em__btn em__btn--primary" :disabled="attBusyUnit === u.unit.id" @click="attestOne(u.unit.id, false)">
                {{ attBusyUnit === u.unit.id ? 'Working…' : 'Roster matched' }}
              </button>
              <button class="em__btn" @click="attFlagUnit = u.unit.id; attNote = ''">Flag</button>
            </div>
          </template>
        </div>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <!-- ── pay-period sign-off (the member's own hours) ───────────── -->
    <div v-if="editor.signoff.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">Approve your hours — {{ soPeriod?.label }}</h3>
        <p class="em__sub">
          Look these over before payroll: all time should be accurate by 10:00 Sunday of
          payroll week — HR starts keying Paycom first thing Monday morning.
        </p>
        <p v-if="err" class="em__error">{{ err }}</p>
        <template v-if="soDone">
          <p class="em__sodone">
            {{ soDone === 'approved'
              ? 'Approved — thank you. Payroll sees your sign-off.'
              : 'Dispute sent — the schedulers will straighten it out before payroll.' }}
          </p>
          <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
        </template>
        <template v-else-if="soLoaded">
          <table class="em__sotable">
            <tbody>
              <tr v-for="(r, i) in soRows" :key="i" :class="{ 'em__sooff': r.label }">
                <td>{{ fmtShort(r.dateIso) }}</td>
                <td>{{ r.label ? `${r.label} · ${r.window}` : r.window }}</td>
                <td class="em__sohrs">{{ r.hours.toFixed(1) }}</td>
              </tr>
              <tr v-if="soRows.length === 0">
                <td colspan="3">No hours on the schedule this period.</td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td colspan="2">Worked total</td>
                <td class="em__sohrs">{{ soTotal.toFixed(1) }}</td>
              </tr>
            </tfoot>
          </table>
          <template v-if="soMode === 'review'">
            <button class="em__btn em__btn--primary" :disabled="busy" @click="soApprove">
              {{ busy ? 'Working…' : 'Approve — my times are right' }}
            </button>
            <button class="em__btn" @click="soMode = 'dispute'">Something's wrong</button>
            <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
          </template>
          <template v-else>
            <label class="em__field">
              <span>Which day?</span>
              <select v-model="soDisputeDate" class="em__input">
                <option value="" disabled>Pick the day</option>
                <option v-for="d in soDates" :key="d" :value="d">{{ fmtShort(d) }}</option>
              </select>
            </label>
            <textarea
              v-model="soDisputeNote"
              class="em__input em__textarea"
              rows="3"
              placeholder="What's off? e.g. 'Held over until 0130 — extra hours never entered'"
            ></textarea>
            <button class="em__btn em__btn--primary" :disabled="busy" @click="soDisputeSend">
              {{ busy ? 'Sending…' : 'Send to the schedulers' }}
            </button>
            <button class="em__btn em__btn--ghost" @click="soMode = 'review'">Back</button>
          </template>
        </template>
        <p v-else class="em__notetext">Loading your period…</p>
      </div>
    </div>

    <!-- ── note viewer (everyone) / editor (event + day notes, editors) ── -->
    <div v-if="editor.eventInfo.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">{{ editor.eventInfo.value.ev.label }}</h3>
        <div class="em__evinfo">
          <p v-if="editor.eventInfo.value.ev.location"><span>Location</span>{{ editor.eventInfo.value.ev.location }}</p>
          <p><span>Date/Time</span>{{ evInfoWhen }}</p>
          <p v-if="editor.eventInfo.value.ev.notes"><span>Description</span>{{ editor.eventInfo.value.ev.notes }}</p>
          <p v-if="editor.eventInfo.value.ev.rows.length"><span>Staffing</span>{{ editor.eventInfo.value.ev.rows.length }} seat{{ editor.eventInfo.value.ev.rows.length === 1 ? '' : 's' }} on the schedule</p>
        </div>
        <button v-if="sched.canEdit.value" class="em__btn" @click="manageFromInfo">Manage event — slots, notes, delete</button>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>

    <div v-if="editor.note.value" class="em__overlay" @click.self="editor.closeAll()">
      <div class="em__modal">
        <h3 class="em__title">{{ editor.note.value.title }}</h3>
        <p v-if="err" class="em__error">{{ err }}</p>
        <template v-if="editor.note.value.event && sched.canEdit.value">
          <textarea v-model="noteBody" class="em__input em__textarea" rows="4"></textarea>
          <button class="em__btn em__btn--primary" :disabled="busy" @click="noteSave">
            {{ busy ? 'Saving…' : 'Save note' }}
          </button>
        </template>
        <template v-else-if="unitNoteDrafts.length && sched.canEdit.value">
          <div v-for="d in unitNoteDrafts" :key="d.id" class="em__daynote">
            <textarea v-model="d.text" class="em__input em__textarea" rows="2"></textarea>
            <button class="em__btn em__btn--primary" :disabled="busy || !d.text.trim()" @click="unitNoteSave(d)">
              {{ busy ? 'Saving…' : 'Save note' }}
            </button>
            <button class="em__btn em__btn--danger" :disabled="busy" @click="unitNoteDelete(d)">
              {{ noteDelArm === d.id ? 'Really delete?' : 'Delete note' }}
            </button>
          </div>
        </template>
        <p v-else class="em__notetext em__notetext--body">{{ editor.note.value.text }}</p>
        <button class="em__btn em__btn--ghost" @click="editor.closeAll()">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.em__daynote {
  display: grid;
  gap: 0.4rem;
  padding-bottom: 0.5rem;
  margin-bottom: 0.5rem;
  border-bottom: 1px solid var(--color-line-soft);
}

.em__daynote:last-of-type {
  border-bottom: 0;
  margin-bottom: 0;
}

.em__notetext {
  font-size: 0.8rem;
  color: var(--color-muted);
  margin: 0.1rem 0 0.2rem;
  line-height: 1.45;
}

.em__notetext--short {
  color: #92600a;
  font-weight: 600;
}

.em__notetext--body {
  font-size: 0.9rem;
  color: var(--color-ink);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* ── attestation + sign-off drawers ── */
.em__attprog {
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--color-muted);
  margin: -0.2rem 0 0.3rem;
}

.em__attunit {
  border: 1px solid var(--color-line-soft);
  border-radius: 10px;
  padding: 0.5rem 0.65rem;
  margin-bottom: 0.55rem;
  display: grid;
  gap: 0.3rem;
}

.em__atthead {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.85rem;
  color: var(--color-ink);
}

.em__attstate {
  margin-left: auto;
  font-size: 0.72rem;
  font-weight: 650;
  color: oklch(0.5 0.12 148);
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  text-align: right;
}

.em__attstate--flag {
  color: oklch(0.52 0.16 60);
}

.em__attundo {
  border: 0;
  background: none;
  color: var(--color-muted);
  cursor: pointer;
  font-size: 0.8rem;
  padding: 0 2px;
}

.em__attundo:hover {
  color: var(--color-danger-500);
}

.em__attrow {
  margin: 0;
  font-size: 0.78rem;
  color: var(--color-ink-soft);
  font-variant-numeric: tabular-nums;
}

.em__attrow--open {
  color: var(--color-danger-500);
}

.em__attnote {
  margin: 0;
  font-size: 0.78rem;
  color: oklch(0.52 0.16 60);
  font-style: italic;
}

.em__attbtns {
  display: flex;
  gap: 0.5rem;
}

.em__attbtns .em__btn {
  flex: 1;
}

.em__sotable {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
  margin-bottom: 0.4rem;
}

.em__sotable td {
  padding: 0.3rem 0.4rem;
  border-bottom: 1px solid var(--color-line-soft);
}

.em__sohrs {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
}

.em__sotable tfoot td {
  border-bottom: 0;
  font-weight: 700;
  color: var(--color-ink);
}

.em__sooff td {
  color: oklch(0.5 0.12 60);
}

.em__sodone {
  font-size: 0.9rem;
  font-weight: 650;
  color: oklch(0.45 0.12 148);
}

.em__toast {
  position: fixed;
  bottom: 1.2rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  background: var(--color-brand-800);
  color: white;
  font-size: 0.85rem;
  font-weight: 600;
  padding: 0.5rem 1rem;
  border-radius: 999px;
  box-shadow: var(--shadow-lg);
  margin: 0;
}

.em-toast-enter-active,
.em-toast-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.em-toast-enter-from,
.em-toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}

/* SIDE DRAWERS (locked 2026-09-24): every editor surface slides in
   from the right so the board stays visible behind it — desktop gets a
   full-height panel, phones get a bottom sheet. Same markup, only the
   frame changed. */
.em__overlay {
  position: fixed;
  inset: 0;
  background: oklch(0.18 0.015 260 / 0.4);
  backdrop-filter: blur(1.5px);
  display: flex;
  align-items: stretch;
  justify-content: flex-end;
  z-index: 60;
  padding: 0;
}

.em__modal {
  background: var(--color-surface);
  border: 0;
  border-left: 1px solid var(--color-line);
  border-radius: 0;
  box-shadow: -18px 0 44px oklch(0.2 0.03 260 / 0.24);
  padding: 1.15rem 1.25rem 1.2rem;
  width: min(430px, 94vw);
  max-height: none;
  height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  animation: em-slidein 0.16s ease-out;
}

@keyframes em-slidein {
  from {
    transform: translateX(26px);
    opacity: 0.6;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .em__modal {
    animation: none;
  }
}

/* phones: bottom sheet — same content, thumb-reachable */
@media (max-width: 700px) {
  .em__overlay {
    align-items: flex-end;
    justify-content: stretch;
  }

  .em__modal {
    width: 100%;
    height: auto;
    max-height: 88dvh;
    border-left: 0;
    border-top: 1px solid var(--color-line);
    border-radius: 16px 16px 0 0;
    box-shadow: 0 -14px 40px oklch(0.2 0.03 260 / 0.24);
    animation: em-slideup 0.16s ease-out;
  }

  @keyframes em-slideup {
    from {
      transform: translateY(30px);
      opacity: 0.6;
    }
    to {
      transform: translateY(0);
      opacity: 1;
    }
  }
}

.em__title {
  font-family: var(--font-display);
  font-size: 1.15rem;
  color: var(--color-brand-800);
  margin: 0;
}

/* pickup requests inside the open-seat drawer */
.em__pickups {
  border: 1px solid var(--color-line-soft);
  border-radius: 9px;
  padding: 0.5rem 0.7rem 0.55rem;
}

.em__pickhead {
  font-size: 0.62rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  font-weight: 700;
  color: var(--color-ink);
  margin: 0 0 0.3rem;
}

.em__pickrow {
  padding: 0.3rem 0;
  border-bottom: 1px solid var(--color-line-soft);
}

.em__pickrow:last-of-type {
  border-bottom: 0;
}

.em__pickmain {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  margin: 0;
}

.em__pickname {
  font-weight: 650;
  color: var(--color-ink);
}

.em__picksub {
  font-size: 0.72rem;
  color: var(--color-muted);
  margin-left: auto;
  white-space: nowrap;
}

.em__pickhours {
  font-size: 0.74rem;
  color: var(--color-muted);
  margin: 1px 0 0;
  font-variant-numeric: tabular-nums;
}

.em__pickwarn {
  display: inline-block;
  font-size: 0.66rem;
  font-weight: 600;
  border-radius: 5px;
  padding: 1px 6px;
  margin-left: 6px;
  background: var(--color-warning-50, oklch(0.97 0.03 86.8));
  color: oklch(0.45 0.12 60);
}

.em__picknote {
  font-size: 0.7rem;
  color: var(--color-muted);
  margin: 0.35rem 0 0;
}

.em__sub {
  font-size: 0.82rem;
  color: var(--color-muted);
  margin: -0.3rem 0 0;
  font-variant-numeric: tabular-nums;
}

.em__field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.7rem;
  color: var(--color-muted);
}

/* Event Details card — labeled rows, Aladtec-dialog style. */
.em__leavebal {
  font-size: 0.74rem;
  color: var(--color-muted);
  margin: -0.1rem 0 0;
}

.em__leavebal--short {
  color: var(--color-danger-500);
  font-weight: 600;
}

.em__evinfo {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  margin: 0.1rem 0 0.3rem;
}

.em__evinfo p {
  display: flex;
  gap: 0.6rem;
  margin: 0;
  font-size: 0.85rem;
  line-height: 1.45;
}

.em__evinfo p > span {
  flex: 0 0 5.2rem;
  text-align: right;
  font-size: 0.62rem;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-muted);
  padding-top: 0.16rem;
}

.em__input {
  font: inherit;
  font-size: 0.85rem;
  padding: 0.32rem 0.45rem;
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--color-ink);
}

.em__input--time {
  width: 105px;
}

.em__input--num {
  width: 64px;
}

.em__textarea {
  resize: vertical;
  font-family: inherit;
}

.em__times {
  display: flex;
  gap: 0.7rem;
  font-size: 0.8rem;
  color: var(--color-muted);
  align-items: center;
  flex-wrap: wrap;
}

.em__check {
  font-size: 0.82rem;
  color: var(--color-ink-soft);
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

/* Drawer buttons follow the system (locked 2026-09-24): quiet
   underlined text links, one flat navy 4px primary per drawer. */
.em__btn {
  font: inherit;
  font-size: 0.82rem;
  font-weight: 650;
  padding: 2px;
  border: 0;
  background: none;
  color: var(--color-ink-soft);
  cursor: pointer;
  text-align: left;
  align-self: flex-start;
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
  text-decoration-color: var(--color-line);
}

.em__btn:hover:not(:disabled) {
  text-decoration-color: var(--color-accent-600);
}

.em__btn--primary,
.em__btn--primary:hover {
  border: 1px solid var(--color-brand-800);
  border-radius: 4px;
  background: var(--color-brand-800);
  color: white;
  font-weight: 700;
  padding: 7px 14px;
  text-align: center;
  text-decoration: none;
}

.em__btn--danger {
  color: var(--color-muted);
}

.em__btn--danger:hover:not(:disabled) {
  color: var(--color-danger-500);
  text-decoration-color: var(--color-danger-500);
}

.em__btn--ghost,
.em__btn--ghost:hover {
  color: var(--color-muted);
}

.em__btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.em__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1.1rem;
}

.em__scope {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.82rem;
  color: var(--color-ink-soft);
}

.em__scope label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.em__div {
  text-align: center;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-top: 0.2rem;
}

.em__error {
  color: var(--color-danger-500);
  font-size: 0.85rem;
  margin: 0;
}

.em__empty {
  color: var(--color-muted);
  font-size: 0.85rem;
  margin: 0;
}

.em__warnbox {
  border: 1px solid oklch(0.85 0.08 60);
  background: var(--color-warning-50);
  border-radius: 9px;
  padding: 0.5rem 0.7rem;
}

.em__warnhead {
  font-size: 0.78rem;
  font-weight: 700;
  color: oklch(0.45 0.12 60);
  margin: 0 0 0.25rem;
}

.em__warnlist {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.84rem;
  color: var(--color-ink-soft);
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.em__evrow {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.84rem;
  border-bottom: 1px solid var(--color-line-soft);
  padding: 0.2rem 0;
}

.em__evname {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-ink);
}

.em__evname--open {
  color: var(--color-danger-500);
  font-weight: 600;
}

.em__evtime {
  font-size: 0.76rem;
  color: var(--color-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-left: auto;
}

.em__evtools {
  display: inline-flex;
  gap: 0.3rem;
  flex: none;
}

.em__mini {
  font: inherit;
  font-size: 0.7rem;
  font-weight: 600;
  padding: 0.1rem 0.45rem;
  border: 1px solid var(--color-line);
  border-radius: 6px;
  background: var(--color-surface);
  color: var(--color-ink-soft);
  cursor: pointer;
}

.em__mini--danger {
  color: var(--color-danger-500);
}

.em__mini--save {
  color: white;
  background: var(--color-brand-800);
  border-color: var(--color-brand-800);
}

.em__evretime {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 0.5rem;
  font-size: 0.78rem;
  color: var(--color-ink-soft);
  padding: 0.35rem 0 0.45rem;
  border-bottom: 1px solid var(--color-line-soft);
}

.em__evretime label {
  display: inline-flex;
  flex-direction: column;
  gap: 0.15rem;
  font-weight: 600;
}

.em__evretime .em__mini--save {
  padding: 0.35rem 0.7rem;
}

.em__evadd {
  display: flex;
  gap: 0.4rem;
}
</style>
