<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronDown, FileText, Check, Printer } from 'lucide-vue-next'
import ClinicalMessageThread from '@/components/clinical/ClinicalMessageThread.vue'
import FtepPhaseStepper from '@/components/clinical/FtepPhaseStepper.vue'
import PipelineGateRow from '@/components/pipeline/PipelineGateRow.vue'
import { useClinical } from '@/composables/useClinical'
import { useFtep } from '@/composables/useFtep'
import { usePipeline } from '@/composables/usePipeline'
import { todayCentralIso } from '@/composables/useSchedule'
import { useFtepDayOverrides } from '@/composables/useFtepDayOverrides'
import {
  activeTransitionFor,
  gateItemsFor,
  GATE_SECTIONS,
  icrRequirementPhrase,
  petitionItemsFor,
  TRANSITIONS,
  type GateItem,
} from '@/constants/pipelineGates'
import { FTEP_PROGRAM_PHASES, FTEP_DAY_STANDARDS } from '@/constants/ftepForms'
import { generateFtepReportPdf } from '@/lib/ftepReportPdf'
import { generateFinalReleasePdf } from '@/lib/finalReleasePdf'
import type { FtepTimeline, FtepDayRow } from '@/composables/useFtepTimeline'
import type { PipelinePerson } from '@/types'

/**
 * The V6 trainee card (mockup contract, 2026-10-22) — one card per
 * new-program trainee with everything a CDO or FTO needs at a glance:
 * phase rail with the Guide's real names, four stat cells (days ·
 * last DOR · gates · eligibility), one "Next" line, and the detail
 * collapsed behind it: the schedule-derived day ledger (per-date
 * count/exclude corrections), the message thread, and the open-gates
 * list. Numbers come from the records — nothing here is hand-typed.
 */

const props = defineProps<{
  person: PipelinePerson
  timeline: FtepTimeline | null
  canEdit: boolean
  /** A stale manual schedule-credential pin masking the pipeline
   *  derivation (Justin, 2026-12-08). */
  schedPinWarning?: { pinned: string; derived: string } | null
}>()

const emit = defineEmits<{
  advance: []
  quickview: []
  refresh: []
  report: [kind: 'dor' | 'icr']
  /** Program phases complete — move to the test/checklist/credential step. */
  credential: []
  /** Advancement recommendation letter (2 required for in-charge). */
  recommend: []
  /** Open the test scheduling modal for this trainee. */
  schedule: []
}>()

/** Printable Final Release form, prefilled for this trainee — the
 *  paper sheet the CDO + Assistant Chief sign after the test. */
async function printFinalRelease() {
  const t = TRANSITIONS[props.timeline?.transition ?? 'P1C_P1']
  const doc = await generateFinalReleasePdf({
    traineeName: props.person.fullName,
    certLevel: props.person.record.certLevel ?? undefined,
    transitionLabel: t?.label,
    toLabel: t?.toLabel,
    requiresLetters: props.timeline?.transition === 'P1_P2',
  })
  doc.save(`final-release_${props.person.fullName.replace(/\s+/g, '-').toLowerCase()}.pdf`)
}

const router = useRouter()
const { ftepTrackFor, gateStatsFor, gatesFor, personById } = useClinical()
const ftep = useFtep()
const dayOv = useFtepDayOverrides()

const track = computed(() => ftepTrackFor(props.person))

/* ── Phase rail ─────────────────────────────────────────────────────── */

const allPhases = computed(() => {
  const t = props.timeline?.transition
  if (!t) return []
  return FTEP_PROGRAM_PHASES[t]
})

const standards = computed(() => {
  const tl = props.timeline
  if (!tl) return {}
  return FTEP_DAY_STANDARDS[tl.accelerated ? 'P1_P2_ACCEL' : tl.transition] ?? {}
})

const currentPhase = computed(() => props.timeline?.phases.find((p) => p.status === 'current') ?? null)
const allComplete = computed(
  () => !!props.timeline && props.timeline.phases.length > 0 && props.timeline.phases.every((p) => p.status === 'complete'),
)

/** Rail segments — widths proportional to the Guide's standard days
 *  (classroom phase0 uses its published day count). Only the COMPLETED
 *  portion is shaded: a finished phase fills whole, the current phase
 *  fills by days actually ridden over its standard, so the bar reads
 *  as real progress at a glance (Justin, 2026-11-15). */
const rail = computed(() => {
  const tl = props.timeline
  if (!tl || !allPhases.value.length) return []
  const stds = allPhases.value.map((p) => standards.value[p.key]?.std ?? p.tours ?? 2)
  const total = stds.reduce((a, b) => a + b, 0) || 1
  const timelineByKey = new Map(tl.phases.map((p) => [p.key, p]))
  const curIdx = allPhases.value.findIndex((p) => timelineByKey.get(p.key)?.status === 'current')
  return allPhases.value.map((p, i) => {
    const row = timelineByKey.get(p.key)
    let state: 'done' | 'cur' | 'rest' = 'rest'
    if (p.noFto) {
      /* Classroom phase: done once any field phase has begun. */
      state = curIdx >= 0 || tl.phases.some((x) => x.status !== 'upcoming') ? 'done' : 'rest'
    } else if (row?.status === 'complete') state = 'done'
    else if (row?.status === 'current') state = 'cur'
    let fill = 0
    if (state === 'done') fill = 100
    else if (state === 'cur') fill = Math.min(100, ((row?.actual ?? 0) / (stds[i]! || 1)) * 100)
    const short = p.label
      .replace('NEOP Academy', 'Academy')
      .replace('EMT Orientation', 'Orient.')
      .replace('Clinical Integration', 'Integration')
      .replace('Partner Phase', 'Partner')
      .replace('Final Evaluation', 'Final')
      .replace('P2 Development', 'Development')
      .replace('Ghost Phase', 'Ghost')
      .replace('P2 Final Evaluation', 'Final')
    return { key: p.key, label: short, pct: (stds[i]! / total) * 100, state, fill }
  })
})

const toLabel = computed(() => TRANSITIONS[props.timeline?.transition ?? 'P1C_P1']?.toLabel ?? '')

const phaseHeadline = computed(() => {
  const tl = props.timeline
  if (!tl) return { name: track.value?.label ?? 'FTEP', count: '' }
  if (allComplete.value) return { name: 'Ready to credential', count: `as ${toLabel.value}` }
  const cur = currentPhase.value
  if (!cur) {
    const next = tl.phases.find((p) => p.status === 'upcoming')
    return { name: next?.label ?? 'Not started', count: 'not started' }
  }
  const idx = tl.phases.findIndex((p) => p.key === cur.key)
  return { name: cur.label, count: `${idx + 1} of ${tl.phases.length}` }
})

/** Header dates — the program anchor + where testing lands, always in
 *  view next to the credential they're working toward. */
const headDates = computed(() => {
  const tl = props.timeline
  if (!tl) return ''
  const bits: string[] = []
  if (tl.programStartedAt)
    bits.push(`started ${fmt(tl.programStartedAt)}${tl.impliedStart ? ' (enrollment)' : ''}`)
  const todayIso = todayCentralIso()
  if (allComplete.value) {
    /* The calendar floor gates testing even when every phase is done
       (Guide v1.2 — traditional P2 "three months as the floor"). */
    if (tl.floorAt && tl.floorAt > todayIso) bits.push(`ready to test ${fmt(tl.floorAt)} (window floor)`)
    else bits.push('ready to test now')
  } else if (tl.estTestStd) bits.push(`ready to test ≈ ${fmt(tl.estTestStd)}`)
  return bits.join(' · ')
})

/* ── Stat cells ─────────────────────────────────────────────────────── */

function fmt(iso: string | null): string {
  if (!iso) return '—'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Ledger "who trained" cell. An EMT/AEMT FTO aboard in a paramedic
 *  phase means the trainee WAS the medic: the day credits (or not) by
 *  the covered-medic rule, and the cell says why. */
function ftoCell(d: FtepDayRow): string {
  if (d.coveredMedic) {
    return d.ftoNames.length
      ? `covered the medic seat (${d.ftoNames.join(', ')} aboard)`
      : 'covered the medic seat'
  }
  if (d.ftoNames.length) {
    return d.basicFtoOnly
      ? `${d.ftoNames.join(', ')} — EMT/AEMT FTO; this phase needs a medic FTO`
      : `FTO ${d.ftoNames.join(', ')}`
  }
  return 'no FTO aboard'
}

/** Whole-track day totals (standard path), not per-phase — the phase
 *  splits confused everyone (Justin, 2026-12-02): the headline is
 *  "days ridden of the standard path", min/max ride underneath. */
const trackTotals = computed(() => {
  const keys = Object.keys(standards.value)
  if (!keys.length) return null
  let std = 0, min = 0, max = 0
  for (const k of keys) {
    const s = standards.value[k]!
    std += s.std
    min += s.min
    max += s.max
  }
  return { std, min, max }
})

const daysCell = computed(() => {
  const tl = props.timeline
  if (!tl || tl.unanchored)
    return { v: '—', sub: "phase not anchored — days can't count", warn: true }
  const total = tl.phases.reduce((a, p) => a + p.actual, 0)
  const t = trackTotals.value
  if (!t) return { v: String(total), sub: 'program days · from the schedule', warn: false }
  const src = tl.impliedStart ? 'since enrollment — set phase dates to refine' : 'from the schedule'
  return {
    v: `${total} of ${t.std}`,
    sub: `min ${t.min} · max ${t.max} · ${src}`,
    warn: false,
  }
})

/* 3.5 on every track per the printed checklists (Justin, 2026-12-02). */
const floorFor = computed(() => 3.5)

const dorCell = computed(() => {
  const last = ftep.lastDorDate(props.person.userId)
  const avg = ftep.dorRollingAverage(props.person.userId, track.value?.dorWindow ?? 4)
  if (!last) return { v: '—', sub: 'no DORs on file yet', warn: false }
  /* Categories below 3 across the final-four window — the Guide's
     "no category below 3" standard. */
  const window = ftep
    .submittedFor(props.person.userId, 'dor')
    .filter((r) => !r.payload.excludedFromRecord)
    .sort((a, b) => b.evalDate.localeCompare(a.evalDate))
    .slice(0, track.value?.dorWindow ?? 4)
  let below = 0
  for (const r of window) {
    for (const rating of Object.values(r.payload.ratings ?? {})) {
      if (typeof rating.score === 'number' && rating.score < 3) below++
    }
  }
  const belowTxt = below === 0 ? 'none below 3' : `${below} below 3`
  return {
    v: fmt(last),
    sub: avg !== null ? `avg ${avg.toFixed(2)} · floor ${floorFor.value} · ${belowTxt}` : belowTxt,
    warn: below > 0 || (avg !== null && avg < floorFor.value),
  }
})

const gateItems = computed(() =>
  gateItemsFor(props.person.record, gatesFor(props.person.record.id), gateStatsFor(props.person)),
)
const petItems = computed(() =>
  petitionItemsFor(props.person.record, gatesFor(props.person.record.id)),
)

/* ── In-line gate check-off (same writes as the Pipeline screen, so
   nobody has to go hunting — Justin, 2026-11-16). Computed gates keep
   self-completing; these handle the manual ones. ─────────────────── */
const pipeline = usePipeline()
const activeTransition = computed(() => activeTransitionFor(props.person.record))
/** This step takes Final Release Recommendation signatures. */
const recLettersApply = computed(
  () => !!activeTransition.value && TRANSITIONS[activeTransition.value].petitionChain.length > 0,
)
const gateError = ref<string | null>(null)

async function cycleGate(item: GateItem) {
  if (!props.canEdit || !activeTransition.value) return
  gateError.value = null
  try {
    if (item.kind === 'access') {
      const key = item.key === 'op_iq' ? 'opIqAccess' : 'narcSafeAccess'
      await pipeline.saveRecord({ userId: props.person.userId, [key]: item.status !== 'complete' })
      return
    }
    const next = item.status === 'complete' ? 'na' : item.status === 'na' ? 'pending' : 'complete'
    await pipeline.setGate(props.person.record.id, activeTransition.value, item.key, next, item.value)
  } catch (err) {
    gateError.value = (err as Error).message
  }
}

async function setGateValue(item: GateItem, value: string) {
  if (!props.canEdit || !activeTransition.value) return
  gateError.value = null
  const status =
    item.status === 'untracked' ? 'pending'
    : item.status === 'complete' || item.status === 'na' ? item.status
    : 'pending'
  try {
    await pipeline.setGate(props.person.record.id, activeTransition.value, item.key, status, value || null)
  } catch (err) {
    gateError.value = (err as Error).message
  }
}

/* Signature slots complete themselves from submitted Final Release
   Recommendation forms (useClinicalAutoWires) — an incomplete chip
   links to the form instead of asking anyone to "tap to sign"
   (Justin, 2026-12-02: nobody knew where it wanted them to sign). */
function openRecommendationForm() {
  router.push(`/clinical/ftep/recommend/${props.person.userId}`)
}

/** Gate rows grouped by the printed checklist's A/B/C sections. */
const gateSections = computed(() => {
  const items = gateItems.value
  const out = GATE_SECTIONS.map((s) => ({
    key: s.key as string,
    label: s.label,
    items: items.filter((i) => i.section === s.key),
  })).filter((s) => s.items.length > 0)
  const untagged = items.filter((i) => !i.section)
  if (untagged.length) out.push({ key: 'other', label: '', items: untagged })
  return out
})
const gatesCell = computed(() => {
  const items = gateItems.value
  const done = items.filter((i) => i.status === 'complete' || i.status === 'na')
  const open = items.filter((i) => i.status !== 'complete' && i.status !== 'na')
  if (!items.length) return { v: '—', sub: 'no tracked requirements', warn: false, open }
  if (!open.length) return { v: `${done.length} of ${items.length}`, sub: 'all documented', warn: false, open }
  const first = open
    .slice(0, 2)
    .map((i) => (i.value ? `${shortGate(i.label)} ${i.value}` : shortGate(i.label)))
    .join(' · ')
  const more = open.length > 2 ? ` +${open.length - 2}` : ''
  return { v: `${done.length} of ${items.length}`, sub: `open: ${first}${more}`, warn: false, open }
})

function shortGate(label: string): string {
  return label
    .replace('DOR average (final four)', 'DOR avg')
    .replace('Scored ICRs', 'ICRs')
    .replace(' sign-offs', '')
    .replace('Workbook', 'workbook')
    .replace('Protocol exam', 'protocol exam')
    .replace('Letters of recommendation', 'rec letters')
    .replace('New credential effective', 'effective date')
    .replace('Credentialing form signed & filed', 'form filed')
    .replace('New badge issued', 'badge')
    .replace('Operative IQ access', 'OpIQ')
}

/** Eligible-to-test (Guide v1.2 §4/§8): the HEADLINE is the
 *  standard-path date — where testing lands if the trainee rides the
 *  published standard day counts on their real schedule. The
 *  minimum-pace (earliest-possible) date rides in the smaller subtext
 *  (Justin, 2026-12-02). Never before the track's calendar floor;
 *  blowing the calendar cap warns (Clinical review). */
const eligibleCell = computed(() => {
  const tl = props.timeline
  const toLabel = TRANSITIONS[tl?.transition ?? 'P1C_P1']?.toLabel ?? ''
  if (!tl || tl.unanchored)
    return { v: '—', sub: 'anchor a phase start to project', warn: true, ok: false }
  const todayIso = todayCentralIso()
  const floorOpen = !tl.floorAt || tl.floorAt <= todayIso
  if (allComplete.value) {
    if (!floorOpen)
      return { v: fmt(tl.floorAt), sub: `phases done — window opens ${fmt(tl.floorAt)}`, warn: false, ok: false }
    return { v: 'Now', sub: `phases complete — credential as ${toLabel}`, warn: false, ok: true }
  }
  const cur = currentPhase.value
  const remStd = tl.phases
    .filter((p) => p.status !== 'complete')
    .reduce((a, p) => a + Math.max(0, (p.standard?.std ?? 0) - (p.status === 'current' ? p.actual : 0)), 0)
  if (remStd === 0 && gatesCell.value.open.length === 0 && floorOpen)
    return { v: 'Now', sub: `all days + gates met → ${toLabel}`, warn: false, ok: true }
  const overCap = !!tl.capAt && !!tl.estTestStd && tl.estTestStd > tl.capAt
  const capBit = overCap ? ` · past cap ${fmt(tl.capAt)}` : ''
  const isFinal = cur?.key === tl.finalPhaseKey
  if (isFinal) {
    const rem = Math.max(0, (cur?.standard?.std ?? 0) - (cur?.actual ?? 0))
    return {
      v: fmt(tl.estTestStd),
      sub: `Final Eval ${rem} day${rem === 1 ? '' : 's'} left · minimum ${fmt(tl.estTestMin)}${capBit}`,
      warn: overCap,
      ok: false,
    }
  }
  return {
    v: fmt(tl.estTestStd),
    sub: `standard path · minimum ${fmt(tl.estTestMin)}${capBit}`,
    warn: overCap,
    ok: false,
  }
})

/* ── Next line ──────────────────────────────────────────────────────── */

const nextLine = computed(() => {
  const tl = props.timeline
  if (!tl) return 'Schedule link unavailable for this track.'
  if (tl.unanchored)
    return 'No phase is anchored — set a start date and the schedule starts counting by itself.'
  const up = tl.upcoming[0]
  const cur = currentPhase.value
  const finalNote =
    cur?.key === tl.finalPhaseKey || (cur && tl.phases[tl.phases.length - 2]?.key === cur.key)
      ? ' — Final Evaluation: the primary FTO steps back and scores, not teaches (Guide v1.2)'
      : ''
  if (!up) return `No FTO-paired days on the schedule yet — line one up with scheduling${finalNote}`
  const fto = up.ftoNames.join(', ')
  return `Next: ${fmt(up.dateIso)} · ${up.unitCode}${fto ? ` · FTO ${fto}` : ''}${finalNote}`
})

/* ── Collapsible blocks ─────────────────────────────────────────────── */

const openBlock = ref<'' | 'days' | 'msgs' | 'needs' | 'phases'>('')
function toggle(b: 'days' | 'msgs' | 'needs' | 'phases') {
  openBlock.value = openBlock.value === b ? '' : b
}

/* ── Day ledger ─────────────────────────────────────────────────────── */

const showAllDays = ref(false)
const ledger = computed(() => {
  const tl = props.timeline
  if (!tl) return { past: [] as FtepDayRow[], hidden: 0, upcoming: [] as FtepDayRow[] }
  const all = [...tl.phases.flatMap((p) => p.days), ...tl.notCounting]
    .filter((d, i, arr) => arr.findIndex((x) => x.dateIso === d.dateIso) === i)
    .filter((d) => !d.future)
    .sort((a, b) => b.dateIso.localeCompare(a.dateIso))
  const past = showAllDays.value ? all : all.slice(0, 5)
  return { past, hidden: all.length - past.length, upcoming: tl.upcoming.slice(0, 3) }
})

const ovForm = ref<{ date: string; counts: boolean } | null>(null)
const ovReason = ref('')
const ovBusy = ref(false)
function startOverride(d: FtepDayRow, counts: boolean) {
  ovForm.value = { date: d.dateIso, counts }
  ovReason.value = ''
}
async function saveOverride() {
  if (!ovForm.value || ovBusy.value) return
  /* Excluding needs its reason on the record; counting an edge case
     may stand on the schedule facts alone. */
  if (!ovForm.value.counts && !ovReason.value.trim()) return
  ovBusy.value = true
  const res = await dayOv.setOverride(
    props.person.record.id,
    ovForm.value.date,
    ovForm.value.counts,
    ovReason.value,
  )
  ovBusy.value = false
  if (res.ok) {
    ovForm.value = null
    emit('refresh')
  }
}
async function undoOverride(d: FtepDayRow) {
  if (ovBusy.value) return
  ovBusy.value = true
  const res = await dayOv.clearOverride(props.person.record.id, d.dateIso)
  ovBusy.value = false
  if (res.ok) emit('refresh')
}

const pdfBusy = ref(false)
async function viewDor(reportId: string | null) {
  if (!reportId || pdfBusy.value) return
  const r = ftep.reports.value.find((x) => x.id === reportId)
  if (!r) return
  pdfBusy.value = true
  try {
    const doc = await generateFtepReportPdf({
      // list rows carry no signatures (outage 11/09) — hydrate for the PDF
      report: (await ftep.fetchReportFull(r.id)) ?? r,
      traineeName: personById(r.traineeId)?.fullName ?? 'Trainee',
      evaluatorName: personById(r.evaluatorId)?.fullName ?? 'Evaluator',
      icrRequirement: icrRequirementPhrase(personById(r.traineeId)?.record),
    })
    window.open(doc.output('bloburl'), '_blank', 'noopener')
  } finally {
    pdfBusy.value = false
  }
}

/* ── Drafts + thread count ──────────────────────────────────────────── */

const dorDraft = computed(() => ftep.myDraft(props.person.userId, 'dor'))
const icrDraft = computed(() => ftep.myDraft(props.person.userId, 'icr'))

const menuOpen = ref(false)
</script>

<template>
  <div class="tc" @click="menuOpen = false">
    <!-- Header -->
    <div class="tc__hd">
      <div class="tc__id">
        <button
          v-if="canEdit"
          type="button"
          class="tc__name tc__name--link"
          title="Open clinical file"
          @click="router.push(`/clinical/people/${person.userId}`)"
        >{{ person.fullName }}</button>
        <span v-else class="tc__name">{{ person.fullName }}</span>
        <span class="tc__sub">{{ person.record.certLevel }}<template v-if="person.record.ftoName"> · FTO {{ person.record.ftoName }}</template></span>
        <span v-if="person.record.trainingHold" class="tc__holdpill"><i></i>FTEP ON HOLD — development plan in progress</span>
        <span v-if="schedPinWarning" class="tc__pinwarn">
          ⚠ Schedule pinned {{ schedPinWarning.pinned }} — pipeline derives {{ schedPinWarning.derived }}.
          Clear the pin in Schedule → Setup → Members.
        </span>
        <span class="tc__trackline">
          <span class="tc__track">{{ timeline?.transition === 'P1_P2' ? (timeline.accelerated ? 'P1 → P2 · accelerated' : 'P1 → P2 · 6-month cap') : 'P1C → P1 · 90-day cap' }}</span>
          <span v-if="headDates" class="tc__dates">{{ headDates }}</span>
        </span>
      </div>
      <div class="tc__phasebox">
        <div class="tc__phase display">
          {{ phaseHeadline.name }}
          <span v-if="phaseHeadline.count" class="tc__phase-n">· {{ phaseHeadline.count }}</span>
        </div>
        <div class="tc__hdbtns">
          <div class="tc__menuwrap" @click.stop>
            <button type="button" class="tc__btn" @click="menuOpen = !menuOpen">
              Actions <ChevronDown :size="12" :stroke-width="2" />
            </button>
            <div v-if="menuOpen" class="tc__menu" @click="menuOpen = false">
              <button type="button" @click="emit('report', 'dor')">
                <FileText :size="13" :stroke-width="2" />
                {{ dorDraft ? 'Resume DOR draft' : 'New Daily Observation Report' }}
              </button>
              <button v-if="track?.icrTarget" type="button" @click="emit('report', 'icr')">
                <FileText :size="13" :stroke-width="2" />
                {{ icrDraft ? 'Resume ICR draft' : 'New Individual Call Report' }}
              </button>
              <button v-if="recLettersApply" type="button" @click="emit('recommend')">
                <FileText :size="13" :stroke-width="2" />
                Advancement recommendation (2 needed)
              </button>
              <button type="button" @click="emit('quickview')">Quick view — schedule &amp; progress</button>
              <button v-if="canEdit" type="button" @click="emit('schedule')">Schedule test…</button>
              <button v-if="canEdit" type="button" @click="printFinalRelease">Final release form (PDF)</button>
              <button v-if="canEdit" type="button" @click="toggle('phases')">
                {{ openBlock === 'phases' ? 'Hide phase editor' : 'Edit phases & days (manual)' }}
              </button>
              <button v-if="canEdit" type="button" @click="router.push(`/clinical/people/${person.userId}`)">
                Open credentialing file
              </button>
            </div>
          </div>
          <button
            v-if="canEdit && timeline && !timeline.unanchored && currentPhase"
            type="button"
            class="tc__go"
            @click="emit('advance')"
          >
            {{ currentPhase.key === timeline.finalPhaseKey
              ? 'Close Final Evaluation'
              : `Advance to ${timeline.phases[timeline.phases.findIndex(p => p.key === currentPhase!.key) + 1]?.label ?? 'next phase'}` }}
          </button>
          <button
            v-else-if="canEdit && timeline && allComplete"
            type="button"
            class="tc__go"
            @click="emit('credential')"
          >Start credentialing — test &amp; checklist</button>
          <button
            v-else-if="canEdit && timeline?.unanchored"
            type="button"
            class="tc__go tc__go--soft"
            @click="toggle('phases')"
          >Set the start date</button>
        </div>
      </div>
    </div>

    <div v-if="dorDraft || icrDraft" class="tc__draft">
      <FileText :size="12" :stroke-width="2" />
      {{ dorDraft ? 'DOR' : 'ICR' }} draft in progress — resume from Actions.
    </div>

    <!-- Phase rail -->
    <template v-if="rail.length">
      <div class="tc__rail">
        <span v-for="s in rail" :key="s.key" :class="`tc__rb tc__rb--${s.state}`" :style="{ width: s.pct + '%' }">
          <i v-if="s.fill > 0" class="tc__rbfill" :style="{ width: s.fill + '%' }"></i>
        </span>
      </div>
      <div class="tc__raillbls">
        <span v-for="s in rail" :key="s.key" :style="{ width: s.pct + '%' }">{{ s.label }}</span>
      </div>
    </template>

    <!-- Stat cells -->
    <div class="tc__stats">
      <div class="tc__stat">
        <div class="tc__stat-l">Training days</div>
        <div class="tc__stat-n display" :class="{ 'tc__warn': daysCell.warn }">{{ daysCell.v }}</div>
        <div class="tc__stat-s" :title="daysCell.sub">{{ daysCell.sub }}</div>
      </div>
      <div class="tc__stat">
        <div class="tc__stat-l">Last DOR</div>
        <div class="tc__stat-n display" :class="{ 'tc__warn': dorCell.warn }">{{ dorCell.v }}</div>
        <div class="tc__stat-s" :class="{ 'tc__warn': dorCell.warn }" :title="dorCell.sub">{{ dorCell.sub }}</div>
      </div>
      <button type="button" class="tc__stat tc__stat--btn" title="Show the open requirements" @click="toggle('needs')">
        <div class="tc__stat-l">Gates</div>
        <div class="tc__stat-n display">{{ gatesCell.v }}</div>
        <div class="tc__stat-s" :title="gatesCell.sub">{{ gatesCell.sub }}</div>
      </button>
      <div class="tc__stat">
        <div class="tc__stat-l">Eligible</div>
        <div class="tc__stat-n display" :class="{ 'tc__warn': eligibleCell.warn, 'tc__ok': eligibleCell.ok }">{{ eligibleCell.v }}</div>
        <div class="tc__stat-s" :title="eligibleCell.sub">{{ eligibleCell.sub }}</div>
      </div>
    </div>

    <!-- Next line + toggles -->
    <div class="tc__dayline">
      <span class="tc__next">{{ nextLine }}</span>
      <span class="tc__links">
        <button v-if="timeline" type="button" class="tc__lnk" @click="toggle('days')">
          {{ openBlock === 'days' ? 'Hide the ledger' : 'Day ledger' }}
        </button>
        <button type="button" class="tc__lnk" @click="toggle('msgs')">
          {{ openBlock === 'msgs' ? 'Hide messages' : 'Messages' }}
        </button>
      </span>
    </div>

    <!-- Day ledger -->
    <div v-if="openBlock === 'days' && timeline" class="tc__block" @click.stop>
      <div class="tc__tablewrap">
        <table class="tc__days">
          <tbody>
            <tr v-for="d in ledger.past" :key="d.dateIso" :class="{ 'tc__mutrow': !d.counts }">
              <td class="tc__dd">{{ fmt(d.dateIso) }}</td>
              <td>{{ d.unitCode || (d.overridden ? 'manual' : '—') }}</td>
              <td>{{ ftoCell(d) }}</td>
              <td>
                <button v-if="d.dorReportId" type="button" class="tc__lnk" :disabled="pdfBusy" @click="viewDor(d.dorReportId)">
                  DOR{{ d.dorDayNo ? ` #${d.dorDayNo}` : '' }}
                </button>
                <span v-else-if="d.counts" class="tc__warn">no DOR</span>
                <span v-else class="tc__mut">—</span>
              </td>
              <td class="tc__dright">
                <template v-if="ovForm && ovForm.date === d.dateIso">
                  <span class="tc__ovform">
                    <input
                      v-model="ovReason"
                      type="text"
                      maxlength="200"
                      :placeholder="ovForm.counts ? 'Reason (optional)' : 'Reason (required — files on the record)'"
                      @keydown.enter.prevent="saveOverride"
                    />
                    <button type="button" class="tc__mini" :disabled="ovBusy || (!ovForm.counts && !ovReason.trim())" @click="saveOverride">
                      {{ ovForm.counts ? 'Count it' : 'Exclude' }}
                    </button>
                    <button type="button" class="tc__lnk tc__lnk--mut" @click="ovForm = null">cancel</button>
                  </span>
                </template>
                <template v-else-if="d.counts">
                  <span class="tc__ok tc__okrow"><Check :size="12" :stroke-width="2.5" /> counted</span>
                  <template v-if="d.overridden"><span class="tc__mut" :title="d.overrideReason ?? ''"> · corrected</span>
                    <button v-if="canEdit" type="button" class="tc__lnk tc__lnk--mut" :disabled="ovBusy" @click="undoOverride(d)">undo</button>
                  </template>
                  <button v-else-if="canEdit" type="button" class="tc__lnk tc__lnk--mut" @click="startOverride(d, false)">exclude</button>
                </template>
                <template v-else>
                  <span class="tc__mut">not counted<template v-if="d.overridden"> · corrected</template></span>
                  <button v-if="canEdit && d.overridden" type="button" class="tc__lnk tc__lnk--mut" :disabled="ovBusy" @click="undoOverride(d)">undo</button>
                  <button v-else-if="canEdit" type="button" class="tc__lnk tc__lnk--mut" @click="startOverride(d, true)">count it</button>
                </template>
              </td>
            </tr>
            <tr v-if="ledger.hidden > 0">
              <td class="tc__dd tc__mut">+ {{ ledger.hidden }} day{{ ledger.hidden === 1 ? '' : 's' }}</td>
              <td colspan="3" class="tc__mut">earlier days in this program</td>
              <td class="tc__dright"><button type="button" class="tc__lnk tc__lnk--mut" @click="showAllDays = true">show all</button></td>
            </tr>
            <tr v-for="d in ledger.upcoming" :key="`up-${d.dateIso}`" class="tc__uprow">
              <td class="tc__dd">{{ fmt(d.dateIso) }}</td>
              <td>{{ d.unitCode }}</td>
              <td>{{ d.ftoNames.length ? `FTO ${d.ftoNames.join(', ')}` : '' }}</td>
              <td class="tc__mut">—</td>
              <td class="tc__dright tc__upnote">upcoming</td>
            </tr>
            <tr v-if="!ledger.past.length && !ledger.upcoming.length">
              <td colspan="5" class="tc__mut" style="padding: 8px 0">No schedule days found in this program's window yet.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="tc__note">
        A date counts when a qualifying FTO is aboard (paramedic phases need a medic-level FTO;
        an EMT/AEMT FTO qualifies only on the EMT track and P1C operations orientation), or when
        the trainee covered the medic seat on their scheduled rotation day (filling an open spot
        doesn't stall progress — swaps, overtime pickups and events never credit). Exclude one
        (e.g. rode as a third) or count an edge case — totals and the projection recompute.
      </div>
    </div>

    <!-- Messages -->
    <div v-if="openBlock === 'msgs'" class="tc__block" @click.stop>
      <ClinicalMessageThread :record-id="person.record.id" :trainee-user-id="person.userId" />
    </div>

    <!-- Credentialing checklist — the ONE working list (the credential
         file mirrors it read-only). Grouped by the printed checklist's
         A/B/C sections; automated rows verify themselves. -->
    <div v-if="openBlock === 'needs'" class="tc__block" @click.stop>
      <div class="tc__needs-hd">
        <div class="tc__needs-hd-row">
          <span>Credentialing checklist<template v-if="activeTransition"> — {{ TRANSITIONS[activeTransition].label }}</template></span>
          <a
            v-if="activeTransition"
            :href="`/clinical/credential-checklist/${activeTransition}`"
            target="_blank"
            rel="noopener"
            class="tc__print"
          >
            <Printer :size="12" /> Print the paper checklist
          </a>
        </div>
        <span v-if="canEdit" class="tc__needs-sub">
          Exams, mega codes, counts, averages and signatures check themselves.
          Tap a circle to mark the paper-only items.
        </span>
      </div>
      <p v-if="gateError" class="tc__gate-err">{{ gateError }}</p>
      <template v-if="gateItems.length">
        <template v-for="sec in gateSections" :key="sec.key">
          <div v-if="sec.label" class="tc__sec">{{ sec.label }}</div>
          <PipelineGateRow
            v-for="i in sec.items"
            :key="i.key"
            :item="i"
            :editable="canEdit"
            @cycle="cycleGate(i)"
            @set-value="(v: string) => setGateValue(i, v)"
          />
          <!-- The release-recommendation signatures live in section A -->
          <div v-if="sec.key === 'verify' && petItems.length" class="tc__pets">
            <span class="tc__pets-lbl">Advancement recommendations — 2 required, different recommenders</span>
            <component
              :is="canEdit && p.status !== 'complete' ? 'button' : 'span'"
              v-for="p in petItems"
              :key="p.key"
              type="button"
              class="tc__pet"
              :class="{ 'tc__pet--ok': p.status === 'complete' }"
              :title="canEdit && p.status !== 'complete' ? 'Open the Final Release Recommendation form' : undefined"
              @click="canEdit && p.status !== 'complete' ? openRecommendationForm() : undefined"
            >
              <span class="tc__pet-role">{{ p.label }}</span>
              <span class="tc__pet-state">{{ p.status === 'complete' ? `✓ ${p.value || 'Form on file'}` : (canEdit ? 'open the form →' : 'awaiting form') }}</span>
            </component>
            <span class="tc__pets-sub">Submitted by any FTO at the trainee's credential or above, any field supervisor, or the clinical department. CDO and Assistant Chief sign the paper final release form.</span>
          </div>
        </template>
        <div v-if="!gatesCell.open.length && petItems.every((x) => x.status === 'complete')" class="tc__needs-row tc__needs-row--done">
          <Check :size="13" :stroke-width="2.5" /> All tracked requirements complete.
        </div>
      </template>
      <div v-else class="tc__needs-row tc__needs-row--done">No tracked requirements for this step.</div>
    </div>

    <!-- Manual phase editor (the stepper keeps full control) -->
    <div v-if="openBlock === 'phases'" class="tc__block" @click.stop>
      <FtepPhaseStepper :person="person" :editable="canEdit" />
    </div>
  </div>
</template>

<style scoped>
.tc {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-left: 3px solid var(--color-brand-800);
  border-radius: 14px;
  padding: 14px 18px 12px;
  margin-bottom: 12px;
  box-shadow: 0 1px 2px oklch(0.2 0.03 260 / 0.05), 0 6px 18px oklch(0.2 0.03 260 / 0.06);
}
.tc__hd { display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.tc__id { min-width: 200px; display: flex; flex-direction: column; gap: 3px; flex: 1; }
.tc__name { font-size: 14.5px; font-weight: 700; color: var(--color-ink); }
.tc__holdpill {
  display: inline-flex; align-items: center; gap: 5px; width: fit-content;
  font-size: 10px; font-weight: 700; letter-spacing: 0.06em;
  color: oklch(0.45 0.12 70); border: 1px solid oklch(0.82 0.08 80);
  border-radius: 4px; padding: 2px 7px; margin-top: 3px;
}
.tc__holdpill i { width: 6px; height: 6px; border-radius: 50%; background: oklch(0.65 0.15 70); }
.tc__pinwarn {
  display: inline-flex; align-items: center; width: fit-content;
  font-size: 10.5px; font-weight: 650; letter-spacing: 0.02em;
  color: oklch(0.42 0.12 60); background: oklch(0.975 0.03 85);
  border: 1px solid oklch(0.85 0.08 85);
  border-radius: 4px; padding: 2px 7px; margin-top: 3px;
}
.tc__name--link {
  background: none; border: none; padding: 0; cursor: pointer;
  font-family: var(--font-sans); text-align: left; width: fit-content;
}
.tc__name--link:hover { color: var(--color-brand-600); text-decoration: underline; text-underline-offset: 3px; }
.tc__sub { font-size: 11.5px; color: var(--color-muted); }
.tc__trackline { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.tc__track {
  width: fit-content; font-size: 10px; font-weight: 800; letter-spacing: 0.06em;
  text-transform: uppercase; border-radius: 5px; padding: 2.5px 8px;
  background: linear-gradient(180deg, var(--color-brand-700), var(--color-brand-800));
  color: #fff;
  box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.12), 0 1px 2px oklch(0.2 0.03 260 / 0.2);
}
.tc__dates {
  font-size: 11.5px; font-weight: 650; color: var(--color-ink-soft);
  font-variant-numeric: tabular-nums;
}
.tc__phasebox { margin-left: auto; text-align: right; display: flex; flex-direction: column; gap: 7px; align-items: flex-end; }
.tc__phase { font-size: 19px; color: var(--color-ink); line-height: 1.1; }
.tc__phase-n { color: var(--color-muted); font-size: 13.5px; }
.tc__hdbtns { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.tc__go {
  font-family: var(--font-sans); font-size: 12px; font-weight: 700; color: #fff;
  background: var(--color-brand-800); border: none; border-radius: 8px;
  padding: 8px 14px; cursor: pointer;
}
.tc__go:hover { background: var(--color-brand-700); }
.tc__go--soft { background: var(--color-surface); color: var(--color-brand-700); border: 1px solid var(--color-brand-700); }
.tc__btn {
  display: inline-flex; align-items: center; gap: 5px;
  font-family: var(--font-sans); font-size: 11.5px; font-weight: 700;
  color: var(--color-ink-soft); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 8px; padding: 7px 11px; cursor: pointer;
}
.tc__btn:hover { border-color: var(--color-accent-strong, #a8842c); }
.tc__menuwrap { position: relative; }
.tc__menu {
  position: absolute; right: 0; top: calc(100% + 6px); z-index: 40;
  background: var(--color-surface); border: 1px solid var(--color-line);
  border-radius: 12px; box-shadow: 0 8px 28px oklch(0.2 0.03 260 / 0.16);
  min-width: 250px; padding: 6px; text-align: left;
}
.tc__menu button {
  display: flex; align-items: center; gap: 9px; width: 100%; text-align: left;
  background: none; border: none; border-radius: 8px; padding: 9px 11px;
  font-family: var(--font-sans); font-size: 13px; font-weight: 500; color: var(--color-ink);
  cursor: pointer;
}
.tc__menu button:hover { background: var(--color-surface-soft); }
.tc__menu button svg { color: var(--color-accent-strong, #a8842c); }
.tc__draft {
  display: flex; align-items: center; gap: 6px; margin-top: 8px;
  font-size: 11.5px; font-weight: 600; color: var(--color-accent-strong, #a8842c);
}

.tc__rail {
  display: flex; height: 16px; border-radius: 5px; overflow: hidden;
  margin: 12px 0 0; border: 1px solid oklch(0.82 0.015 255);
  box-shadow: inset 0 1px 3px oklch(0.2 0.03 260 / 0.1);
}
/* Only completed work is shaded green — the current phase fills by the
   days actually ridden; its gold outline says "you are here" without
   reading as done. */
.tc__rb { display: block; height: 100%; background: oklch(0.9 0.012 255); }
.tc__rb:not(:last-child) { border-right: 1px solid var(--color-surface); }
.tc__rbfill {
  display: block; height: 100%;
  background: linear-gradient(180deg, oklch(0.6 0.14 150), oklch(0.52 0.13 150));
  box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.2);
}
.tc__rb--cur { box-shadow: inset 0 0 0 2px oklch(0.734 0.114 86.8); }
.tc__raillbls { display: flex; margin-top: 3px; }
.tc__raillbls > span {
  font-size: 9px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--color-muted-soft); white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; padding-right: 4px;
}

.tc__stats {
  display: grid; grid-template-columns: repeat(4, 1fr); gap: 0;
  margin: 12px 0 0; border: 1px solid var(--color-line); border-radius: 9px;
  overflow: hidden; background: var(--color-surface-soft);
}
@media (max-width: 640px) { .tc__stats { grid-template-columns: repeat(2, 1fr); } }
.tc__stat { padding: 9px 13px 8px; border-right: 1px solid var(--color-line-soft); min-width: 0; text-align: left; }
.tc__stat:last-child { border-right: 0; }
@media (max-width: 640px) {
  .tc__stat:nth-child(2) { border-right: 0; }
  .tc__stat:nth-child(n + 3) { border-top: 1px solid var(--color-line-soft); }
}
.tc__stat--btn { background: none; border-top: 0; border-bottom: 0; border-left: 0; font-family: inherit; cursor: pointer; }
.tc__stat--btn:hover { background: oklch(0.97 0.008 255); }
.tc__stat-l { font-size: 9.5px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase; color: var(--color-muted); }
.tc__stat-n { font-size: 21px; line-height: 1.2; color: var(--color-brand-950, var(--color-ink)); font-variant-numeric: tabular-nums; }
.tc__stat-s {
  font-size: 10.5px; color: var(--color-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.tc__ok { color: var(--color-success-500); }
.tc__okrow { display: inline-flex; align-items: center; gap: 4px; }
.tc__warn { color: oklch(0.5 0.14 50); }
.tc__mut { color: var(--color-muted-soft); }

.tc__dayline {
  display: flex; align-items: baseline; gap: 12px; justify-content: space-between; flex-wrap: wrap;
  margin-top: 11px; padding-top: 9px; border-top: 1px solid var(--color-line-soft);
  font-size: 12px; color: var(--color-ink-soft);
}
.tc__next { min-width: 0; }
.tc__links { display: inline-flex; gap: 14px; flex-shrink: 0; }
.tc__lnk {
  background: none; border: 0; padding: 0; cursor: pointer;
  font-family: var(--font-sans); color: var(--color-brand-600);
  font-size: 12px; font-weight: 650;
  text-decoration: underline dotted var(--color-line); text-underline-offset: 3px;
}
.tc__lnk:hover { color: var(--color-ink); text-decoration-color: var(--color-accent-strong, #a8842c); }
.tc__lnk--mut { color: var(--color-muted); }
.tc__lnk:disabled { opacity: 0.5; cursor: default; }

.tc__block { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--color-line-soft); }
.tc__tablewrap { overflow-x: auto; }
.tc__days { width: 100%; border-collapse: collapse; }
.tc__days td {
  padding: 4.5px 8px 4.5px 0; border-bottom: 1px solid var(--color-line-soft);
  font-size: 12px; white-space: nowrap; color: var(--color-ink-soft);
}
.tc__days tr:last-child td { border-bottom: 0; }
.tc__dd { font-variant-numeric: tabular-nums; color: var(--color-ink); font-weight: 650; width: 60px; }
.tc__dright { text-align: right; font-weight: 650; font-size: 11.5px; }
/* Status text and its action link share the cell — keep daylight
   between them ("countedexclude", Justin 2026-10-22). */
.tc__dright .tc__lnk { margin-left: 10px; }
.tc__dright .tc__ovform .tc__lnk { margin-left: 0; }
.tc__mutrow td { color: var(--color-muted-soft); }
.tc__uprow td { background: oklch(0.985 0.012 86.8); }
.tc__upnote { color: oklch(0.55 0.13 60); }
.tc__ovform { display: inline-flex; gap: 6px; align-items: center; }
.tc__ovform input {
  font-family: var(--font-sans); font-size: 11.5px; color: var(--color-ink);
  border: 1px solid var(--color-line); border-radius: 7px; padding: 4px 8px;
  background: var(--color-surface); width: 230px; max-width: 45vw;
}
.tc__ovform input:focus { outline: none; border-color: var(--color-brand-600); }
.tc__mini {
  display: inline-flex; align-items: center; gap: 5px;
  font-family: var(--font-sans); font-size: 11px; font-weight: 700;
  color: var(--color-ink-soft); background: var(--color-surface);
  border: 1px solid var(--color-line); border-radius: 7px; padding: 4px 9px; cursor: pointer;
}
.tc__mini:disabled { opacity: 0.5; }
.tc__note { margin-top: 6px; font-size: 11px; color: var(--color-muted); line-height: 1.45; }

.tc__needs-hd {
  font-size: 10.5px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase;
  color: var(--color-muted); margin-bottom: 4px;
}
.tc__needs-row { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 12.5px; color: var(--color-ink-soft); }
.tc__needs-dot {
  flex-shrink: 0; width: 6px; height: 6px; border-radius: 999px;
  background: var(--color-warning-500, oklch(0.68 0.14 75));
}
.tc__needs-hint { margin-left: auto; font-size: 11px; color: var(--color-muted-soft); font-variant-numeric: tabular-nums; }
.tc__needs-row--done { color: var(--color-success-500); font-weight: 600; }
.tc__needs-sub {
  display: block; font-size: 10px; font-weight: 600; letter-spacing: 0.02em;
  text-transform: none; color: var(--color-muted-soft); margin-top: 1px;
}
.tc__gate-err { font-size: 12px; color: oklch(0.5 0.16 30); margin: 2px 0 6px; }
.tc__needs-hd-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.tc__print {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11px; font-weight: 650; color: var(--color-ink-soft);
  text-decoration: none; white-space: nowrap;
}
.tc__print:hover { color: var(--color-brand-700); text-decoration: underline; text-underline-offset: 3px; }
.tc__sec {
  font-size: 10.5px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  color: var(--color-brand-800); margin: 14px 0 3px;
  padding-bottom: 4px; border-bottom: 2px solid var(--color-brand-800);
}
.tc__sec:first-of-type { margin-top: 8px; }
.tc__pets { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; align-items: center; }
.tc__pets-lbl {
  flex-basis: 100%; font-size: 10.5px; font-weight: 700; letter-spacing: 0.04em;
  color: var(--color-muted);
}
.tc__pets-sub {
  flex-basis: 100%; font-size: 10.5px; line-height: 1.45;
  color: var(--color-muted-soft);
}
.tc__pet {
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px;
  font-family: var(--font-sans); font-size: 11.5px;
  border: 1px dashed var(--color-line); border-radius: 8px; padding: 6px 10px;
  background: none; color: var(--color-ink-soft); cursor: pointer; text-align: left;
}
.tc__pet:disabled { cursor: default; }
.tc__pet:hover:not(:disabled) { border-color: var(--color-accent-strong, #a8842c); }
.tc__pet--ok { border-style: solid; border-color: var(--color-success-500); }
.tc__pet-role { font-weight: 800; font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--color-muted); }
.tc__pet--ok .tc__pet-state { color: var(--color-success-500); font-weight: 650; }
</style>
