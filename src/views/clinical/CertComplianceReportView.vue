<script setup lang="ts">
import { ref, computed, reactive, onMounted } from 'vue'
import { FileDown, Eye } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { useClinical } from '@/composables/useClinical'
import { usePipeline } from '@/composables/usePipeline'
import { useActionQueue, fmtWhen } from '@/composables/useActionQueue'
import {
  generateCertComplianceReportPdf,
  type CertComplianceGroup,
} from '@/lib/certComplianceReportPdf'

/**
 * Certification & compliance report builder (Justin, 2026-12-02):
 * the compliance board's live queues — missing required certs,
 * expiring/lapsed cards, jurisprudence & recurring trainings, licenses
 * — folded to ONE LINE PER PERSON and sectioned like the skills
 * completion report: full-time by shift, then part-time & volunteers.
 * Dismissed Action Center items stay off here too. Rows are editable
 * before generating; nothing persists.
 */

const auth = useAuthStore()
const clin = useClinical()
const pipeline = usePipeline()
const queue = useActionQueue(clin.clinicalPeople)

/** The queues that are certification/compliance (not workflow). */
const REPORT_KEYS = ['missing', 'cards', 'lms', 'lic']

interface PersonRow {
  userId: string
  name: string
  shift: string | null
  fullTime: boolean
  level: string
  items: string[]
}

/* Employment type lookup — shift lives on PipelinePerson already. */
const employmentByUser = ref<Record<string, string>>({})
onMounted(async () => {
  if (auth.usingDevStub) return
  const { data } = await supabase
    .from('app_users')
    .select('id, employment_type')
    .eq('active', true)
  const map: Record<string, string> = {}
  for (const u of (data ?? []) as { id: string; employment_type: string | null }[]) {
    map[u.id] = u.employment_type ?? 'full_time'
  }
  employmentByUser.value = map
})

interface ItemEntry {
  userId: string
  item: string
  status: string
  when: string | null
}

const DEV_PEOPLE = [
  { userId: 'dev-a', name: 'Colt Wright', shift: 'A' as const, fullTime: true, level: 'EMT-P' },
  { userId: 'dev-b', name: 'Brianna Pace', shift: 'B' as const, fullTime: true, level: 'EMT-B' },
  { userId: 'dev-c', name: 'Memo Sanchez', shift: 'B' as const, fullTime: true, level: 'EMT-P' },
  { userId: 'dev-d', name: 'April Mancini', shift: null, fullTime: false, level: 'ADV EMT' },
]
const DEV_ITEMS: ItemEntry[] = [
  { userId: 'dev-a', item: 'ACLS', status: 'expired', when: '2026-11-02' },
  { userId: 'dev-a', item: 'TX license', status: 'expires in 44d', when: '2027-01-15' },
  { userId: 'dev-b', item: 'BLS Provider', status: 'no card on file', when: null },
  { userId: 'dev-d', item: 'TX Jurisprudence', status: 'required before', when: '2027-03-01' },
]

const peopleList = computed(() => {
  if (auth.usingDevStub) return DEV_PEOPLE
  return clin.clinicalPeople.value
    .filter((p) => p.active && !p.record.pending)
    .map((p) => ({
      userId: p.userId,
      name: p.fullName,
      shift: (p.shift === 'A' || p.shift === 'B' || p.shift === 'C' ? p.shift : null) as 'A' | 'B' | 'C' | null,
      fullTime: (employmentByUser.value[p.userId] ?? 'full_time') === 'full_time',
      level: p.record.certLevel ?? '',
    }))
})

const itemEntries = computed<ItemEntry[]>(() => {
  if (auth.usingDevStub) return DEV_ITEMS
  const out: ItemEntry[] = []
  for (const g of queue.groups.value.filter((g) => REPORT_KEYS.includes(g.key))) {
    for (const it of g.items) {
      out.push({ userId: it.person.userId, item: it.item, status: it.status, when: it.when })
    }
  }
  return out
})

function itemLine(e: ItemEntry): string {
  return `${e.item} — ${e.status}${e.when ? ` ${fmtWhen(e.when)}` : ''}`
}

const allRows = computed<PersonRow[]>(() => {
  const itemsByUser = new Map<string, string[]>()
  for (const e of itemEntries.value) {
    const list = itemsByUser.get(e.userId) ?? []
    list.push(itemLine(e))
    itemsByUser.set(e.userId, list)
  }
  return peopleList.value.map((p) => ({ ...p, items: itemsByUser.get(p.userId) ?? [] }))
})

const issuesOnly = ref(true)
/** 'person': shifts hold people. 'cert': certifications hold people. */
const mode = ref<'person' | 'cert'>('person')

/* ── Per-row edits ────────────────────────────────────────────────── */
const edits = reactive<Record<string, { include: boolean; note: string }>>({})
function editFor(r: PersonRow) {
  if (!edits[r.userId]) edits[r.userId] = { include: true, note: '' }
  return edits[r.userId]
}
const comments = ref('')

const totals = computed(() => ({
  people: allRows.value.length,
  compliant: allRows.value.filter((r) => r.items.length === 0).length,
}))

function groupRows(rows: PersonRow[]): PersonRow[] {
  const shown = issuesOnly.value ? rows.filter((r) => r.items.length > 0) : rows
  return [...shown].sort((a, b) => a.name.localeCompare(b.name))
}

const groups = computed<Array<{ title: string; rows: PersonRow[] }>>(() => {
  const ft = allRows.value.filter((r) => r.fullTime)
  const rest = allRows.value.filter((r) => !r.fullTime)
  return [
    { title: 'Shift A — full-time', rows: groupRows(ft.filter((r) => r.shift === 'A')) },
    { title: 'Shift B — full-time', rows: groupRows(ft.filter((r) => r.shift === 'B')) },
    { title: 'Shift C — full-time', rows: groupRows(ft.filter((r) => r.shift === 'C')) },
    { title: 'Full-time — no shift assigned', rows: groupRows(ft.filter((r) => !r.shift)) },
    { title: 'Part-time & volunteers', rows: groupRows(rest) },
  ].filter((g) => g.rows.length > 0)
})

/* ── By-cert view: one section per certification/item ─────────────── */
interface CertRow {
  key: string
  userId: string
  name: string
  level: string
  status: string
  when: string | null
}
const certEdits = reactive<Record<string, { include: boolean; note: string }>>({})
function certEditFor(r: CertRow) {
  if (!certEdits[r.key]) certEdits[r.key] = { include: true, note: '' }
  return certEdits[r.key]
}

const certGroups = computed<Array<{ title: string; rows: CertRow[]; pct: number }>>(() => {
  const personById = new Map(peopleList.value.map((p) => [p.userId, p]))
  const byItem = new Map<string, CertRow[]>()
  for (const e of itemEntries.value) {
    const p = personById.get(e.userId)
    if (!p) continue
    const levelBits = [p.level || '—']
    if (p.fullTime && p.shift) levelBits.push(`Shift ${p.shift}`)
    else if (!p.fullTime) levelBits.push('PT/Vol')
    const row: CertRow = {
      key: `${e.userId}|${e.item}`,
      userId: e.userId,
      name: p.name,
      level: levelBits.join(' · '),
      status: `${e.status}${e.when ? ` ${fmtWhen(e.when)}` : ''}`,
      when: e.when,
    }
    const list = byItem.get(e.item) ?? []
    list.push(row)
    byItem.set(e.item, list)
  }
  const total = peopleList.value.length
  return [...byItem.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([item, rows]) => {
      const affected = new Set(rows.map((r) => r.userId)).size
      return {
        title: item,
        pct: total > 0 ? Math.round(((total - affected) / total) * 100) : 100,
        rows: rows.sort(
          (a, b) =>
            (a.when ?? '9999').localeCompare(b.when ?? '9999') || a.name.localeCompare(b.name),
        ),
      }
    })
})

const includedCount = computed(() =>
  mode.value === 'cert'
    ? certGroups.value.reduce((n, g) => n + g.rows.filter((r) => certEditFor(r).include).length, 0)
    : groups.value.reduce((n, g) => n + g.rows.filter((r) => editFor(r).include).length, 0),
)

/* ── PDF ──────────────────────────────────────────────────────────── */
const busy = ref(false)
async function buildPdf() {
  const pdfGroups: CertComplianceGroup[] =
    mode.value === 'cert'
      ? certGroups.value
          .map((g) => ({
            title: g.title,
            pct: g.pct,
            rows: g.rows
              .filter((r) => certEditFor(r).include)
              .map((r) => ({
                name: r.name,
                level: r.level,
                items: [r.status],
                note: certEditFor(r).note.trim(),
              })),
          }))
          .filter((g) => g.rows.length > 0)
      : groups.value
          .map((g) => ({
            title: g.title,
            rows: g.rows
              .filter((r) => editFor(r).include)
              .map((r) => ({
                name: r.name,
                level: r.level,
                items: r.items,
                note: editFor(r).note.trim(),
              })),
          }))
          .filter((g) => g.rows.length > 0)
  return generateCertComplianceReportPdf({
    issuesOnly: issuesOnly.value,
    mode: mode.value,
    totals: totals.value,
    groups: pdfGroups,
    comments: comments.value,
  })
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
    pdf.save(`WCEMS_Cert_Compliance_${new Date().toISOString().slice(0, 10)}.pdf`)
  } finally {
    busy.value = false
  }
}

const denied = computed(
  () => clin.ready.value && !pipeline.canViewBoard.value && !auth.usingDevStub,
)
</script>

<template>
  <div class="ccr">
    <ClinicalNav :crumbs="['Reports', 'Cert compliance']" />

    <p v-if="denied" class="ccr__denied">This report is for clinical board viewers.</p>

    <template v-else>
      <header class="ccr__head">
        <h1 class="ccr__title display">Certification &amp; Compliance Report</h1>
        <p class="ccr__sub">
          The compliance board's open items — missing cards, expiring certs, jurisprudence and
          licenses — one line per person, full-time by shift then part-timers. Items dismissed in
          the Action Center stay off. Edit below before generating; nothing here is saved.
        </p>
      </header>

      <div class="ccr__bar">
        <span class="ccr__stat"><b>{{ totals.compliant }}</b> of <b>{{ totals.people }}</b> fully compliant · <b>{{ includedCount }}</b> on the report</span>
        <div class="ccr__modes" role="group" aria-label="Group rows by">
          <button
            type="button"
            class="ccr__mode"
            :class="{ 'ccr__mode--on': mode === 'person' }"
            @click="mode = 'person'"
          >By person</button>
          <button
            type="button"
            class="ccr__mode"
            :class="{ 'ccr__mode--on': mode === 'cert' }"
            @click="mode = 'cert'"
          >By cert</button>
        </div>
        <label v-if="mode === 'person'" class="ccr__toggle">
          <input v-model="issuesOnly" type="checkbox" />
          Issues only
        </label>
        <div class="ccr__actions">
          <button type="button" class="ccr__btn" :disabled="busy" @click="openPdf">
            <Eye :size="14" /> View PDF
          </button>
          <button type="button" class="ccr__btn ccr__btn--primary" :disabled="busy" @click="downloadPdf">
            <FileDown :size="14" /> Download
          </button>
        </div>
      </div>

      <div v-if="!clin.ready.value && !auth.usingDevStub" class="ccr__empty">Loading the board…</div>
      <div v-else-if="(mode === 'person' ? groups : certGroups).length === 0" class="ccr__empty">
        {{ mode === 'cert' || issuesOnly ? 'Nobody has open certification or compliance items.' : 'No tracked personnel.' }}
      </div>

      <!-- By cert: one section per certification, affected people inside -->
      <template v-if="mode === 'cert'">
        <section v-for="g in certGroups" :key="g.title" class="ccr__group">
          <div class="ccr__group-hd">
            <span class="ccr__group-title">{{ g.title }}</span>
            <span class="ccr__group-n">{{ g.rows.length }} open · {{ g.pct }}% compliant</span>
          </div>
          <div class="ccr__scroll">
            <table class="ccr__table">
              <thead>
                <tr>
                  <th class="ccr__th ccr__th--inc" title="Include on the report"></th>
                  <th class="ccr__th">Name</th>
                  <th class="ccr__th">Level</th>
                  <th class="ccr__th">Status</th>
                  <th class="ccr__th">Report note</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in g.rows" :key="r.key" :class="{ 'ccr__row--off': !certEditFor(r).include }">
                  <td class="ccr__inc">
                    <input v-model="certEditFor(r).include" type="checkbox" :aria-label="`Include ${r.name}`" />
                  </td>
                  <td class="ccr__name">{{ r.name }}</td>
                  <td class="ccr__level">{{ r.level }}</td>
                  <td class="ccr__items">{{ r.status }}</td>
                  <td class="ccr__edit">
                    <input v-model="certEditFor(r).note" type="text" class="ccr__input" placeholder="Optional note" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>

      <section v-for="g in (mode === 'person' ? groups : [])" :key="g.title" class="ccr__group">
        <div class="ccr__group-hd">
          <span class="ccr__group-title">{{ g.title }}</span>
          <span class="ccr__group-n">{{ g.rows.length }}</span>
        </div>
        <div class="ccr__scroll">
          <table class="ccr__table">
            <thead>
              <tr>
                <th class="ccr__th ccr__th--inc" title="Include on the report"></th>
                <th class="ccr__th">Name</th>
                <th class="ccr__th">Level</th>
                <th class="ccr__th">Items</th>
                <th class="ccr__th">Report note</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in g.rows" :key="r.userId" :class="{ 'ccr__row--off': !editFor(r).include }">
                <td class="ccr__inc">
                  <input v-model="editFor(r).include" type="checkbox" :aria-label="`Include ${r.name}`" />
                </td>
                <td class="ccr__name">{{ r.name }}</td>
                <td class="ccr__level">{{ r.level || '—' }}</td>
                <td class="ccr__items" :class="{ 'ccr__items--ok': r.items.length === 0 }">
                  <template v-if="r.items.length === 0">Compliant</template>
                  <div v-for="(it, i) in r.items" :key="i">{{ it }}</div>
                </td>
                <td class="ccr__edit">
                  <input v-model="editFor(r).note" type="text" class="ccr__input" placeholder="Optional note" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="ccr__comments">
        <h2 class="ccr__comments-title">Additional notes</h2>
        <p class="ccr__comments-hint">Prints at the end of the report. Dashes become bullets; blank lines separate paragraphs.</p>
        <textarea
          v-model="comments"
          class="ccr__textarea"
          rows="4"
          placeholder="- Example | ACLS renewal class scheduled in-house for January; affected medics are registered."
        ></textarea>
      </section>
    </template>
  </div>
</template>

<style scoped>
.ccr {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .ccr { padding: 24px 32px 80px; }
}
.ccr__denied { color: var(--color-muted); padding: 40px 0; text-align: center; }
.ccr__head { margin-bottom: 14px; }
.ccr__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.ccr__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 680px; }

.ccr__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  border-top: 1px solid var(--color-line-soft);
  border-bottom: 1px solid var(--color-line-soft);
  padding: 10px 0;
}
.ccr__stat { font-size: 13px; color: var(--color-ink-soft); }
.ccr__stat b { color: var(--color-ink); }
.ccr__modes {
  display: inline-flex;
  border: 1px solid var(--color-line);
  border-radius: 2px;
  overflow: hidden;
}
.ccr__mode {
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-ink-soft);
  background: var(--color-surface);
  border: none;
  padding: 6px 12px;
  cursor: pointer;
}
.ccr__mode + .ccr__mode { border-left: 1px solid var(--color-line); }
.ccr__mode--on { background: var(--color-ink); color: var(--color-surface); }
.ccr__toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink-soft);
  cursor: pointer;
}
.ccr__actions { margin-left: auto; display: flex; gap: 8px; flex-wrap: wrap; }
.ccr__btn {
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
.ccr__btn:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.ccr__btn:disabled { opacity: 0.45; cursor: default; }
.ccr__btn--primary { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.ccr__btn--primary:hover:not(:disabled) { color: var(--color-surface); opacity: 0.9; }
.ccr__empty { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13px; }

.ccr__group { margin-top: 26px; }
.ccr__group-hd {
  display: flex;
  align-items: baseline;
  gap: 10px;
  border-bottom: 2px solid var(--color-ink);
  padding-bottom: 6px;
}
.ccr__group-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-ink);
}
.ccr__group-n { font-size: 12px; color: var(--color-muted); }
.ccr__scroll { overflow-x: auto; }
.ccr__table { border-collapse: collapse; width: 100%; min-width: 720px; background: var(--color-surface); }
.ccr__th {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  text-align: left;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--color-line);
}
.ccr__th--inc { width: 30px; }
.ccr__table tbody tr:nth-child(odd) { background: color-mix(in oklab, var(--color-line-soft) 38%, var(--color-surface)); }
.ccr__row--off { opacity: 0.4; }
.ccr__inc { padding: 8px 10px; }
.ccr__name { font-size: 13px; font-weight: 700; color: var(--color-ink); padding: 8px 10px; white-space: nowrap; vertical-align: top; }
.ccr__level { font-size: 12.5px; color: var(--color-muted); padding: 8px 10px; white-space: nowrap; vertical-align: top; }
.ccr__items { font-size: 12.5px; font-weight: 600; color: var(--color-ink); padding: 8px 10px; vertical-align: top; }
.ccr__items--ok { font-weight: 400; color: var(--color-muted); }
.ccr__edit { padding: 5px 6px; vertical-align: top; }
.ccr__input {
  font: inherit;
  font-size: 12.5px;
  color: var(--color-ink);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 2px;
  padding: 5px 8px;
  width: 100%;
  min-width: 140px;
}
.ccr__input:focus { outline: none; border-color: var(--color-ink); }

.ccr__comments { margin-top: 26px; }
.ccr__comments-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-ink);
  border-bottom: 2px solid var(--color-ink);
  padding-bottom: 6px;
}
.ccr__comments-hint { margin: 8px 0; font-size: 12px; color: var(--color-muted); }
.ccr__textarea {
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
.ccr__textarea:focus { outline: none; border-color: var(--color-ink); }
</style>
