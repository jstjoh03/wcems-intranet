<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Paperclip, Upload } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import { usePipeline } from '@/composables/usePipeline'
import { useAuthStore } from '@/stores/auth'
import { supabase } from '@/lib/supabase'
import { allRows } from '@/lib/pagedSelect'
import { freshToken } from '@/lib/freshToken'

/**
 * /clinical/imports — bring certification data in from the systems of
 * record. Upload the raw export; the cert-import edge function parses,
 * matches names, and returns a report. Preview is always a dry run —
 * nothing writes until Apply — and every run lands in cert_import_runs
 * so there is an auditable history of who imported what, when.
 * Moved out of the Action Center panel (2026-12-01): uploads deserve a
 * page with a URL, not a box that expands inside another page.
 */

const auth = useAuthStore()
const isLive = !auth.usingDevStub
const { canEdit, refresh } = usePipeline()

type ImportMode = 'paycom' | 'ems1'

const importFiles = reactive<Record<ImportMode, File | null>>({ paycom: null, ems1: null })
const importBusy = ref(false)
const importError = ref<string | null>(null)
const importReport = ref<{ mode: ImportMode; apply: boolean; data: Record<string, unknown> } | null>(null)

function onImportFile(mode: ImportMode, e: Event) {
  const input = e.target as HTMLInputElement
  importFiles[mode] = input.files?.[0] ?? null
  importReport.value = null
  importError.value = null
}

/* ── Run history (cert_import_runs) ────────────────────────────────── */

interface ImportRun {
  id: string
  mode: ImportMode
  apply: boolean
  fileName: string | null
  rowsCount: number | null
  summary: Record<string, unknown> | null
  createdByName: string | null
  createdAt: string
}

const DEV_RUNS_KEY = 'wcems-dev-import-runs'
const runs = ref<ImportRun[]>([])
const runsReady = ref(false)
const openRunId = ref<string | null>(null)

interface RunRow {
  id: string
  mode: ImportMode
  apply: boolean
  file_name: string | null
  rows_count: number | null
  summary: Record<string, unknown> | null
  created_by_name: string | null
  created_at: string
}

async function loadRuns() {
  if (!isLive) {
    try {
      runs.value = JSON.parse(localStorage.getItem(DEV_RUNS_KEY) ?? '[]') as ImportRun[]
    } catch {
      runs.value = []
    }
    runsReady.value = true
    return
  }
  const { rows } = await allRows<RunRow>((from, to) =>
    supabase
      .from('cert_import_runs')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  )
  runs.value = rows.map((r) => ({
    id: r.id,
    mode: r.mode,
    apply: r.apply,
    fileName: r.file_name,
    rowsCount: r.rows_count,
    summary: r.summary,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
  }))
  runsReady.value = true
}
void loadRuns()

/** Log a finished run. A logging failure never fails the import. */
async function logRun(mode: ImportMode, apply: boolean, fileName: string, data: Record<string, unknown>) {
  const rowsCount = Number(mode === 'paycom' ? data.toImport : data.toUpdate) || 0
  if (!isLive) {
    runs.value = [
      {
        id: crypto.randomUUID(),
        mode,
        apply,
        fileName,
        rowsCount,
        summary: data,
        createdByName: auth.appUser?.fullName ?? null,
        createdAt: new Date().toISOString(),
      },
      ...runs.value,
    ]
    localStorage.setItem(DEV_RUNS_KEY, JSON.stringify(runs.value))
    return
  }
  try {
    const { data: inserted, error } = await supabase
      .from('cert_import_runs')
      .insert({
        mode,
        apply,
        file_name: fileName,
        rows_count: rowsCount,
        summary: data,
        created_by: auth.appUser?.id ?? null,
        created_by_name: auth.appUser?.fullName ?? null,
      })
      .select('*')
      .single()
    if (!error && inserted) {
      const r = inserted as RunRow
      runs.value = [
        {
          id: r.id,
          mode: r.mode,
          apply: r.apply,
          fileName: r.file_name,
          rowsCount: r.rows_count,
          summary: r.summary,
          createdByName: r.created_by_name,
          createdAt: r.created_at,
        },
        ...runs.value,
      ]
    }
  } catch {
    /* history is best-effort — the import itself already succeeded */
  }
}

async function runImport(mode: ImportMode, apply: boolean) {
  const file = importFiles[mode]
  if (!file || importBusy.value) return
  importBusy.value = true
  importError.value = null
  try {
    const base = import.meta.env.VITE_SUPABASE_URL as string
    const send = async (token: string) =>
      fetch(`${base}/functions/v1/cert-import?mode=${mode}&apply=${apply}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: file,
      })
    let res = await send(await freshToken())
    if (res.status === 401) res = await send(await freshToken(true))
    const data = await res.json()
    if (!data.ok) throw new Error(String(data.error ?? 'Import failed'))
    importReport.value = { mode, apply, data }
    await logRun(mode, apply, file.name, data as Record<string, unknown>)
    if (apply) await refresh()
  } catch (e) {
    importError.value = (e as Error).message
  } finally {
    importBusy.value = false
  }
}

/** Flatten a report into readable lines, skipping empty lists. */
function summaryLines(mode: ImportMode, apply: boolean, d: Record<string, unknown>): string[] {
  const out: string[] = []
  if (mode === 'paycom') {
    out.push(`${d.toImport} card completions ${apply ? 'imported' : 'ready to import'}`)
    for (const [k, v] of Object.entries((d.perRequirement as Record<string, number>) ?? {})) {
      out.push(`  · ${k}: ${v}`)
    }
  } else {
    out.push(`${d.toUpdate} jurisprudence/BBP dates ${apply ? 'written' : 'ready to write'}`)
  }
  const lists: [string, string[]][] = [
    ['Unmatched people', (d.unmatchedPeople as string[]) ?? []],
    ['Skipped cert types (no mapping — not imported)', (d.skippedCertTypes as string[]) ?? []],
    ['Rows without dates (not completions — skipped)', (d.missingStart as string[]) ?? []],
    ['DSHS — verify manually', (d.dshsManualVerify as string[]) ?? []],
    ['DSHS mismatches', (d.dshsMismatch as string[]) ?? []],
    apply
      ? ['DSHS renewals applied (HR roster List + pipeline)', (d.dshsRenewed as string[]) ?? []]
      : ['DSHS renewals found (applied on import, List + pipeline)', (d.dshsRenewals as string[]) ?? []],
    ['ALERRT still outstanding (company-wide, due Dec 20, annual)', (d.alerrtOutstanding as string[]) ?? []],
    ['No certs entered in Paycom (active paid staff)', (d.noPaycomCerts as string[]) ?? []],
  ]
  for (const [label, items] of lists) {
    if (items.length) {
      out.push(`${label}:`)
      for (const it of items) out.push(`  · ${it}`)
    }
  }
  return out
}

const reportLines = computed<string[]>(() => {
  const r = importReport.value
  if (!r) return []
  return summaryLines(r.mode, r.apply, r.data)
})

const MODE_LABEL: Record<ImportMode, string> = {
  paycom: 'Paycom certifications',
  ems1: 'EMS1 jurisprudence / BBP',
}

const lastApplied = computed<Record<ImportMode, string | null>>(() => {
  const find = (m: ImportMode) => runs.value.find((r) => r.mode === m && r.apply)?.createdAt ?? null
  return { paycom: find('paycom'), ems1: find('ems1') }
})

function fmtRunDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
</script>

<template>
  <div class="imp">
    <ClinicalNav :crumbs="[{ label: 'Action Center', to: '/clinical/action-center' }, 'Imports']" />

    <div v-if="!canEdit" class="imp__gate">Imports are for clinical editors.</div>
    <template v-else>
      <header class="imp__head">
        <div>
          <h1 class="display imp__title">Data imports</h1>
          <div class="imp__sub">
            Bring certification data in from the systems of record. Preview is always a dry run —
            nothing writes until you apply, and real dates are never overwritten with older ones.
          </div>
        </div>
      </header>

      <div class="imp__cards">
        <section class="imp__card">
          <div class="imp__card-head">
            <strong>Paycom certifications</strong>
            <span v-if="lastApplied.paycom" class="imp__chip imp__chip--ok">Last applied {{ fmtRunDate(lastApplied.paycom) }}</span>
          </div>
          <p class="imp__card-copy">Card classes → completions. Expirations snap to end of month; DSHS rows are compared, never written.</p>
          <label class="imp__file">
            <input type="file" accept=".xlsx" class="imp__input" @change="onImportFile('paycom', $event)" />
            <span class="btn imp__pick"><Paperclip :size="13" :stroke-width="2" /> Choose file…</span>
            <span class="imp__name" :class="{ 'imp__name--set': importFiles.paycom }">
              {{ importFiles.paycom?.name ?? 'no file selected' }}
            </span>
          </label>
          <div class="imp__btns">
            <button type="button" class="btn" :disabled="!importFiles.paycom || importBusy" @click="runImport('paycom', false)">Preview</button>
            <button type="button" class="btn btn--primary" :disabled="!importFiles.paycom || importBusy" @click="runImport('paycom', true)">Apply import</button>
            <span class="imp__dryrun">dry run first, always</span>
          </div>
        </section>

        <section class="imp__card">
          <div class="imp__card-head">
            <strong>EMS1 jurisprudence / BBP</strong>
            <span v-if="lastApplied.ems1" class="imp__chip imp__chip--warn">Last applied {{ fmtRunDate(lastApplied.ems1) }}</span>
          </div>
          <p class="imp__card-copy">Passed courses → jurisprudence and bloodborne-pathogen dates. Takes the site's CSV download or .xlsx.</p>
          <label class="imp__file">
            <input type="file" accept=".xlsx,.csv" class="imp__input" @change="onImportFile('ems1', $event)" />
            <span class="btn imp__pick"><Paperclip :size="13" :stroke-width="2" /> Choose file…</span>
            <span class="imp__name" :class="{ 'imp__name--set': importFiles.ems1 }">
              {{ importFiles.ems1?.name ?? 'no file selected' }}
            </span>
          </label>
          <div class="imp__btns">
            <button type="button" class="btn" :disabled="!importFiles.ems1 || importBusy" @click="runImport('ems1', false)">Preview</button>
            <button type="button" class="btn btn--primary" :disabled="!importFiles.ems1 || importBusy" @click="runImport('ems1', true)">Apply import</button>
            <span class="imp__dryrun">buttons enable once a file lands</span>
          </div>
        </section>
      </div>

      <div v-if="importBusy" class="imp__status">Working…</div>
      <div v-if="importError" class="imp__error">{{ importError }}</div>
      <pre v-if="reportLines.length" class="imp__report">{{ reportLines.join('\n') }}</pre>

      <!-- History -->
      <section class="imp__hist">
        <h4 class="imp__hist-title"><Upload :size="12" :stroke-width="2" /> Import history</h4>
        <p v-if="runsReady && runs.length === 0" class="imp__hist-empty">
          No imports logged yet — history starts with the first run from this page.
        </p>
        <div v-else class="imp__table">
          <div class="imp__hrow imp__hrow--head">
            <span>Date</span><span>Source</span><span>Mode</span><span>Rows</span><span>By</span><span></span>
          </div>
          <template v-for="r in runs" :key="r.id">
            <div class="imp__hrow">
              <span class="imp__mono">{{ fmtRunDate(r.createdAt) }}</span>
              <span>{{ MODE_LABEL[r.mode] }}<span v-if="r.fileName" class="imp__fname"> · {{ r.fileName }}</span></span>
              <span :class="r.apply ? 'imp__apply' : 'imp__preview'">{{ r.apply ? 'Apply' : 'Preview' }}</span>
              <span class="imp__mono">{{ r.rowsCount ?? '—' }}</span>
              <span>{{ r.createdByName ?? '—' }}</span>
              <button type="button" class="imp__view" @click="openRunId = openRunId === r.id ? null : r.id">
                {{ openRunId === r.id ? 'Hide report' : 'View report' }}
              </button>
            </div>
            <pre v-if="openRunId === r.id && r.summary" class="imp__report imp__report--row">{{ summaryLines(r.mode, r.apply, r.summary).join('\n') }}</pre>
          </template>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.imp {
  max-width: 1060px;
  margin: 0 auto;
  padding: 0 18px 60px;
}
.imp__gate {
  padding: 40px 0;
  text-align: center;
  color: var(--color-muted);
  font-size: 13px;
}
.imp__head {
  margin: 18px 0 16px;
}
.imp__title {
  font-size: 26px;
  color: var(--color-brand-800);
  margin: 0;
}
.imp__sub {
  font-size: 12.5px;
  color: var(--color-muted);
  margin-top: 3px;
  max-width: 70ch;
}
.imp__cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 14px;
}
.imp__card {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 12px;
  box-shadow: var(--shadow-sm);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.imp__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.imp__card-head strong {
  font-size: 13.5px;
  color: var(--color-ink);
}
.imp__chip {
  font-size: 10.5px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 8px;
  white-space: nowrap;
}
.imp__chip--ok {
  background: var(--color-success-50);
  color: var(--color-success-500);
}
.imp__chip--warn {
  background: var(--color-warning-50);
  color: oklch(0.55 0.13 60);
}
.imp__card-copy {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--color-muted);
  margin: 0;
}
.imp__file {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  border: 1px dashed var(--color-line);
  border-radius: 8px;
  padding: 9px 11px;
  background: var(--color-surface-soft);
}
.imp__input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.imp__pick {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  pointer-events: none; /* the label handles the click */
  flex-shrink: 0;
}
.imp__file:hover .imp__pick {
  border-color: var(--color-brand-600);
}
.imp__file:focus-within .imp__pick {
  outline: 2px solid var(--color-brand-600);
  outline-offset: 1px;
}
.imp__name {
  font-size: 11.5px;
  color: var(--color-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.imp__name--set {
  color: var(--color-ink);
  font-weight: 600;
}
.imp__btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
.imp__btns .btn--primary {
  background: var(--color-brand-800);
  color: white;
  border-color: var(--color-brand-800);
}
.imp__dryrun {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-muted-soft);
}
.imp__status {
  font-size: 12px;
  color: var(--color-muted);
  margin-top: 12px;
}
.imp__error {
  font-size: 12px;
  color: oklch(0.5 0.16 30);
  margin-top: 12px;
}
.imp__report {
  margin: 12px 0 0;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.55;
  color: var(--color-ink-soft);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 8px;
  padding: 10px 12px;
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
}
.imp__report--row {
  margin: 0;
  border-radius: 0;
  border-left: none;
  border-right: none;
  background: var(--color-surface-soft);
}
.imp__hist {
  margin-top: 24px;
}
.imp__hist-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-bottom: 6px;
}
.imp__hist-empty {
  font-size: 12px;
  color: var(--color-muted);
}
.imp__table {
  border: 1px solid var(--color-line-soft);
  border-radius: 10px;
  overflow: hidden;
  background: var(--color-surface);
}
.imp__hrow {
  display: grid;
  grid-template-columns: 96px 1.4fr 70px 54px 1fr auto;
  gap: 12px;
  align-items: center;
  padding: 8px 14px;
  border-top: 1px solid var(--color-line-soft);
  font-size: 12px;
}
.imp__hrow:first-child {
  border-top: none;
}
.imp__hrow--head {
  background: var(--color-surface-soft);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
}
.imp__mono {
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.imp__fname {
  color: var(--color-muted-soft);
  font-size: 11px;
}
.imp__apply {
  font-weight: 700;
  color: var(--color-brand-700);
}
.imp__preview {
  color: var(--color-muted);
}
.imp__view {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-brand-600);
  background: none;
  border: none;
  cursor: pointer;
  justify-self: end;
}
.imp__view:hover {
  text-decoration: underline;
}
@media (max-width: 680px) {
  .imp__hrow {
    grid-template-columns: 80px 1fr 60px auto;
  }
  .imp__hrow > :nth-child(4),
  .imp__hrow > :nth-child(5) {
    display: none;
  }
}
</style>
