import { useSchedule, todayCentralIso, platoonFor, type TimeSegment } from '@/composables/useSchedule'
import { usePipeline } from '@/composables/usePipeline'
import { useFtep } from '@/composables/useFtep'
import { useFtepDayOverrides } from '@/composables/useFtepDayOverrides'
import { activeTransitionFor, ftepLadderKeyFor, TRANSITIONS } from '@/constants/pipelineGates'
import {
  FTEP_PROGRAM_PHASES,
  FTEP_DAY_STANDARDS,
  FTEP_CALENDAR_RULES,
  type PhaseDayStandard,
} from '@/constants/ftepForms'
import type { PipelinePerson } from '@/types'

/**
 * Schedule-linked FTEP timeline (Program Guide v1.0 §4/§5).
 *
 * Replaces hand-tracked phase days: a trainee's training days are
 * derived from the live schedule — every 24-hour work date where they
 * hold coverage on a unit ALONGSIDE an FTO counts one training day
 * toward the phase whose window contains it (only FTO days count;
 * overtime without an FTO explicitly does not — Guide §5). DORs match
 * by eval date, and the published minimum/standard/maximum day tables
 * project the dates each phase — and testing eligibility — should
 * land at both standard and minimum pace.
 *
 * Read-only overlay: nothing here writes to ftep_phase_progress; the
 * stepper's manual day list keeps working as an override/plan.
 */

export interface FtepDayRow {
  dateIso: string
  unitCode: string
  ftoNames: string[]
  /** false = worked without an FTO — shown, but doesn't count. */
  counts: boolean
  /** Counted because the trainee covered the medic seat on their own
   *  scheduled rotation day (Chief filled an open spot with them) —
   *  progress shouldn't stall (Justin, 2026-12-02). Applies with no
   *  FTO aboard, or with only an EMT/AEMT FTO in a paramedic phase.
   *  Overtime pickups on an off-platoon day and events never credit. */
  coveredMedic: boolean
  /** An EMT/AEMT-level FTO was aboard but doesn't qualify for this
   *  phase (paramedic phases need a paramedic FTO — the only basic-FTO
   *  windows are the EMT track and P1C Operations Orientation). */
  basicFtoOnly: boolean
  future: boolean
  dor: 'submitted' | 'missing' | 'upcoming'
  /** The matching counting DOR (±1 day — 24-hr shifts), for the ledger link. */
  dorReportId: string | null
  dorDayNo: string | null
  phaseKey: string | null
  /** A clinical editor corrected this date by hand (ftep_day_overrides). */
  overridden: boolean
  overrideReason: string | null
}

export interface FtepPhaseTimeline {
  key: string
  no: number
  label: string
  startedAt: string | null
  completedAt: string | null
  ftoName: string | null
  standard: PhaseDayStandard | null
  actual: number
  status: 'complete' | 'current' | 'upcoming'
  days: FtepDayRow[]
  /** Projected dates (current/upcoming phases only). */
  estStdStart: string | null
  estStdEnd: string | null
  estMinEnd: string | null
}

export interface FtepGateChip {
  key: string
  label: string
  complete: boolean
}

export interface FtepTimeline {
  transition: 'P1C_P1' | 'P1_P2' | 'EC_EMT'
  accelerated: boolean
  /** No phase row carried a date — the first field phase was anchored
   *  from the record's enrollment (working start) as a fallback. */
  impliedStart: boolean
  /** The program's start — earliest phase anchor, enrollment fallback. */
  programStartedAt: string | null
  phases: FtepPhaseTimeline[]
  /** Next scheduled qualifying days (with FTO) on the calendar. */
  upcoming: FtepDayRow[]
  /** Worked days with NO FTO in the phase window — visibility only. */
  notCounting: FtepDayRow[]
  estTestStd: string | null
  estTestMin: string | null
  /** Guide v1.2 §4 calendar window from the track's anchor date:
   *  earliest the trainee may test (null = no floor for this track)
   *  and the calendar cap (past it needs Clinical review). */
  floorAt: string | null
  capAt: string | null
  /** Every FTO who has trained this person so far (phase rows + day
   *  log) — the final evaluation must be run by someone NOT here. */
  ftosUsed: string[]
  /** The final-evaluation phase key (needs a DIFFERENT FTO). */
  finalPhaseKey: string
  gates: FtepGateChip[]
  /** True when no phase has a start date — nothing to anchor days to. */
  unanchored: boolean
}

const NON_TRAINING_KINDS = new Set(['timeoff', 'student', 'event'])
const MIN_OVERLAP_MS = 60 * 60_000

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function addMonthsIso(iso: string, months: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + months)
  return d.toISOString().slice(0, 10)
}

function shiftIso(iso: string, by: { days?: number; months?: number }): string {
  return by.months ? addMonthsIso(iso, by.months) : addDaysIso(iso, by.days ?? 0)
}

/** Mean spacing between consecutive dates, whole days, at least 1. */
function meanGapDays(dates: string[]): number | null {
  if (dates.length < 2) return null
  let sum = 0
  for (let i = 1; i < dates.length; i++) {
    sum +=
      (new Date(`${dates[i]}T00:00:00Z`).getTime() -
        new Date(`${dates[i - 1]}T00:00:00Z`).getTime()) /
      86_400_000
  }
  return Math.max(1, Math.round(sum / (dates.length - 1)))
}

export async function buildFtepTimeline(
  person: PipelinePerson,
  opts?: { segs?: TimeSegment[] },
): Promise<FtepTimeline | null> {
  /* NEOP maps to the cert's first field ladder (the Aug-17 cohort rode
     phases while their working phase still said NEOP — the timeline
     never hides on a stale pointer); EMT-B hires ride the EC track.
     Legacy/rideup/AEMT tracks have no day tables. */
  const raw = activeTransitionFor(person.record)
  const transition = ftepLadderKeyFor(person.record)
  if (!transition) return null

  const sched = useSchedule()
  const pipeline = usePipeline()
  const ftep = useFtep()
  await sched.ensureLoaded()

  const accelerated = transition === 'P1_P2' && person.record.p2Accelerated
  const standards = FTEP_DAY_STANDARDS[accelerated ? 'P1_P2_ACCEL' : transition]
  const programPhases = FTEP_PROGRAM_PHASES[transition].filter((p) => !p.noFto)
  const rows = new Map(pipeline.phasesFor(person.record.id).map((r) => [r.phaseKey, r]))

  const today = todayCentralIso()
  /* A phase's window opens at its recorded start OR its first planned
     day - the stepper often carries scheduled days before anyone sets
     a start date. */
  const effStartRaw = (key: string): string | null => {
    const r = rows.get(key)
    return r?.startedAt ?? r?.scheduledDays[0] ?? null
  }
  /* Enrolled on the record but no phase row anchored — the file says
     "working P2" while the ladder sat untouched (Brianna, 2026-10-22):
     fall back to the record's working start as the FIRST field phase's
     anchor so days count and projections run. A real date set on the
     stepper or the Advancement drawer replaces it the moment it lands.
     NEOP-mapped records are excluded — academy week is not phase 1. */
  const firstFieldKey = programPhases[0]!.key
  const syntheticStart =
    raw !== 'NEOP' &&
    person.record.workingStartedAt &&
    !programPhases.some((p) => effStartRaw(p.key))
      ? person.record.workingStartedAt
      : null
  const effStart = (key: string): string | null =>
    effStartRaw(key) ?? (key === firstFieldKey ? syntheticStart : null)
  const starts = programPhases
    .map((p) => effStart(p.key))
    .filter((s): s is string => !!s)
  if (person.record.workingStartedAt) starts.push(person.record.workingStartedAt)
  const unanchored = starts.length === 0
  const rangeStart = starts.length
    ? [...starts].sort()[0]!
    : addDaysIso(today, -60)
  const startIso = rangeStart < addDaysIso(today, -240) ? addDaysIso(today, -240) : rangeStart
  const endIso = addDaysIso(today, 112)

  let segs: TimeSegment[]
  if (opts?.segs) {
    segs = opts.segs
  } else {
    const res = await sched.fetchTimeSegments(startIso, endIso)
    if (res.error) throw new Error(res.error)
    segs = res.segs
  }

  /* Trainee's coverage per work date + everyone sharing the unit. */
  const unitById = new Map(sched.units.value.map((u) => [u.id, u]))
  const mine = segs.filter(
    (s) => s.userId === person.userId && s.unitId && !NON_TRAINING_KINDS.has(s.kind),
  )
  const othersByDateUnit = new Map<string, TimeSegment[]>()
  for (const s of segs) {
    if (s.userId === person.userId || !s.unitId) continue
    if (s.kind === 'timeoff' || s.kind === 'student') continue
    const k = `${s.dateIso}|${s.unitId}`
    if (!othersByDateUnit.has(k)) othersByDateUnit.set(k, [])
    othersByDateUnit.get(k)!.push(s)
  }

  /* FTO classification by scheduling credential. An EMT/AEMT FTO only
     qualifies on the EMT track and in P1C Operations Orientation
     (the printed checklist's "1 tour · EMT FTO") — every other
     paramedic-track phase needs a paramedic-level FTO (Justin,
     2026-12-02: Maddie White's EMT-FTO days were crediting Dennis Ho's
     P1→P2 count). Anything not EMT/AEMT-prefixed reads as paramedic. */
  type FtoLevel = 'paramedic' | 'basic'
  function ftoLevel(userId: string): FtoLevel | null {
    const cred = sched.personById.value.get(userId)?.credential ?? ''
    const flagged =
      cred.endsWith('-FTO') ||
      (pipeline.allPeople.value.find((p) => p.userId === userId)?.record.isFto ?? false)
    if (!flagged) return null
    return /^(EMT|AEMT)/i.test(cred) ? 'basic' : 'paramedic'
  }

  /* Counting DORs by eval date; a shift day matches ±1 (24-hr shifts
     often push the DOR to the next calendar day). */
  const dorByDate = new Map(
    ftep.reports.value
      .filter(
        (r) =>
          r.kind === 'dor' &&
          r.traineeId === person.userId &&
          r.status === 'submitted' &&
          !r.payload.excludedFromRecord,
      )
      .map((r) => [r.evalDate, r] as const),
  )
  function dorNearDate(dateIso: string) {
    return (
      dorByDate.get(dateIso) ??
      dorByDate.get(addDaysIso(dateIso, 1)) ??
      dorByDate.get(addDaysIso(dateIso, -1)) ??
      null
    )
  }

  /* One day row per work date the trainee is on a truck. */
  const byDate = new Map<string, { unitId: string; segs: TimeSegment[] }>()
  for (const s of mine) {
    const cur = byDate.get(s.dateIso)
    if (cur) cur.segs.push(s)
    else byDate.set(s.dateIso, { unitId: s.unitId!, segs: [s] })
  }
  /* Covering the medic seat on the trainee's OWN rotation day counts
     even with no FTO aboard: the Chief moving a trainee to fill an
     open paramedic spot must not stall their day count (Justin,
     2026-12-02 — happened to Dennis Ho). The platoon test is the
     overtime guard: a pickup on an off-platoon day never credits, and
     events/time-off/student rows are already filtered out above. */
  const traineeShift = sched.personById.value.get(person.userId)?.shift ?? null
  const MEDIC_SEAT = /paramedic|medic|aic/i
  /* Per-date raw facts kept aside for the phase-aware qualification
     pass below (it needs phaseKey, which isn't assigned yet here). */
  const dayFacts = new Map<string, { para: boolean; basic: boolean; medicSeat: boolean }>()
  const dayRows: FtepDayRow[] = [...byDate.entries()]
    .map(([dateIso, d]) => {
      const ftos = new Map<string, { name: string; level: FtoLevel }>()
      for (const seg of d.segs) {
        for (const o of othersByDateUnit.get(`${dateIso}|${seg.unitId}`) ?? []) {
          const overlap = Math.min(seg.endMs, o.endMs) - Math.max(seg.startMs, o.startMs)
          if (overlap < MIN_OVERLAP_MS) continue
          const level = ftoLevel(o.userId)
          if (!level) continue
          ftos.set(o.userId, {
            name: sched.personById.value.get(o.userId)?.fullName ?? 'FTO',
            level,
          })
        }
      }
      const para = [...ftos.values()].some((f) => f.level === 'paramedic')
      const basic = [...ftos.values()].some((f) => f.level === 'basic')
      /* Trainee held the medic seat on their OWN rotation day — the
         platoon test is the overtime/swap guard (an off-platoon pickup
         never credits); events/time-off are already filtered out. */
      const medicSeat =
        traineeShift !== null &&
        platoonFor(dateIso) === traineeShift &&
        d.segs.some((s) => s.unitId && MEDIC_SEAT.test(s.source))
      dayFacts.set(dateIso, { para, basic, medicSeat })
      const coveredMedic = ftos.size === 0 && medicSeat
      const future = dateIso > today
      const dorReport = future ? null : dorNearDate(dateIso)
      return {
        dateIso,
        unitCode: unitById.get(d.unitId)?.code ?? '',
        ftoNames: [...ftos.values()].map((f) => f.name),
        counts: ftos.size > 0 || coveredMedic,
        coveredMedic,
        basicFtoOnly: false,
        future,
        dor: future ? ('upcoming' as const) : dorReport ? ('submitted' as const) : ('missing' as const),
        dorReportId: dorReport?.id ?? null,
        dorDayNo: dorReport?.payload.trainingDayNo ?? null,
        phaseKey: null,
        overridden: false,
        overrideReason: null,
      }
    })
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso))

  /* Hand corrections win over the schedule derivation: exclude a day
     that shouldn't count (rode as a third) or count an edge case —
     including a date the schedule doesn't even show (synthetic row). */
  const dayOv = useFtepDayOverrides()
  await dayOv.ensureLoaded()
  for (const o of dayOv.overridesFor(person.record.id)) {
    const row = dayRows.find((d) => d.dateIso === o.onDate)
    if (row) {
      if (row.future) continue
      row.counts = o.counts
      row.overridden = true
      row.overrideReason = o.reason || null
    } else if (o.onDate <= today && o.counts) {
      const dorReport = dorNearDate(o.onDate)
      dayRows.push({
        dateIso: o.onDate,
        unitCode: '',
        ftoNames: [],
        counts: true,
        coveredMedic: false,
        basicFtoOnly: false,
        future: false,
        dor: dorReport ? 'submitted' : 'missing',
        dorReportId: dorReport?.id ?? null,
        dorDayNo: dorReport?.payload.trainingDayNo ?? null,
        phaseKey: null,
        overridden: true,
        overrideReason: o.reason || null,
      })
    }
  }
  dayRows.sort((a, b) => a.dateIso.localeCompare(b.dateIso))

  /* Allocate past days to the phase whose window holds them: latest
     phase started on/before the day and not completed before it. */
  const windows = programPhases
    .map((p) => ({ key: p.key, start: effStart(p.key), row: rows.get(p.key) }))
    .filter((w) => !!w.start)
  function phaseFor(dateIso: string): string | null {
    let hit: { key: string; started: string } | null = null
    for (const w of windows) {
      const started = w.start!
      const ended = w.row?.completedAt ?? null
      if (started <= dateIso && (!ended || dateIso <= ended)) {
        if (!hit || started > hit.started) hit = { key: w.key, started }
      }
    }
    return hit?.key ?? null
  }
  for (const d of dayRows) {
    if (!d.future) d.phaseKey = phaseFor(d.dateIso)
  }

  /* Phase-aware FTO qualification (Justin, 2026-12-02). An EMT/AEMT
     FTO qualifies only on the EMT track and in P1C phase 1 (Operations
     Orientation). In any later paramedic phase a basic FTO aboard
     means the TRAINEE was the lead medic, so the day credits only by
     the covered-medic rule: medic seat on their own rotation day
     (a coverage move) — a swap or OT pickup never counts. Runs after
     phase allocation because it needs phaseKey; hand overrides win. */
  const basicFtoOk = (phaseKey: string | null): boolean =>
    transition === 'EC_EMT' || (transition === 'P1C_P1' && phaseKey === 'phase1')
  for (const d of dayRows) {
    if (d.future || d.overridden) continue
    const f = dayFacts.get(d.dateIso)
    if (!f) continue // synthetic override rows carry no schedule facts
    const ftoQualifies = f.para || (f.basic && basicFtoOk(d.phaseKey))
    d.coveredMedic = !ftoQualifies && f.medicSeat
    d.basicFtoOnly = !ftoQualifies && f.basic
    d.counts = ftoQualifies || d.coveredMedic
  }

  /* Projection: walk the trainee's REAL scheduled days (Guide v1.2 —
     training is "ridden on the trainee's normal schedule with their
     FTO"). FTO-paired days count as themselves; scheduled workdays
     past the last FTO assignment count too, since FTO pairings simply
     haven't been entered that far out — but a workday WITHOUT an FTO
     before that point was deliberately left untrained and is skipped.
     Past the loaded horizon, extrapolate at the trainee's own rotation
     (mean gap of scheduled days — a 48/96 alternates 1/5 ≈ every 3rd
     day), falling back to their recent worked cadence, then 3. */
  const futureQual = dayRows.filter((d) => d.future && d.counts).map((d) => d.dateIso)
  const lastFtoAssigned = futureQual.length ? futureQual[futureQual.length - 1]! : null
  const futurePlan = dayRows
    .filter(
      (d) =>
        d.future && (d.counts || lastFtoAssigned === null || d.dateIso > lastFtoAssigned),
    )
    .map((d) => d.dateIso)
  const pastWorked = dayRows
    .filter((d) => !d.future)
    .map((d) => d.dateIso)
    .slice(-10)
  const cadence = meanGapDays(futurePlan) ?? meanGapDays(pastWorked) ?? 3
  function makeWalker() {
    let idx = 0
    let last = futurePlan.length ? null : today
    return (count: number): { first: string | null; last: string | null } => {
      let first: string | null = null
      let d: string | null = null
      for (let i = 0; i < count; i++) {
        if (idx < futurePlan.length) {
          d = futurePlan[idx]!
          last = d
          idx++
        } else {
          last = addDaysIso(last ?? today, cadence)
          d = last
        }
        if (first === null) first = d
      }
      return { first, last: d }
    }
  }

  const phases: FtepPhaseTimeline[] = []
  let current: string | null = null
  for (const p of programPhases) {
    const row = rows.get(p.key)
    const std = standards[p.key] ?? null
    const days = dayRows.filter((d) => d.phaseKey === p.key)
    const actual = days.filter((d) => d.counts).length
    let status: FtepPhaseTimeline['status'] = 'upcoming'
    if (row?.completedAt) status = 'complete'
    else if (effStart(p.key) && !current) {
      status = 'current'
      current = p.key
    }
    phases.push({
      key: p.key,
      no: p.no,
      label: p.label,
      startedAt: effStart(p.key),
      completedAt: row?.completedAt ?? null,
      ftoName: row?.ftoName ?? null,
      standard: std,
      actual,
      status,
      days,
      estStdStart: null,
      estStdEnd: null,
      estMinEnd: null,
    })
  }

  const stdWalk = makeWalker()
  const minWalk = makeWalker()
  let estTestStd: string | null = null
  let estTestMin: string | null = null
  for (const ph of phases) {
    if (ph.status === 'complete' || !ph.standard) continue
    const remStd = Math.max(0, ph.standard.std - (ph.status === 'current' ? ph.actual : 0))
    const remMin = Math.max(0, ph.standard.min - (ph.status === 'current' ? ph.actual : 0))
    const w1 = stdWalk(remStd)
    const w2 = minWalk(remMin)
    ph.estStdStart = ph.status === 'current' ? ph.startedAt : w1.first
    ph.estStdEnd = remStd === 0 ? today : w1.last
    ph.estMinEnd = remMin === 0 ? today : w2.last
    estTestStd = ph.estStdEnd
    estTestMin = ph.estMinEnd
  }

  /* Test-day chips track the transition's own exam gates (the printed
     checklists differ per track: EC has no mega code, P1→P2 has two). */
  const gateRows = pipeline.gatesFor(person.record.id).filter((g) => g.transition === transition)
  const gates: FtepGateChip[] = TRANSITIONS[transition].gates
    .filter((g) => g.kind === 'exam')
    .map((g) => ({
      key: g.key,
      label: g.label,
      complete: gateRows.some((x) => x.gateKey === g.key && x.status === 'complete'),
    }))

  /* FTOs used are CREDENTIAL-scoped (Justin, 2026-10-22): once someone
     credentials as P1 and starts toward P2, only FTOs from THAT
     program count against the different-FTO rule — so the day-log
     side only counts days allocated to this transition's phases. */
  const ftosUsed = [
    ...new Set([
      ...programPhases.map((p) => rows.get(p.key)?.ftoName).filter((n): n is string => !!n),
      ...dayRows.filter((d) => !d.future && d.counts && d.phaseKey).flatMap((d) => d.ftoNames),
    ]),
  ]

  /* The program's anchor — the earliest phase start (synthetic
     enrollment fallback included), for the card header. */
  const phaseStarts = programPhases
    .map((p) => effStart(p.key))
    .filter((s): s is string => !!s)
    .sort()
  const programStartedAt = phaseStarts[0] ?? person.record.workingStartedAt ?? null

  /* Calendar window (Guide v1.2 §4): P1→P2 counts from enrollment in
     the P2 process; the new-hire tracks from the first field day after
     academy. The floor is a hard earliest-test date — a projection may
     never land before it, however fast the days accrue. */
  const calRules = FTEP_CALENDAR_RULES[accelerated ? 'P1_P2_ACCEL' : transition]
  const calAnchor =
    transition === 'P1_P2'
      ? (person.record.workingStartedAt ?? programStartedAt)
      : programStartedAt
  const floorAt = calAnchor && calRules.floor ? shiftIso(calAnchor, calRules.floor) : null
  const capAt = calAnchor ? shiftIso(calAnchor, calRules.cap) : null
  if (floorAt) {
    if (estTestMin && estTestMin < floorAt) estTestMin = floorAt
    if (estTestStd && estTestStd < floorAt) estTestStd = floorAt
  }

  return {
    transition,
    accelerated,
    impliedStart: syntheticStart !== null,
    programStartedAt,
    phases,
    ftosUsed,
    finalPhaseKey: programPhases[programPhases.length - 1]!.key,
    upcoming: dayRows.filter((d) => d.future && d.counts).slice(0, 8),
    notCounting: dayRows.filter((d) => !d.future && !d.counts && d.phaseKey !== null),
    estTestStd,
    estTestMin,
    floorAt,
    capAt,
    gates,
    unanchored,
  }
}
