<script setup lang="ts">
import { ref, computed, watch, reactive } from 'vue'
import { FileDown, Eye } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import { useAuthStore } from '@/stores/auth'
import { useClinical } from '@/composables/useClinical'
import { usePipeline } from '@/composables/usePipeline'
import { useFtep } from '@/composables/useFtep'
import { useSchedule, todayCentralIso, type TimeSegment } from '@/composables/useSchedule'
import { buildFtepTimeline } from '@/composables/useFtepTimeline'
import { ftepLadderKeyFor, activeTransitionFor } from '@/constants/pipelineGates'
import { useFtepRecommendations } from '@/composables/useFtepRecommendations'
import { ratingAverage } from '@/constants/ftepForms'
import {
  generateFtepProgressReportPdf,
  type FtepProgressRow,
} from '@/lib/ftepProgressReportPdf'

/**
 * FTEP progress report builder (Justin, 2026-12-02): everyone
 * currently in the pipeline, the phase they're working, program start,
 * DOR count + average score, and the schedule-projected
 * eligible-to-test date. Every printed field is editable here first —
 * same builder philosophy as the Training & Education report; nothing
 * persists, the PDF is the deliverable.
 */

const auth = useAuthStore()
const clin = useClinical()
const pipeline = usePipeline()
const ftep = useFtep()

interface BuiltRow {
  userId: string
  name: string
  track: string
  credential: string
  toward: string
  phase: string
  started: string | null
  dorCount: number | null
  avgDor: number | null
  callEvals: string | null
  recs: number | null
  estTestDefault: string
}

const DEV_ROWS: BuiltRow[] = [
  { userId: 'dev-a', name: 'Colt Wright', track: 'FTEP — new program', credential: 'EMT-P', toward: 'P1 — Attendant', phase: 'Phase 2 — 7 of 12 days', started: '2026-10-12', dorCount: 14, avgDor: 5.21, callEvals: null, recs: 0, estTestDefault: 'Jan 20, 2027' },
  { userId: 'dev-b', name: 'Brianna Pace', track: 'P1 → P2', credential: 'EMT-P · cleared P1', toward: 'P2 — In-charge', phase: 'Phase 3 — final', started: '2026-08-04', dorCount: 22, avgDor: 5.84, callEvals: '6/6', recs: 1, estTestDefault: 'Dec 18, 2026' },
  { userId: 'dev-c', name: 'Memo Sanchez', track: 'FTEP — EMT candidate (EC)', credential: 'EMT-B', toward: 'EMT clearance', phase: 'Phase 1 — 3 of 8 days', started: '2026-11-10', dorCount: 3, avgDor: 4.67, callEvals: null, recs: 0, estTestDefault: 'Feb 9, 2027' },
  { userId: 'dev-d', name: 'Darrell Odom', track: 'Legacy — P1 → P2', credential: 'LP · cleared P1', toward: 'P2 — In-charge (legacy)', phase: '7 of 10 call evals submitted', started: '2026-09-01', dorCount: null, avgDor: null, callEvals: '7/10', recs: 0, estTestDefault: '' },
]

const built = ref<BuiltRow[]>([])
const building = ref(true)
const buildError = ref<string | null>(null)

function fmtDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function avgDorFor(userId: string): { n: number; avg: number | null } {
  const dors = ftep.activeDors(userId)
  const avgs = dors
    .map((d) => d.payload.average ?? ratingAverage(d.payload.ratings))
    .filter((a): a is number => a !== null && a !== undefined)
  if (!avgs.length) return { n: dors.length, avg: null }
  return { n: dors.length, avg: Math.round((avgs.reduce((x, y) => x + y, 0) / avgs.length) * 100) / 100 }
}

let buildStarted = false
async function buildRows() {
  if (buildStarted) return
  buildStarted = true
  if (auth.usingDevStub) {
    built.value = [...DEV_ROWS]
    building.value = false
    return
  }
  try {
    const people = clin.clinicalPeople.value.filter(
      (p) => p.active && !p.record.pending && clin.ftepTrackFor(p) !== null,
    )
    /* One shared segment fetch feeds every trainee's timeline — the
       per-person fetch is the FtepHome outage lesson. */
    const sched = useSchedule()
    await sched.ensureLoaded()
    const recsStore = useFtepRecommendations()
    await recsStore.load()
    let segs: TimeSegment[] | null = null
    if (people.some((p) => ftepLadderKeyFor(p.record))) {
      const today = todayCentralIso()
      const addD = (n: number) => {
        const d = new Date(`${today}T12:00:00Z`)
        d.setUTCDate(d.getUTCDate() + n)
        return d.toISOString().slice(0, 10)
      }
      const res = await sched.fetchTimeSegments(addD(-240), addD(112))
      if (!res.error) segs = res.segs
    }
    const out: BuiltRow[] = []
    for (const p of people) {
      const track = clin.ftepTrackFor(p)
      if (!track) continue
      const { n, avg } = avgDorFor(p.userId)
      /* Current credential: the card level, plus the cleared phase when
         one is on the record ("EMT-P · cleared P1"). */
      const credential = `${p.record.certLevel ?? '—'}${p.record.clearedPhase ? ` · cleared ${p.record.clearedPhase}` : ''}`
      /* What this program credentials them AS when they pass the test. */
      const ladder = ftepLadderKeyFor(p.record)
      let toward: string
      switch (track.key) {
        case 'legacy':
          toward = track.legacyPhase === 'P2' ? 'P2 — In-charge (legacy)' : 'P1 — Attendant (legacy)'
          break
        case 'rideup':
          toward = 'P3 — Supervisor ride-up'
          break
        case 'aemt':
          toward = 'AEMT upgrade'
          break
        case 'ec':
          toward = 'EMT clearance'
          break
        default:
          toward = ladder === 'P1_P2' ? 'P2 — In-charge' : 'P1 — Attendant'
      }
      let phase = p.record.workingPhase ?? '—'
      let started = p.record.workingStartedAt
      let est = p.record.estP2ReadyAt ? fmtDate(p.record.estP2ReadyAt) : ''
      /* Legacy tracks have no DOR ladder — the record IS the call-eval
         count toward the required 10 (Justin, 2026-12-02). */
      if (track.key === 'legacy') {
        const evals = ftep.icrCount(p.userId, track.legacyPhase)
        phase = `${evals} of ${track.icrTarget ?? 10} call evals submitted`
      }
      if (segs && ftepLadderKeyFor(p.record)) {
        try {
          const tl = await buildFtepTimeline(p, { segs })
          if (tl) {
            const cur = tl.phases.find((ph) => ph.status === 'current')
            if (cur) {
              phase = cur.standard
                ? `${cur.label} — ${cur.actual} of ${cur.standard.std} days`
                : cur.label
            } else if (tl.phases.every((ph) => ph.status === 'complete') && tl.phases.length) {
              phase = 'Field phases complete — gates/testing'
            }
            started = tl.programStartedAt ?? started
            if (tl.estTestStd) est = fmtDate(tl.estTestStd)
          }
        } catch {
          /* one bad record never kills the report */
        }
      }
      /* Submitted call evals (n/target) and advancement-recommendation
         letters on file for the active transition (Justin, 2026-12-03). */
      let callEvals: string | null = null
      if (track.key === 'legacy') {
        callEvals = `${ftep.icrCount(p.userId, track.legacyPhase)}/${track.icrTarget ?? 10}`
      } else if (track.icrTarget) {
        callEvals = `${ftep.icrCount(p.userId)}/${track.icrTarget}`
      }
      const activeT = activeTransitionFor(p.record)
      const recs = activeT ? recsStore.countFor(p.userId, activeT) : null

      out.push({
        userId: p.userId,
        name: p.fullName,
        track: track.label,
        credential,
        toward,
        phase,
        started,
        dorCount: track.dorTracked ? n : null,
        avgDor: track.dorTracked ? avg : null,
        callEvals,
        recs,
        estTestDefault: est,
      })
    }
    out.sort((a, b) => a.name.localeCompare(b.name))
    built.value = out
  } catch (e) {
    buildError.value = e instanceof Error ? e.message : String(e)
  } finally {
    building.value = false
  }
}

watch(
  () => clin.ready.value && ftep.ready.value,
  (ok) => {
    if (ok) void buildRows()
  },
  { immediate: true },
)

/* ── Per-row edits (ephemeral — the PDF is the deliverable) ───────── */
const edits = reactive<Record<string, { include: boolean; estTest: string; note: string }>>({})
function editFor(r: BuiltRow) {
  if (!edits[r.userId]) {
    edits[r.userId] = { include: true, estTest: r.estTestDefault, note: '' }
  }
  return edits[r.userId]
}
const comments = ref('')

const includedCount = computed(
  () => built.value.filter((r) => editFor(r).include).length,
)

/* ── PDF ──────────────────────────────────────────────────────────── */
const busy = ref(false)
async function buildPdf() {
  const rows: FtepProgressRow[] = built.value
    .filter((r) => editFor(r).include)
    .map((r) => ({
      name: r.name,
      credential: r.credential,
      toward: r.toward,
      started: r.started,
      dorCount: r.dorCount,
      avgDor: r.avgDor,
      callEvals: r.callEvals,
      recs: r.recs,
      estTest: editFor(r).estTest.trim() || '—',
      note: editFor(r).note.trim(),
    }))
  return generateFtepProgressReportPdf({ rows, comments: comments.value })
}
async function openPdf() {
  if (busy.value) return
  busy.value = true
  try {
    const pdf = await buildPdf()
    window.open(pdf.output('bloburl'), '_blank', 'noopener')
  } finally {
    busy.value = false
  }
}
async function downloadPdf() {
  if (busy.value) return
  busy.value = true
  try {
    const pdf = await buildPdf()
    pdf.save(`WCEMS_FTEP_Progress_${new Date().toISOString().slice(0, 10)}.pdf`)
  } finally {
    busy.value = false
  }
}

const denied = computed(
  () => clin.ready.value && !pipeline.canViewBoard.value && !auth.usingDevStub,
)
</script>

<template>
  <div class="fpr">
    <ClinicalNav :crumbs="['Reports', 'FTEP progress']" />

    <p v-if="denied" class="fpr__denied">This report is for clinical board viewers.</p>

    <template v-else>
      <header class="fpr__head">
        <h1 class="fpr__title display">FTEP Progress Report</h1>
        <p class="fpr__sub">
          Everyone currently in the pipeline — phase, start, DOR average, and the projected
          eligible-to-test date. Edit any field below before generating; nothing here is saved.
        </p>
      </header>

      <div class="fpr__bar">
        <span class="fpr__stat"><b>{{ includedCount }}</b> of <b>{{ built.length }}</b> trainees on the report</span>
        <div class="fpr__actions">
          <button type="button" class="fpr__btn" :disabled="busy || building" @click="openPdf">
            <Eye :size="14" /> View PDF
          </button>
          <button type="button" class="fpr__btn fpr__btn--primary" :disabled="busy || building" @click="downloadPdf">
            <FileDown :size="14" /> Download
          </button>
        </div>
      </div>

      <div v-if="building" class="fpr__empty">Assembling the pipeline…</div>
      <div v-else-if="buildError" class="fpr__err">{{ buildError }}</div>
      <div v-else-if="built.length === 0" class="fpr__empty">Nobody is actively progressing in the pipeline.</div>

      <div v-else class="fpr__scroll">
        <table class="fpr__table">
          <thead>
            <tr>
              <th class="fpr__th fpr__th--inc" title="Include on the report"></th>
              <th class="fpr__th">Trainee</th>
              <th class="fpr__th">Working toward</th>
              <th class="fpr__th">Phase</th>
              <th class="fpr__th">Started</th>
              <th class="fpr__th fpr__th--n">DORs</th>
              <th class="fpr__th fpr__th--n">Avg DOR</th>
              <th class="fpr__th">Est. eligible to test</th>
              <th class="fpr__th">Report note</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in built" :key="r.userId" :class="{ 'fpr__row--off': !editFor(r).include }">
              <td class="fpr__inc">
                <input v-model="editFor(r).include" type="checkbox" :aria-label="`Include ${r.name}`" />
              </td>
              <td class="fpr__name">
                {{ r.name }}
                <div class="fpr__track">{{ r.credential }} · {{ r.track }}</div>
              </td>
              <td class="fpr__cell fpr__cell--toward">{{ r.toward }}</td>
              <td class="fpr__cell">{{ r.phase }}</td>
              <td class="fpr__cell fpr__cell--nowrap">{{ fmtDate(r.started) || '—' }}</td>
              <td class="fpr__num">{{ r.dorCount === null ? '—' : r.dorCount }}</td>
              <td class="fpr__num fpr__num--strong">{{ r.avgDor === null ? '—' : r.avgDor.toFixed(2) }}</td>
              <td class="fpr__edit">
                <input v-model="editFor(r).estTest" type="text" class="fpr__input" placeholder="—" />
              </td>
              <td class="fpr__edit">
                <input v-model="editFor(r).note" type="text" class="fpr__input" placeholder="Optional note" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <section class="fpr__comments">
        <h2 class="fpr__comments-title">Additional notes</h2>
        <p class="fpr__comments-hint">Prints at the end of the report. Dashes become bullets; blank lines separate paragraphs.</p>
        <textarea
          v-model="comments"
          class="fpr__textarea"
          rows="4"
          placeholder="- Example | Final evaluations for two trainees are scheduled with an outside FTO next month."
        ></textarea>
      </section>
    </template>
  </div>
</template>

<style scoped>
.fpr {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .fpr { padding: 24px 32px 80px; }
}
.fpr__denied { color: var(--color-muted); padding: 40px 0; text-align: center; }
.fpr__head { margin-bottom: 14px; }
.fpr__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.fpr__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 640px; }

.fpr__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  border-top: 1px solid var(--color-line-soft);
  border-bottom: 1px solid var(--color-line-soft);
  padding: 10px 0;
}
.fpr__stat { font-size: 13px; color: var(--color-ink-soft); }
.fpr__stat b { color: var(--color-ink); }
.fpr__actions { margin-left: auto; display: flex; gap: 8px; flex-wrap: wrap; }
.fpr__btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink-soft);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 2px;
  padding: 7px 13px;
  cursor: pointer;
  transition: color 120ms, border-color 120ms;
}
.fpr__btn:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.fpr__btn:disabled { opacity: 0.45; cursor: default; }
.fpr__btn--primary { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.fpr__btn--primary:hover:not(:disabled) { color: var(--color-surface); opacity: 0.9; }
.fpr__empty { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13px; }
.fpr__err { padding: 20px 0; color: #b3261e; font-size: 13px; }

.fpr__scroll { overflow-x: auto; margin-top: 14px; }
.fpr__table { border-collapse: collapse; width: 100%; min-width: 860px; background: var(--color-surface); }
.fpr__th {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  text-align: left;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--color-line);
}
.fpr__th--n { text-align: right; }
.fpr__th--inc { width: 30px; }
.fpr__table tbody tr:nth-child(odd) { background: color-mix(in oklab, var(--color-line-soft) 38%, var(--color-surface)); }
.fpr__row--off { opacity: 0.4; }
.fpr__inc { padding: 8px 10px; }
.fpr__name { font-size: 13px; font-weight: 700; color: var(--color-ink); padding: 8px 10px; white-space: nowrap; }
.fpr__track { font-size: 11px; font-weight: 400; color: var(--color-muted); }
.fpr__cell { font-size: 12.5px; color: var(--color-ink-soft); padding: 8px 10px; }
.fpr__cell--nowrap { white-space: nowrap; }
.fpr__cell--toward { font-weight: 700; color: var(--color-ink); }
.fpr__num { font-size: 12.5px; color: var(--color-ink-soft); text-align: right; padding: 8px 10px; font-variant-numeric: tabular-nums; }
.fpr__num--strong { font-weight: 700; color: var(--color-ink); }
.fpr__edit { padding: 5px 6px; }
.fpr__input {
  font: inherit;
  font-size: 12.5px;
  color: var(--color-ink);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 2px;
  padding: 5px 8px;
  width: 100%;
  min-width: 120px;
}
.fpr__input:focus { outline: none; border-color: var(--color-ink); }

.fpr__comments { margin-top: 26px; }
.fpr__comments-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-ink);
  border-bottom: 2px solid var(--color-ink);
  padding-bottom: 6px;
}
.fpr__comments-hint { margin: 8px 0; font-size: 12px; color: var(--color-muted); }
.fpr__textarea {
  font: inherit;
  font-size: 13px;
  color: var(--color-ink);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 2px;
  padding: 10px 12px;
  width: 100%;
  resize: vertical;
}
.fpr__textarea:focus { outline: none; border-color: var(--color-ink); }
</style>
