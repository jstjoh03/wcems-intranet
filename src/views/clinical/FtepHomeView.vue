<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronDown, Download, FileText, Check, Inbox, FileWarning, CalendarClock } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import FtepPhaseStepper from '@/components/clinical/FtepPhaseStepper.vue'
import FtepSectionTabs from '@/components/clinical/FtepSectionTabs.vue'
import FtepTraineeQuickview from '@/components/clinical/FtepTraineeQuickview.vue'
import FtepTraineeCard from '@/components/clinical/FtepTraineeCard.vue'
import AdvancementRecordDrawer from '@/components/clinical/AdvancementRecordDrawer.vue'
import TestScheduleModal from '@/components/clinical/TestScheduleModal.vue'
import ClinicalMessageThread from '@/components/clinical/ClinicalMessageThread.vue'
import { useClinicalDocs } from '@/composables/useClinicalDocs'
import { useClinical } from '@/composables/useClinical'
import { useFtep } from '@/composables/useFtep'
import { useAuthStore } from '@/stores/auth'
import { activeTransitionFor, ftepLadderKeyFor, gateItemsFor, icrRequirementPhrase, icrTargetFor, petitionItemsFor, phaseLabel, TRANSITIONS } from '@/constants/pipelineGates'
import { FTEP_PROGRAM_PHASES, type FtepProgramPhase } from '@/constants/ftepForms'
import { buildDorDateSet, missingDorDays } from '@/lib/ftepSchedule'
import { buildFtepTimeline, type FtepTimeline } from '@/composables/useFtepTimeline'
import { runFtepAutoAdvance } from '@/composables/useFtepAutoAdvance'
import ScheduleSpinner from '@/views/schedule/ScheduleSpinner.vue'
import { useSchedule, todayCentralIso, type TimeSegment } from '@/composables/useSchedule'
import { usePipeline } from '@/composables/usePipeline'
import { generateFtepReportPdf } from '@/lib/ftepReportPdf'
import { supabase } from '@/lib/supabase'
import type { FtepReport, PipelinePerson } from '@/types'

/**
 * FTEP home — the FTO's working surface. Active trainees with live
 * DOR/ICR rollups, one Actions menu per trainee (resume-aware), the
 * evaluator's open drafts, and — for clinical editors — the
 * unreviewed-submissions queue (the "Clinical gets notified" loop).
 */

const router = useRouter()
const auth = useAuthStore()
const { ready, canViewBoard, canEdit, clinicalPeople, personById, ftepTrackFor, manualRideouts, gateStatsFor, gatesFor } = useClinical()
const { phasesFor } = usePipeline()
const ftep = useFtep()

watch(
  [ready, canViewBoard],
  ([r, ok]) => {
    if (r && !ok) router.replace('/clinical-development')
  },
  { immediate: true },
)

/** Trainees grouped by FTEP track — the programs carry different
 *  requirements and must read as distinct. "Mine" (ftoName matches
 *  the signed-in evaluator) sort first within each group. */
const TRACK_ORDER = ['new', 'ec', 'legacy', 'rideup', 'aemt'] as const
const TRACK_HINTS: Record<string, string> = {
  new: 'DOR average over the final four (floor 3.5) · 10 scored ALS ICRs',
  ec: 'EMT candidates · DOR floor 3.5 · 5 scored ICRs (BLS form) · partner tour doubles as the final evaluation',
  legacy: '10 call evaluations per credentialing rung — filed as portal ICRs (Jotform retired 2026-08-31; historical evals already counted) · no DOR tracking',
  rideup: '4 × 12-hr rideouts with a supervisor · skills check-offs · protocol test — no ICR count',
  aemt: 'Skills checklists · medication administration sign-off · protocol exam',
}
const groups = computed(() => {
  const myLast = (auth.appUser?.lastName ?? '').toLowerCase()
  const mine = (p: PipelinePerson) =>
    !!myLast && (p.record.ftoName ?? '').toLowerCase().includes(myLast) ? 0 : 1
  const all = clinicalPeople.value.filter((p) => activeTransitionFor(p.record) !== null)
  return TRACK_ORDER.map((key) => ({
    key,
    label: {
      new: 'FTEP — paramedic program',
      ec: 'FTEP — EMT candidates (EC)',
      legacy: 'Legacy track',
      rideup: 'Ride-up supervisor (P2 → P3)',
      aemt: 'AEMT upgrade',
    }[key],
    hint: TRACK_HINTS[key],
    people: all
      .filter((p) => ftepTrackFor(p)?.key === key)
      .sort((a, b) => mine(a) - mine(b) || a.fullName.localeCompare(b.fullName)),
  })).filter((g) => g.people.length > 0)
})

const openMenu = ref<string | null>(null)
function toggleMenu(id: string) {
  openMenu.value = openMenu.value === id ? null : id
}
function onDocClick(e: MouseEvent) {
  const t = e.target as HTMLElement
  if (!t.closest?.('.fh__menuwrap')) openMenu.value = null
  if (!t.closest?.('.fh__triagewrap')) triageOpen.value = null
}
onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))

/* ── Queue triage — include/exclude right from the review line ──────
   ICRs: counts toward the required 10 (same flag Submissions edits).
   DORs: excluded from the record entirely (rolling average, rideout
   counts, scheduled-day matching). Excluding documents a reason. */
const triageOpen = ref<string | null>(null)
const triageExcluding = ref<string | null>(null)
const triageReason = ref('')
const triageBusy = ref(false)

function triageState(r: FtepReport): 'counts' | 'excluded' {
  if (r.kind === 'icr') return r.payload.countsToward10 ? 'counts' : 'excluded'
  return r.payload.excludedFromRecord ? 'excluded' : 'counts'
}

function toggleTriage(r: FtepReport) {
  triageExcluding.value = null
  triageReason.value = ''
  triageOpen.value = triageOpen.value === r.id ? null : r.id
}

async function triageInclude(r: FtepReport) {
  if (triageBusy.value) return
  triageBusy.value = true
  const res =
    r.kind === 'icr' ? await ftep.setIcrCounts(r.id, true) : await ftep.setDorExcluded(r.id, false)
  triageBusy.value = false
  if (res.ok) triageOpen.value = null
}

function startExclude(r: FtepReport) {
  triageExcluding.value = r.id
  triageReason.value = ''
}

async function confirmExclude(r: FtepReport) {
  if (triageBusy.value || !triageReason.value.trim()) return
  triageBusy.value = true
  const reason = triageReason.value.trim()
  const res =
    r.kind === 'icr'
      ? await ftep.setIcrCounts(r.id, false, reason)
      : await ftep.setDorExcluded(r.id, true, reason)
  triageBusy.value = false
  if (res.ok) {
    triageOpen.value = null
    triageExcluding.value = null
    triageReason.value = ''
  }
}

/* ── Advancement Record drawer (V6 cards) ──────────────────────────── */
const advFor = ref<PipelinePerson | null>(null)

/* ── DOR reminders — the CDO never writes the DOR; the nudge goes to
   the trainee AND the FTO, and the FTO's copy carries the start link
   (push + email via sched-notify). ───────────────────────────────── */
const remindBusy = ref<string | null>(null)
const reminded = ref(new Set<string>())

async function remindDor(m: { p: PipelinePerson; phase: string; day: string }) {
  const key = `${m.p.userId}-${m.day}`
  if (remindBusy.value || reminded.value.has(key)) return
  remindBusy.value = key
  try {
    const { data, error } = await supabase.functions.invoke('sched-notify', {
      body: { kind: 'clinical_dor_reminder', traineeId: m.p.userId, date: m.day, phase: m.phase },
    })
    if (error) throw error
    if (data && data.ok === false) throw new Error(data.error ?? 'send failed')
    reminded.value = new Set([...reminded.value, key])
  } catch (e) {
    console.error('[ftep] DOR reminder failed:', e)
    alert('Could not send the reminder — check the connection and try again.')
  } finally {
    remindBusy.value = null
  }
}

/* Cleared a phase with nothing enrolled next — the promote flow parks
   people here; surface them instead of letting them vanish. */
const awaitingEnrollment = computed(() =>
  clinicalPeople.value.filter(
    (p) =>
      !p.record.pending &&
      !p.record.workingPhase &&
      !p.record.inP3Process &&
      !p.record.inAemtUpgrade &&
      /* Only rungs with a MANDATORY next phase. P2 is the destination
         credential — P3/FTO is opt-in later — so cleared P2/P3 and
         Final Release are done, not awaiting enrollment (Justin, 11/02). */
      !!p.record.clearedPhase &&
      ['NEOP', 'FTR', 'P1'].includes(p.record.clearedPhase),
  ),
)

/* ── Trainee quickview — click the card for the planning picture ──── */
const quickview = ref<PipelinePerson | null>(null)

/* Test scheduling modal (Justin, 2026-12-08). */
const scheduleFor = ref<PipelinePerson | null>(null)

/* Stale schedule-credential pins — a manual pin that disagrees with
   what the pipeline now derives (Justin, 2026-12-08). Fetched once;
   the card shows an amber chip so a promotion masked by a pin is
   visible the moment it happens. */
const schedPinWarnings = ref<Record<string, { pinned: string; derived: string }>>({})
onMounted(async () => {
  const { data } = await supabase.rpc('sched_credential_mismatches')
  const map: Record<string, { pinned: string; derived: string }> = {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of (data ?? []) as any[]) map[r.user_id] = { pinned: r.pinned, derived: r.derived }
  schedPinWarnings.value = map
})
function openQuickview(p: PipelinePerson, e: MouseEvent) {
  const t = e.target as HTMLElement
  /* Interactive regions keep their own behavior. */
  if (t.closest('button, a, select, input, textarea, .fh__menuwrap, .fh__stepper, .fh__needs')) return
  quickview.value = p
}

function startReport(p: PipelinePerson, kind: 'dor' | 'icr') {
  openMenu.value = null
  router.push(`/clinical/ftep/${kind}/${p.userId}`)
}

/** This person's active step takes recommendation letters (in-charge). */
function recLettersApply(p: PipelinePerson): boolean {
  const t = activeTransitionFor(p.record)
  return !!t && TRANSITIONS[t].gates.some((g) => g.key === 'rec_letters')
}
function startRecommendation(p: PipelinePerson) {
  openMenu.value = null
  router.push(`/clinical/ftep/recommend/${p.userId}`)
}

function initials(name: string): string {
  return name.split(' ').map((w) => w[0]).slice(0, 2).join('')
}

/** Whether the Program Guide has a phase ladder for this trainee (the
 *  stepper's own render guard, mirrored so the wrapper strip doesn't
 *  draw empty for a track without day tables). */
function hasPhaseLadder(p: PipelinePerson): boolean {
  return ftepLadderKeyFor(p.record) !== null
}

function fmt(iso: string | null): string {
  if (!iso) return '—'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** The trainee's Program Guide ladder (mirrors the stepper's guard). */
function ladderFor(p: PipelinePerson): FtepProgramPhase[] {
  const k = ftepLadderKeyFor(p.record)
  return k ? FTEP_PROGRAM_PHASES[k] : []
}

/* Scheduled shift days whose grace window has passed with no DOR on
   file (a DOR within ±1 day of the shift counts — 24-hr shifts often
   push the DOR to the next calendar day). Surfaced up top so nobody
   has to open each trainee to find the gaps. */
const missingDorRows = computed(() => {
  const out: { p: PipelinePerson; phase: string; day: string }[] = []
  for (const g of groups.value) {
    for (const p of g.people) {
      const ladder = ladderFor(p)
      if (!ladder.length) continue
      const set = buildDorDateSet(ftep.activeDors(p.userId))
      const rows = phasesFor(p.record.id)
      for (const ph of ladder) {
        const row = rows.find((r) => r.phaseKey === ph.key)
        for (const d of missingDorDays(row, set, ph.noFto)) {
          out.push({ p, phase: ph.label, day: d })
        }
      }
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.p.fullName.localeCompare(b.p.fullName))
})

/* ── Schedule-linked timelines, built once per load from one shared
   segment fetch — the V6 trainee cards, the plan-ahead panel, and the
   missing-DOR reminders all read from this map. Rebuilt (from the
   cached segs) when a card corrects a day or phase rows change. */
const timelines = ref<Record<string, FtepTimeline>>({})
/** First build done — the page paints once, complete, behind the
 *  spinner instead of flashing half-loaded cards (Justin, 2026-11-16). */
const timelinesLoaded = ref(false)
let segsCache: TimeSegment[] | null = null

async function loadTimelines(refetch = false) {
  const elig = clinicalPeople.value.filter((q) => ftepLadderKeyFor(q.record) !== null)
  if (!elig.length) {
    timelines.value = {}
    timelinesLoaded.value = true
    return
  }
  const sched = useSchedule()
  await sched.ensureLoaded()
  if (!segsCache || refetch) {
    const today = todayCentralIso()
    const addD = (n: number) => {
      const d = new Date(`${today}T12:00:00Z`)
      d.setUTCDate(d.getUTCDate() + n)
      return d.toISOString().slice(0, 10)
    }
    const res = await sched.fetchTimeSegments(addD(-240), addD(112))
    if (res.error) {
      /* Show the page rather than spin forever — cards fall back to
         their no-timeline rendering and the next rebuild retries. */
      timelinesLoaded.value = true
      return
    }
    segsCache = res.segs
  }
  const out: Record<string, FtepTimeline> = {}
  for (const q of elig) {
    try {
      const tl = await buildFtepTimeline(q, { segs: segsCache })
      if (tl) out[q.userId] = tl
    } catch {
      /* one bad record shouldn't kill the page */
    }
  }
  timelines.value = out
  timelinesLoaded.value = true
  /* Intra-transition phases advance themselves at the standard (days +
     acceptable DORs) — the write triggers loadAll/realtime, which runs
     the rebuild watcher, re-allocates days to the opened phase, and
     cascades until nothing qualifies. Editors only (RLS). */
  if (canEdit.value) void runFtepAutoAdvance(elig, out)
}

/* Plan ahead — final evaluations: the last phase must run under an
   FTO the trainee has NOT had (usually a station move), so the
   projected start date surfaces here weeks out for scheduling. */
interface PlanRow {
  p: PipelinePerson
  start: string | null
  started: boolean
  ftos: string[]
  testStd: string | null
}
const planRows = computed<PlanRow[]>(() => {
  const out: PlanRow[] = []
  for (const q of clinicalPeople.value) {
    const tl = timelines.value[q.userId]
    if (!tl) continue
    const fin = tl.phases.find((x) => x.key === tl.finalPhaseKey)
    if (!fin || fin.status === 'complete') continue
    out.push({
      p: q,
      start: fin.status === 'current' ? fin.startedAt : fin.estStdStart,
      started: fin.status === 'current',
      ftos: tl.ftosUsed,
      testStd: tl.estTestStd,
    })
  }
  return out.sort((a, b) => (a.start ?? '9999').localeCompare(b.start ?? '9999'))
})

watch(
  [ready, canViewBoard],
  ([r, ok]) => {
    if (r && ok) void loadTimelines()
  },
  { immediate: true },
)

/* Phase rows and report edits land through loadAll()/realtime — rebuild
   the derived timelines (pure compute on the cached segs) when the
   underlying state changes. */
let rebuildTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [clinicalPeople.value, ftep.reports.value] as const,
  () => {
    if (!ready.value || !canViewBoard.value) return
    if (rebuildTimer) clearTimeout(rebuildTimer)
    rebuildTimer = setTimeout(() => void loadTimelines(), 350)
  },
)

/* The page opens on an iOS-style badge strip, never a wall of words
   (Justin, 2026-10-22: "the first thing I see is a bunch of words...
   think iOS banner showing outstanding numbers"). Each squircle gets
   a count badge; its list opens one tap away, one panel at a time. */
const openPanel = ref<'' | 'queue' | 'missing' | 'plan'>('')
function togglePanel(p: 'queue' | 'missing' | 'plan') {
  openPanel.value = openPanel.value === p ? '' : p
}
function badge(n: number): string {
  return n > 99 ? '99+' : String(n)
}
const queueTrainee = ref<string | null>(null)
const queueGroups = computed(() => {
  const m = new Map<string, { traineeId: string; name: string; rows: FtepReport[] }>()
  for (const r of ftep.unreviewed.value) {
    if (!m.has(r.traineeId))
      m.set(r.traineeId, { traineeId: r.traineeId, name: nameOf(r.traineeId), rows: [] })
    m.get(r.traineeId)!.rows.push(r)
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
})
const queueStats = computed(() => {
  const rows = ftep.unreviewed.value
  const dors = rows.filter((r) => r.kind === 'dor').length
  const oldest = rows.reduce<string | null>(
    (acc, r) => (!acc || r.evalDate < acc ? r.evalDate : acc),
    null,
  )
  return { total: rows.length, dors, icrs: rows.length - dors, oldest }
})

function statsFor(p: PipelinePerson) {
  const track = ftepTrackFor(p)
  const dors = ftep.activeDors(p.userId).length
  const cells: { v: string; l: string }[] = []
  if (track?.key === 'rideup') {
    /* Credit rideouts typed into the P2→P3 gate (pre-portal) alongside
       submitted rideout DORs. */
    const manual = manualRideouts(p)
    cells.push({ v: `${Math.max(dors, manual)}/${track.rideoutTarget}`, l: manual > dors ? 'rideouts (manual)' : 'rideouts' })
    cells.push({ v: dors === 0 && manual > 0 ? 'pre-portal' : fmt(ftep.lastDorDate(p.userId)), l: 'last rideout' })
  } else if (track?.key === 'legacy') {
    const evals = ftep.submittedFor(p.userId, 'icr').sort((a, b) => b.evalDate.localeCompare(a.evalDate))
    cells.push({ v: `${ftep.icrCount(p.userId, track.legacyPhase)}/${track.icrTarget}`, l: `evals → ${track.legacyPhase}` })
    cells.push({ v: fmt(evals[0]?.evalDate ?? null), l: 'last call eval' })
  } else {
    cells.push({ v: String(dors), l: 'DORs' })
    const avg = ftep.dorRollingAverage(p.userId, track?.dorWindow ?? 4)
    cells.push({ v: avg !== null ? avg.toFixed(2) : '—', l: `avg (last ${track?.dorWindow ?? 4})` })
    if (track?.icrTarget)
      cells.push({ v: `${ftep.icrCount(p.userId)}/${track.icrTarget}`, l: track.icrLabel })
    cells.push({ v: fmt(ftep.lastDorDate(p.userId)), l: 'last DOR' })
  }
  return {
    cells,
    dorDraft: ftep.myDraft(p.userId, 'dor'),
    icrDraft: ftep.myDraft(p.userId, 'icr'),
    track,
  }
}

/* "What's still needed" — the open credentialing gates for a trainee,
   read-only, so evaluators can see the remaining requirements without
   opening the full file (which is clinical-only). */
const needsOpen = ref<string | null>(null)
function toggleNeeds(id: string) {
  needsOpen.value = needsOpen.value === id ? null : id
}
/* Per-trainee message thread (Clinical · FTO · trainee · supervisors —
   new posts notify by push + email). */
const msgsOpen = ref<string | null>(null)
function toggleMsgs(id: string) {
  msgsOpen.value = msgsOpen.value === id ? null : id
}
function needsFor(p: PipelinePerson) {
  const rows = gatesFor(p.record.id)
  const items = gateItemsFor(p.record, rows, gateStatsFor(p)).filter((i) => i.status !== 'complete' && i.status !== 'na')
  const pets = petitionItemsFor(p.record, rows).filter((i) => i.status !== 'complete')
  return { items, pets, count: items.length + pets.length }
}

/* Legacy manual call-eval recording (until the Jotform webhook). */
const legacyDialog = ref<PipelinePerson | null>(null)
const legacyDate = ref(new Date().toISOString().slice(0, 10))
const legacyNote = ref('')
const legacyPhase = ref<'P1' | 'P2'>('P2')
const legacyBusy = ref(false)
const legacyError = ref<string | null>(null)

function openLegacyDialog(p: PipelinePerson) {
  openMenu.value = null
  legacyDialog.value = p
  legacyDate.value = new Date().toISOString().slice(0, 10)
  legacyNote.value = ''
  legacyPhase.value = ftepTrackFor(p)?.legacyPhase ?? 'P2'
  legacyError.value = null
}

async function saveLegacyEval() {
  if (!legacyDialog.value || legacyBusy.value) return
  legacyBusy.value = true
  legacyError.value = null
  const res = await ftep.recordLegacyCallEval({
    traineeId: legacyDialog.value.userId,
    evalDate: legacyDate.value,
    note: legacyNote.value,
    legacyPhase: legacyPhase.value,
  })
  legacyBusy.value = false
  if (!res.ok) { legacyError.value = res.error; return }
  legacyDialog.value = null
}

function nameOf(userId: string): string {
  return personById(userId)?.fullName ?? 'Staff'
}

/** Track-aware ICR requirement — ECs file 5, medics 10 (Guide v1.2). */
function icrTargetOf(userId: string): number {
  return icrTargetFor(personById(userId)?.record)
}

const pdfBusy = ref<string | null>(null)
async function makePdf(r: FtepReport) {
  return generateFtepReportPdf({
    // list rows carry no signatures (outage 11/09) — hydrate for the PDF
    report: (await ftep.fetchReportFull(r.id)) ?? r,
    traineeName: nameOf(r.traineeId),
    evaluatorName: nameOf(r.evaluatorId),
    icrRequirement: icrRequirementPhrase(personById(r.traineeId)?.record),
  })
}
async function downloadPdf(r: FtepReport) {
  if (pdfBusy.value) return
  pdfBusy.value = r.id
  try {
    const doc = await makePdf(r)
    const safe = nameOf(r.traineeId).replace(/\s+/g, '_').replace(/[^\w-]/g, '')
    doc.save(`WCEMS_${r.kind.toUpperCase()}_${safe}_${r.evalDate}.pdf`)
  } finally {
    pdfBusy.value = null
  }
}
async function viewPdf(r: FtepReport) {
  if (pdfBusy.value) return
  pdfBusy.value = r.id
  try {
    const doc = await makePdf(r)
    window.open(doc.output('bloburl'), '_blank', 'noopener')
  } finally {
    pdfBusy.value = null
  }
}

const clindocs = useClinicalDocs()

async function review(r: FtepReport) {
  await ftep.markReviewed(r.id)
  /* Auto-file the letterhead PDF into the trainee's Documents
     (generated folder) so the employee file carries the complete
     record without an extra step. Same-name re-reviews replace the
     old copy (e.g. after a deferred trainee signature lands). */
  if (r.payload.legacyManual) return
  try {
    const doc = await makePdf(r)
    const safe = nameOf(r.traineeId).replace(/\s+/g, '_').replace(/[^\w-]/g, '')
    const name = `WCEMS_${r.kind.toUpperCase()}_${safe}_${r.evalDate}.pdf`
    const existing = clindocs
      .docsFor(r.traineeId)
      .find((d) => d.folder === 'generated' && d.name === name)
    if (existing) await clindocs.remove(existing)
    const blob = doc.output('blob') as Blob
    await clindocs.upload({
      userId: r.traineeId,
      folder: 'generated',
      file: new File([blob], name, { type: 'application/pdf' }),
      employeeVisible: true,
    })
  } catch (e) {
    console.error('[ftep] auto-filing the reviewed PDF failed:', e)
  }
}
</script>

<template>
  <div class="fh">
    <ClinicalNav :crumbs="['FTEP']" />
    <FtepSectionTabs />

    <header class="fh__head">
      <div>
        <h1 class="display fh__title">Field Training &amp; Evaluation</h1>
        <div class="fh__sub">DORs and ICRs file straight into the trainee's record — drafts save to the server, resume from any device</div>
      </div>
      <button
        v-if="auth.isSupervisor || auth.isAdmin"
        type="button"
        class="fh__convbtn"
        @click="router.push('/clinical/conversation/new')"
      >
        Log a clinical conversation
      </button>
    </header>

    <!-- One complete paint: wait out the pipeline, the reports, AND the
         schedule-linked timelines (board viewers) — no half-loaded cards. -->
    <ScheduleSpinner
      v-if="!ready || !ftep.ready.value || (canViewBoard && !timelinesLoaded)"
      label="Loading trainees & schedule…"
    />

    <template v-else>
      <!-- Status strip — iOS-badge glance; the lists live one tap away -->
      <div class="fh__strip">
        <button
          v-if="canEdit"
          type="button"
          class="fh__app"
          :class="{ 'fh__app--on': openPanel === 'queue' }"
          @click="togglePanel('queue')"
        >
          <span class="fh__appshape">
            <Inbox :size="23" :stroke-width="1.9" />
            <span v-if="queueStats.total" class="fh__appbadge">{{ badge(queueStats.total) }}</span>
          </span>
          <span class="fh__applabel">Review queue</span>
        </button>
        <button
          type="button"
          class="fh__app"
          :class="{ 'fh__app--on': openPanel === 'missing' }"
          @click="togglePanel('missing')"
        >
          <span class="fh__appshape">
            <FileWarning :size="23" :stroke-width="1.9" />
            <span v-if="missingDorRows.length" class="fh__appbadge">{{ badge(missingDorRows.length) }}</span>
          </span>
          <span class="fh__applabel">Missing DORs</span>
        </button>
        <button
          v-if="canEdit"
          type="button"
          class="fh__app"
          :class="{ 'fh__app--on': openPanel === 'plan' }"
          @click="togglePanel('plan')"
        >
          <span class="fh__appshape">
            <CalendarClock :size="23" :stroke-width="1.9" />
            <span v-if="planRows.length" class="fh__appbadge fh__appbadge--gold">{{ badge(planRows.length) }}</span>
          </span>
          <span class="fh__applabel">Final evals</span>
        </button>
      </div>

      <!-- Review queue -->
      <section v-if="openPanel === 'queue' && canEdit" class="fh__panel fh__panel--navy">
        <div class="fh__panel-hd">
          <Inbox :size="15" :stroke-width="2" />
          Awaiting review
          <span class="fh__panel-sub">
            {{ queueStats.dors }} DOR{{ queueStats.dors === 1 ? '' : 's' }} ·
            {{ queueStats.icrs }} ICR{{ queueStats.icrs === 1 ? '' : 's' }}<template v-if="queueStats.oldest"> · oldest {{ fmt(queueStats.oldest) }}</template>
          </span>
        </div>
        <div v-if="!ftep.unreviewed.value.length" class="fh__panel-empty">
          <Check :size="14" :stroke-width="2.5" /> Nothing waiting — the queue is clear.
        </div>
        <div v-for="g in queueGroups" :key="g.traineeId" class="fh__qgroup">
        <button type="button" class="fh__qgroup-hd" @click="queueTrainee = queueTrainee === g.traineeId ? null : g.traineeId">
          <span class="fh__qgroup-name">{{ g.name }}</span>
          <span class="fh__qgroup-n">{{ g.rows.length }}</span>
          <ChevronDown class="fh__queue-chev" :class="{ 'fh__queue-chev--open': queueTrainee === g.traineeId }" :size="13" :stroke-width="2" />
        </button>
        <template v-if="queueTrainee === g.traineeId">
        <div v-for="r in g.rows" :key="r.id" class="fh__queue-row">
          <span class="fh__kind" :class="`fh__kind--${r.kind}`">{{ r.kind.toUpperCase() }}</span>
          <span class="fh__queue-who">{{ nameOf(r.traineeId) }}</span>
          <span class="fh__queue-meta">
            by {{ nameOf(r.evaluatorId) }} · {{ fmt(r.evalDate) }}
            <template v-if="r.payload.average !== undefined"> · avg {{ r.payload.average?.toFixed(2) }}</template>
            <b v-if="r.payload.nrtFlagged" class="fh__nrt-flag"> · NRT FLAGGED</b>
          </span>
          <span class="fh__queue-actions">
            <span class="fh__triagewrap">
              <button
                type="button"
                class="fh__mini"
                :class="{ 'fh__mini--excl': triageState(r) === 'excluded' }"
                @click.stop="toggleTriage(r)"
              >
                {{ triageState(r) === 'excluded' ? 'Excluded' : (r.kind === 'icr' ? 'Counts' : 'Included') }}
                <ChevronDown :size="11" :stroke-width="2" />
              </button>
              <div v-if="triageOpen === r.id" class="fh__triage">
                <button type="button" :disabled="triageBusy" @click="triageInclude(r)">
                  <Check :size="12" :stroke-width="2.5" />
                  {{ r.kind === 'icr' ? `Counts toward the ${icrTargetOf(r.traineeId)}` : 'Include in the record' }}
                </button>
                <button type="button" :disabled="triageBusy" @click="startExclude(r)">
                  {{ r.kind === 'icr' ? `Exclude from the ${icrTargetOf(r.traineeId)}…` : 'Exclude from the record…' }}
                </button>
                <div v-if="triageExcluding === r.id" class="fh__triage-form" @click.stop>
                  <input
                    v-model="triageReason"
                    type="text"
                    maxlength="200"
                    placeholder="Reason (required — kept with the report)"
                    @keydown.enter.prevent="confirmExclude(r)"
                  />
                  <button
                    type="button"
                    class="fh__mini fh__mini--excl"
                    :disabled="triageBusy || !triageReason.trim()"
                    @click="confirmExclude(r)"
                  >Exclude</button>
                </div>
              </div>
            </span>
            <button type="button" class="fh__mini" :disabled="pdfBusy === r.id" @click="viewPdf(r)">
              <FileText :size="12" :stroke-width="2" /> View
            </button>
            <button type="button" class="fh__mini" :disabled="pdfBusy === r.id" @click="downloadPdf(r)">
              <Download :size="12" :stroke-width="2" /> PDF
            </button>
            <button type="button" class="fh__mini fh__mini--ok" @click="review(r)">
              <Check :size="12" :stroke-width="2.5" /> Reviewed
            </button>
          </span>
        </div>
        </template>
        </div>
      </section>

      <!-- Missing DORs — scheduled shift days past their grace window
           with no DOR on file (±1 day counts: 24-hr shifts). -->
      <section v-else-if="openPanel === 'missing'" class="fh__panel fh__panel--red">
        <div class="fh__panel-hd">
          <FileWarning :size="15" :stroke-width="2" />
          Training days missing a DOR
          <span class="fh__panel-sub">a DOR dated within a day of the shift counts</span>
        </div>
        <div v-if="!missingDorRows.length" class="fh__panel-empty">
          <Check :size="14" :stroke-width="2.5" /> Every training day has its DOR.
        </div>
        <div v-for="m in missingDorRows" :key="`${m.p.userId}-${m.day}`" class="fh__missing-row">
          <span class="fh__missing-who">{{ m.p.fullName }}</span>
          <span class="fh__missing-meta">{{ m.phase }} · shift {{ fmt(m.day) }}</span>
          <span class="fh__missing-actions">
            <button
              v-if="canEdit"
              type="button"
              class="fh__mini"
              :disabled="remindBusy === `${m.p.userId}-${m.day}` || reminded.has(`${m.p.userId}-${m.day}`)"
              title="Push + email to both — the FTO's message carries the start link"
              @click="remindDor(m)"
            >
              <template v-if="reminded.has(`${m.p.userId}-${m.day}`)"><Check :size="12" :stroke-width="2.5" /> Reminded</template>
              <template v-else>{{ remindBusy === `${m.p.userId}-${m.day}` ? 'Sending…' : 'Remind FTO + trainee' }}</template>
            </button>
            <button type="button" class="fh__mini" @click="startReport(m.p, 'dor')">
              <FileText :size="12" :stroke-width="2" /> New DOR
            </button>
          </span>
        </div>
      </section>

      <!-- Final evaluations to plan — the primary FTO scores, not teaches -->
      <section v-else-if="openPanel === 'plan' && canEdit" class="fh__panel fh__panel--gold">
        <div class="fh__panel-hd">
          <CalendarClock :size="15" :stroke-width="2" />
          Plan ahead — final evaluations
          <span class="fh__panel-sub">run by the trainee's PRIMARY FTO, who steps back to score (Guide v1.2) — line the tour up with scheduling early</span>
        </div>
        <div v-if="!planRows.length" class="fh__panel-empty">
          <Check :size="14" :stroke-width="2.5" /> No final evaluations on the horizon.
        </div>
        <div v-for="r in planRows" :key="r.p.userId" class="fh__missing-row">
          <span class="fh__missing-who">{{ r.p.fullName }}</span>
          <span class="fh__missing-meta">
            {{ r.started ? 'final eval STARTED' : 'final eval ≈' }} {{ fmt(r.start) }}
            · ready to test ≈ {{ fmt(r.testStd) }}
            · FTOs so far: {{ r.ftos.length ? r.ftos.join(', ') : 'none yet' }}
          </span>
        </div>
      </section>

      <!-- Cleared a phase, next one not enrolled yet — promote parks
           people here deliberately, but they must stay VISIBLE
           (Ibarra "disappeared" after clearing NEOP, 2026-11-02). -->
      <section v-if="awaitingEnrollment.length" class="fh__panel fh__panel--gold">
        <div class="fh__panel-hd">
          <Inbox :size="15" :stroke-width="2" />
          Cleared — awaiting next-phase enrollment
          <span class="fh__panel-sub">promotion cleared their phase; enroll the next one from their file (Edit record → Enroll)</span>
        </div>
        <div v-for="p in awaitingEnrollment" :key="p.userId" class="fh__missing-row">
          <span class="fh__missing-who">{{ p.fullName }}</span>
          <span class="fh__missing-meta">cleared {{ phaseLabel(p.record.clearedPhase) }}</span>
          <span class="fh__missing-actions">
            <button type="button" class="fh__mini" @click="router.push(`/clinical/people/${p.userId}`)">
              Open file
            </button>
          </span>
        </div>
      </section>

      <!-- Trainees, grouped by track -->
      <template v-for="g in groups" :key="g.key">
        <div class="fh__sectitle">
          <span class="fh__track" :class="`fh__track--${g.key}`">{{ g.label }}</span>
          <span class="fh__track-hint">{{ g.hint }}</span>
        </div>
        <template v-for="p in g.people" :key="p.userId">
        <FtepTraineeCard
          v-if="(g.key === 'new' || g.key === 'ec') && hasPhaseLadder(p)"
          :person="p"
          :timeline="timelines[p.userId] ?? null"
          :can-edit="canEdit"
          @advance="advFor = p"
          @quickview="quickview = p"
          @refresh="loadTimelines()"
          @report="(k) => startReport(p, k)"
          @recommend="startRecommendation(p)"
          @credential="router.push(`/clinical/people/${p.userId}`)"
          @schedule="scheduleFor = p"
          :sched-pin-warning="schedPinWarnings[p.userId] ?? null"
        />
        <div
          v-else
          class="fh__trainee fh__trainee--clickable"
          :class="`fh__trainee--${g.key}`"
          title="Click for quick view"
          @click="openQuickview(p, $event)"
        >
          <span class="fh__avatar">{{ initials(p.fullName) }}</span>
          <div class="fh__tc">
            <button
              v-if="canEdit"
              type="button"
              class="fh__tc-name fh__tc-name--link"
              title="Open clinical file"
              @click="router.push(`/clinical/people/${p.userId}`)"
            >{{ p.fullName }}</button>
            <div v-else class="fh__tc-name">{{ p.fullName }}</div>
            <div class="fh__tc-sub">
              {{ p.record.certLevel }}
              <template v-if="p.record.workingPhase"> · working {{ p.record.workingPhase }}</template>
              <template v-if="p.record.ftoName"> · FTO: {{ p.record.ftoName }}</template>
            </div>
            <div v-if="statsFor(p).dorDraft || statsFor(p).icrDraft" class="fh__draftnote">
              <FileText :size="12" :stroke-width="2" />
              <template v-if="statsFor(p).dorDraft">DOR draft in progress — resume from Actions.</template>
              <template v-else>ICR draft in progress — resume from Actions.</template>
            </div>
          </div>
          <div class="fh__stats">
            <span v-for="c in statsFor(p).cells" :key="c.l"><b>{{ c.v }}</b>{{ c.l }}</span>
          </div>
          <div class="fh__menuwrap">
            <button type="button" class="fh__actions" @click.stop="toggleMenu(p.userId)">
              Actions <ChevronDown :size="13" :stroke-width="2" />
            </button>
            <div v-if="openMenu === p.userId" class="fh__menu" @click="openMenu = null">
              <template v-if="g.key === 'legacy'">
                <button type="button" @click="startReport(p, 'icr')">
                  <FileText :size="13" :stroke-width="2" />
                  {{ statsFor(p).icrDraft ? 'Resume ICR draft' : 'New Individual Call Report' }}
                </button>
                <button type="button" @click="openLegacyDialog(p)">
                  Record historical call eval (pre-portal)
                </button>
              </template>
              <template v-else>
                <button type="button" @click="startReport(p, 'dor')">
                  <FileText :size="13" :stroke-width="2" />
                  {{ statsFor(p).dorDraft
                    ? (g.key === 'rideup' ? 'Resume rideout DOR draft' : 'Resume DOR draft')
                    : (g.key === 'rideup' ? 'New rideout DOR (12-hr supervisor)' : 'New Daily Observation Report') }}
                </button>
                <button v-if="statsFor(p).track?.icrTarget" type="button" @click="startReport(p, 'icr')">
                  <FileText :size="13" :stroke-width="2" />
                  {{ statsFor(p).icrDraft ? 'Resume ICR draft' : 'New Individual Call Report' }}
                </button>
              </template>
              <button v-if="recLettersApply(p)" type="button" @click="startRecommendation(p)">
                <FileText :size="13" :stroke-width="2" />
                Advancement recommendation (2 needed)
              </button>
              <button type="button" @click="quickview = p">
                Quick view — schedule &amp; progress
              </button>
              <button type="button" @click="toggleNeeds(p.userId)">
                What's still needed
              </button>
              <button type="button" @click="toggleMsgs(p.userId)">
                Messages &amp; questions
              </button>
              <button v-if="canEdit" type="button" @click="router.push(`/clinical/people/${p.userId}`)">
                Open credentialing file
              </button>
            </div>
          </div>
          <div v-if="g.key === 'new' && hasPhaseLadder(p)" class="fh__stepper">
            <FtepPhaseStepper :person="p" :editable="canEdit" />
          </div>
          <div v-if="needsOpen === p.userId" class="fh__needs">
            <div class="fh__needs-hd">Still needed to advance</div>
            <template v-if="needsFor(p).count">
              <div v-for="i in needsFor(p).items" :key="i.key" class="fh__needs-row">
                <span class="fh__needs-dot"></span>
                <span>{{ i.label }}</span>
                <span v-if="i.hint || i.value" class="fh__needs-hint">{{ i.value ?? i.hint }}</span>
              </div>
              <div v-for="i in needsFor(p).pets" :key="i.key" class="fh__needs-row">
                <span class="fh__needs-dot"></span>
                <span>Petition signature — {{ i.label }}</span>
              </div>
            </template>
            <div v-else class="fh__needs-row fh__needs-row--done">
              <Check :size="13" :stroke-width="2.5" /> All tracked requirements complete.
            </div>
          </div>
          <div v-if="msgsOpen === p.userId" class="fh__needs" @click.stop>
            <div class="fh__needs-hd">Messages — Clinical · FTO · trainee</div>
            <ClinicalMessageThread :record-id="p.record.id" :trainee-user-id="p.userId" />
          </div>
        </div>
        </template>
      </template>
      <div v-if="groups.length === 0" class="fh__empty">No trainees actively progressing.</div>

      <!-- Trainee quickview -->
      <FtepTraineeQuickview :person="quickview" @close="quickview = null" />

      <!-- Test scheduling -->
      <TestScheduleModal
        v-if="scheduleFor"
        :person="scheduleFor"
        :timeline="timelines[scheduleFor.userId] ?? null"
        @close="scheduleFor = null"
      />

      <!-- Phase Advancement Record -->
      <AdvancementRecordDrawer
        v-if="advFor"
        :person="advFor"
        :timeline="timelines[advFor.userId] ?? null"
        @close="advFor = null"
        @saved="advFor = null; void loadTimelines()"
      />

      <!-- Legacy call-eval dialog -->
      <div v-if="legacyDialog" class="fh__overlay" @click.self="legacyDialog = null">
        <div class="fh__dialog">
          <h2 class="display fh__dialog-title">Record call evaluation — {{ legacyDialog.fullName }}</h2>
          <p class="fh__dialog-sub">
            Legacy track: the call evaluation itself lives in Jotform. This records it toward the
            required 10; upload the Jotform PDF to the employee's Documents tab for the file.
          </p>
          <label class="fh__dialog-field">Date of call <input v-model="legacyDate" type="date" /></label>
          <label class="fh__dialog-field">Counts toward
            <select v-model="legacyPhase">
              <option value="P1">Credentialing as P1 (10 required)</option>
              <option value="P2">P1 → P2 in-charge (10 required)</option>
            </select>
          </label>
          <label class="fh__dialog-field">Note (optional)
            <input v-model="legacyNote" type="text" placeholder="e.g. incident #, chief complaint" />
          </label>
          <div v-if="legacyError" class="fh__dialog-err">{{ legacyError }}</div>
          <div class="fh__dialog-actions">
            <button type="button" class="fh__mini" @click="legacyDialog = null">Cancel</button>
            <button type="button" class="fh__actions" :disabled="legacyBusy" @click="saveLegacyEval">
              {{ legacyBusy ? 'Saving…' : 'Record call eval' }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.fh { max-width: 980px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .fh { padding: 24px 32px 80px; } }
.fh__head { margin-bottom: 18px; display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.fh__convbtn {
  flex-shrink: 0;
  border: 1px solid var(--color-line);
  border-radius: 10px;
  background: var(--color-surface);
  padding: 8px 14px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink);
  cursor: pointer;
}
.fh__convbtn:hover { border-color: var(--color-accent-500); }
.fh__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.fh__sub { margin-top: 4px; font-size: 12.5px; color: var(--color-muted); }
.fh__empty { padding: 28px 0; text-align: center; color: var(--color-muted); font-size: 13px; }
.fh__sectitle {
  display: flex; align-items: center; gap: 10px;
  font-size: 10.5px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--color-muted); margin: 22px 0 12px;
}
.fh__sectitle::after { content: ''; flex: 1; height: 1px; background: var(--color-line); }
.fh__track {
  display: inline-flex; align-items: center;
  border-radius: 999px; padding: 4px 12px;
  font-size: 10.5px; font-weight: 800; letter-spacing: 0.07em;
  box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.12), 0 1px 2px oklch(0.2 0.03 260 / 0.2);
}
.fh__track--new { background: linear-gradient(180deg, var(--color-brand-700), var(--color-brand-800)); color: #fff; }
.fh__track--legacy { background: linear-gradient(180deg, oklch(0.52 0.1 70), oklch(0.44 0.09 70)); color: #fff; }
.fh__track--rideup { background: linear-gradient(180deg, oklch(0.78 0.11 86.8), oklch(0.664 0.119 86.8)); color: var(--color-brand-950, oklch(0.16 0.07 250)); }
.fh__track--aemt { background: linear-gradient(180deg, oklch(0.48 0.02 260), oklch(0.4 0.02 260)); color: #fff; }
.fh__track-hint { font-weight: 500; letter-spacing: 0.01em; text-transform: none; font-size: 11px; color: var(--color-muted); }
.fh__trainee--legacy { border-left: 3px solid oklch(0.48 0.09 70); }
.fh__trainee--rideup { border-left: 3px solid var(--color-accent-600, oklch(0.664 0.119 86.8)); }
.fh__trainee--new { border-left: 3px solid var(--color-brand-800); }
.fh__trainee--aemt { border-left: 3px solid oklch(0.44 0.02 260); }

/* ── Status strip — iOS app-badge register (squircle recipe lifted
   from the dashboard's FeaturedQuickLinks, the treatment Justin
   actually likes: layered navy gradient, specular top edge, gold
   hover glow, saturated count badges — never pastel tint cards). ── */
.fh__strip { display: flex; gap: 22px; margin: 2px 0 18px; }
.fh__app {
  display: flex; flex-direction: column; align-items: center; gap: 7px;
  background: none; border: 0; padding: 0; cursor: pointer;
  font-family: var(--font-sans);
}
.fh__appshape {
  position: relative;
  display: inline-flex; align-items: center; justify-content: center;
  width: 56px; height: 56px;
  background: linear-gradient(145deg, oklch(0.22 0.1 250) 0%, oklch(0.14 0.06 250) 100%);
  border: 1px solid oklch(0.45 0.1 250 / 0.32);
  border-radius: 16px;
  color: oklch(0.96 0.005 250);
  box-shadow:
    inset 0 1px 0 oklch(1 0 0 / 0.06),
    0 1px 1px oklch(0 0 0 / 0.35),
    0 6px 14px oklch(0 0 0 / 0.22),
    0 0 22px oklch(0.35 0.14 250 / 0.18);
  transition:
    transform 220ms cubic-bezier(0.16, 1, 0.3, 1),
    box-shadow 220ms cubic-bezier(0.16, 1, 0.3, 1),
    border-color 220ms cubic-bezier(0.16, 1, 0.3, 1),
    color 220ms ease;
}
.fh__appshape::before {
  content: '';
  position: absolute; top: 0; left: 14%; right: 14%; height: 1px;
  background: linear-gradient(90deg, transparent 0%, oklch(1 0 0 / 0.18) 50%, transparent 100%);
  pointer-events: none; border-radius: 1px;
}
.fh__appshape svg { filter: drop-shadow(0 1px 1px oklch(0 0 0 / 0.5)); }
.fh__app:hover .fh__appshape {
  border-color: oklch(0.734 0.114 86.8 / 0.45);
  transform: translateY(-2px) scale(1.04);
  color: var(--color-accent-500, oklch(0.734 0.114 86.8));
  box-shadow:
    inset 0 1px 0 oklch(1 0 0 / 0.1),
    0 2px 2px oklch(0 0 0 / 0.4),
    0 14px 28px oklch(0 0 0 / 0.32),
    0 0 30px oklch(0.734 0.114 86.8 / 0.22);
}
.fh__app:active .fh__appshape {
  transform: translateY(-1px) scale(1);
  transition-duration: 80ms;
}
.fh__app--on .fh__appshape {
  border-color: oklch(0.734 0.114 86.8 / 0.55);
  color: var(--color-accent-500, oklch(0.734 0.114 86.8));
  box-shadow:
    inset 0 1px 0 oklch(1 0 0 / 0.1),
    0 0 0 2px oklch(0.734 0.114 86.8 / 0.4),
    0 6px 14px oklch(0 0 0 / 0.22),
    0 0 26px oklch(0.734 0.114 86.8 / 0.25);
}
.fh__appbadge {
  position: absolute; top: -7px; right: -9px;
  min-width: 21px; height: 21px; padding: 0 6px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 999px;
  background: linear-gradient(180deg, oklch(0.62 0.22 27), oklch(0.53 0.21 27));
  color: #fff; font-size: 11.5px; font-weight: 800; letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums; line-height: 1;
  box-shadow: 0 2px 6px oklch(0.4 0.18 27 / 0.45), inset 0 1px 0 oklch(1 0 0 / 0.22);
}
.fh__appbadge--gold {
  background: linear-gradient(180deg, oklch(0.78 0.11 86.8), oklch(0.664 0.119 86.8));
  color: var(--color-brand-950, oklch(0.16 0.07 250));
  box-shadow: 0 2px 6px oklch(0.55 0.1 86.8 / 0.45), inset 0 1px 0 oklch(1 0 0 / 0.35);
}
.fh__applabel {
  font-size: 11px; font-weight: 700; letter-spacing: 0.03em;
  color: var(--color-ink-soft);
}
.fh__app--on .fh__applabel { color: var(--color-ink); }

/* ── Tap-open panels — white surface, deep seams, never pastel ───── */
.fh__panel {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 14px;
  padding: 4px 0 6px;
  margin-bottom: 14px;
  box-shadow: 0 1px 2px oklch(0.2 0.03 260 / 0.05), 0 6px 18px oklch(0.2 0.03 260 / 0.06);
}
.fh__panel--navy { border-left: 3px solid var(--color-brand-800); }
.fh__panel--red { border-left: 3px solid oklch(0.5 0.19 27); }
.fh__panel--gold { border-left: 3px solid var(--color-accent-600, oklch(0.664 0.119 86.8)); }
.fh__panel-hd {
  display: flex; align-items: center; gap: 9px; flex-wrap: wrap;
  padding: 12px 16px 9px; font-size: 13.5px; font-weight: 700; color: var(--color-ink);
}
.fh__panel--navy .fh__panel-hd svg { color: var(--color-brand-700); }
.fh__panel--red .fh__panel-hd svg { color: oklch(0.5 0.19 27); }
.fh__panel--gold .fh__panel-hd svg { color: var(--color-accent-strong, #a8842c); }
.fh__panel-sub { font-weight: 500; font-size: 11.5px; color: var(--color-muted); }
.fh__panel-empty {
  display: flex; align-items: center; gap: 7px;
  padding: 4px 16px 10px; font-size: 12.5px; font-weight: 600;
  color: var(--color-success-500);
}
.fh__queue-row {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 8px 16px; border-top: 1px solid var(--color-line-soft); font-size: 13px;
}
.fh__queue-who { font-weight: 700; color: var(--color-ink); }
.fh__queue-meta { color: var(--color-ink-soft); font-size: 12px; }
.fh__nrt-flag { color: oklch(0.45 0.15 30); }

.fh__queue-chev {
  margin-left: auto;
  color: var(--color-muted);
  transition: transform 0.15s ease;
  flex-shrink: 0;
}

.fh__queue-chev--open {
  transform: rotate(180deg);
}

.fh__qgroup {
  border-top: 1px solid var(--color-line-soft);
}

.fh__qgroup-hd {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  border: 0;
  background: transparent;
  font: inherit;
  font-weight: 700;
  font-size: 13px;
  color: var(--color-ink);
  cursor: pointer;
  padding: 8px 16px;
  text-align: left;
}
.fh__qgroup-hd:hover { background: var(--color-surface-soft); }

.fh__qgroup-n {
  font-size: 11px;
  font-weight: 700;
  color: var(--color-danger-500);
  background: oklch(0.95 0.03 27);
  border-radius: 999px;
  padding: 1px 8px;
}

.fh__missing-row {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 8px 16px; border-top: 1px solid var(--color-line-soft); font-size: 13px;
}
.fh__missing-who { font-weight: 700; color: var(--color-ink); }
.fh__missing-meta { color: var(--color-ink-soft); font-size: 12px; }
.fh__missing-actions { margin-left: auto; display: flex; gap: 8px; flex-wrap: wrap; }
.fh__queue-actions { margin-left: auto; display: flex; gap: 8px; }
.fh__triagewrap { position: relative; }
.fh__triage {
  position: absolute; right: 0; top: calc(100% + 5px); z-index: 45;
  background: var(--color-surface); border: 1px solid var(--color-line);
  border-radius: 10px; box-shadow: 0 8px 24px oklch(0.2 0.03 260 / 0.16);
  min-width: 235px; padding: 5px;
}
.fh__triage > button {
  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  background: none; border: none; border-radius: 7px; padding: 8px 10px;
  font-family: var(--font-sans); font-size: 12.5px; font-weight: 500; color: var(--color-ink);
  cursor: pointer;
}
.fh__triage > button:hover { background: var(--color-surface-soft); }
.fh__triage > button svg { color: var(--color-success-500); }
.fh__triage-form {
  display: flex; gap: 6px; padding: 6px 8px 5px;
  border-top: 1px solid var(--color-line-soft); margin-top: 3px;
}
.fh__triage-form input {
  flex: 1; min-width: 0;
  font-family: var(--font-sans); font-size: 12px; color: var(--color-ink);
  border: 1px solid var(--color-line); border-radius: 7px; padding: 6px 8px;
  background: var(--color-surface);
}
.fh__triage-form input:focus { outline: none; border-color: var(--color-brand-600); }
.fh__mini--excl { color: oklch(0.48 0.13 45); border-color: oklch(0.85 0.08 60); background: oklch(0.97 0.04 75); }
.fh__trainee--clickable { cursor: pointer; }
.fh__trainee--clickable:hover { border-color: var(--color-muted-soft); box-shadow: 0 2px 10px oklch(0.2 0.03 260 / 0.06); }

.fh__trainee {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
  background: var(--color-surface); border: 1px solid var(--color-line);
  border-radius: 14px; padding: 14px 18px; margin-bottom: 10px;
}
.fh__avatar {
  width: 40px; height: 40px; border-radius: 50%;
  background: var(--color-brand-950); color: var(--color-accent-on-dark, #e8cb72);
  font-size: 12px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.fh__tc { min-width: 180px; }
.fh__tc-name { font-size: 14.5px; font-weight: 700; color: var(--color-ink); }
.fh__tc-name--link {
  background: none; border: none; padding: 0; cursor: pointer;
  font-family: var(--font-sans); text-align: left;
}
.fh__tc-name--link:hover { color: var(--color-brand-600); text-decoration: underline; text-underline-offset: 3px; }
.fh__stepper {
  flex-basis: 100%;
  border-top: 1px solid var(--color-line-soft);
  padding-top: 6px;
}
.fh__needs {
  flex-basis: 100%;
  border-top: 1px solid var(--color-line-soft);
  padding-top: 8px;
}
.fh__needs-hd {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-bottom: 4px;
}
.fh__needs-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  font-size: 12.5px;
  color: var(--color-ink-soft);
}
.fh__needs-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--color-warning-500, oklch(0.68 0.14 75));
}
.fh__needs-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-muted-soft);
  font-variant-numeric: tabular-nums;
}
.fh__needs-row--done {
  color: var(--color-success-500);
  font-weight: 600;
}
.fh__roster-search {
  width: 100%;
  max-width: 320px;
  margin-bottom: 8px;
  padding: 7px 11px;
  border: 1px solid var(--color-line);
  border-radius: 9px;
  font-size: 13px;
  background: var(--color-surface);
  color: var(--color-ink);
}
.fh__roster-search:focus {
  outline: none;
  border-color: var(--color-accent-600);
}
.fh__roster-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 4px;
  border-bottom: 1px solid var(--color-line-soft);
  font-size: 12.5px;
}
.fh__roster-row:last-of-type {
  border-bottom: none;
}
.fh__roster-name {
  flex: 0 0 190px;
  font-weight: 600;
  color: var(--color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fh__roster-cert {
  flex: 0 0 76px;
  color: var(--color-muted);
}
.fh__roster-level {
  flex: 0 0 60px;
  font-weight: 600;
  color: var(--color-ink-soft);
}
.fh__roster-chip {
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
  white-space: nowrap;
}
.fh__roster-chip--ok { background: var(--color-success-50); color: var(--color-success-500); }
.fh__roster-chip--navy { background: oklch(0.93 0.02 250); color: var(--color-brand-700); }
.fh__roster-chip--hold { background: var(--color-warning-50); color: oklch(0.5 0.12 75); }
@media (max-width: 560px) {
  .fh__roster-name { flex-basis: 130px; }
  .fh__roster-cert { flex-basis: 60px; }
}
.fh__tc-sub { font-size: 11.5px; color: var(--color-muted); margin-top: 1px; }
.fh__draftnote {
  display: flex; align-items: center; gap: 6px; margin-top: 6px;
  font-size: 11.5px; font-weight: 600; color: var(--color-accent-strong, #a8842c);
}
.fh__stats { display: flex; gap: 18px; margin-left: auto; }
.fh__stats span { display: flex; flex-direction: column; align-items: center; gap: 1px; font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-muted); }
.fh__stats b { font-size: 14px; color: var(--color-ink); font-variant-numeric: tabular-nums; }

.fh__menuwrap { position: relative; }
.fh__actions {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: var(--font-sans); font-size: 12.5px; font-weight: 700;
  color: white; background: var(--color-brand-800);
  border: none; border-radius: 9px; padding: 9px 14px; cursor: pointer;
}
.fh__menu {
  position: absolute; right: 0; top: calc(100% + 6px); z-index: 40;
  background: var(--color-surface); border: 1px solid var(--color-line);
  border-radius: 12px; box-shadow: 0 8px 28px oklch(0.2 0.03 260 / 0.16);
  min-width: 250px; padding: 6px;
}
.fh__menu button {
  display: flex; align-items: center; gap: 9px; width: 100%; text-align: left;
  background: none; border: none; border-radius: 8px; padding: 9px 11px;
  font-family: var(--font-sans); font-size: 13px; font-weight: 500; color: var(--color-ink);
  cursor: pointer;
}
.fh__menu button:hover { background: var(--color-surface-soft); }
.fh__menu button svg { color: var(--color-accent-strong, #a8842c); }

.fh__card {
  background: var(--color-surface); border: 1px solid var(--color-line);
  border-radius: 14px; overflow: hidden;
}
.fh__card-empty { padding: 18px 16px; font-size: 12.5px; color: var(--color-muted); }
.fh__report {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 10px 16px; border-bottom: 1px solid var(--color-surface-soft); font-size: 13px;
}
.fh__report:last-child { border-bottom: none; }
.fh__report-who { font-weight: 700; color: var(--color-ink); }
.fh__report-meta { color: var(--color-muted); font-size: 12px; }
.fh__kind {
  font-size: 9.5px; font-weight: 800; letter-spacing: 0.06em;
  border-radius: 6px; padding: 3px 7px;
}
.fh__kind--dor { background: oklch(0.93 0.02 260); color: oklch(0.35 0.07 260); }
.fh__kind--icr { background: oklch(0.95 0.04 150); color: oklch(0.4 0.12 150); }
.fh__mini {
  display: inline-flex; align-items: center; gap: 5px;
  font-family: var(--font-sans); font-size: 11.5px; font-weight: 700;
  color: var(--color-ink-soft); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 7px; padding: 5px 10px; cursor: pointer;
}
.fh__mini:hover { border-color: var(--color-accent-strong, #a8842c); }
.fh__mini--ok { color: oklch(0.42 0.13 150); border-color: oklch(0.85 0.07 150); background: oklch(0.97 0.03 150); }
.fh__mini:disabled { opacity: 0.5; }

.fh__overlay {
  position: fixed; inset: 0; background: oklch(0.2 0.03 260 / 0.5);
  display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 90;
}
.fh__dialog {
  width: 100%; max-width: 460px;
  background: var(--color-surface); border-radius: 16px; padding: 22px;
  display: flex; flex-direction: column; gap: 12px;
}
.fh__dialog-title { font-size: 20px; color: var(--color-ink); }
.fh__dialog-sub { font-size: 12.5px; line-height: 1.55; color: var(--color-ink-soft); }
.fh__dialog-field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--color-muted); }
.fh__dialog-field input {
  font-family: var(--font-sans); font-size: 13px; color: var(--color-ink);
  border: 1.5px solid var(--color-line); border-radius: 8px; padding: 8px 10px;
  background: var(--color-surface);
}
.fh__dialog-field input:focus { outline: none; border-color: var(--color-brand-600); }
.fh__dialog-err { font-size: 12.5px; color: oklch(0.5 0.16 30); }
.fh__dialog-actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
