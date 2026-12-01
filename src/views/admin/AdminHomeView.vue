<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { Search, ArrowUpRight } from 'lucide-vue-next'
import { ADMIN_GROUPS, ADMIN_ENTRIES } from '@/constants/adminRegistry'
import { useAuthStore } from '@/stores/auth'
import { supabase } from '@/lib/supabase'

/**
 * /admin — the Admin Console overview: jump-to-any-setting search over
 * the registry, a few live tiles (only what the database actually
 * answers — no invented health statuses), the domain cards, and
 * recently used surfaces. The rail beside it comes from AdminShellView.
 */

const router = useRouter()
const auth = useAuthStore()
const isLive = !auth.usingDevStub

/* ── Search ────────────────────────────────────────────────────────── */
const q = ref('')
const matches = computed(() => {
  const query = q.value.trim().toLowerCase()
  if (!query) return []
  return ADMIN_ENTRIES.filter((e) =>
    [e.label, e.keywords ?? '', e.group, e.hint ?? ''].some((f) => f.toLowerCase().includes(query)),
  ).slice(0, 8)
})
function openFirst() {
  const m = matches.value[0]
  if (!m) return
  if (m.url) window.open(m.url, '_blank', 'noopener')
  else if (m.to) router.push(m.to)
}

/* ── Automation heartbeats (automation_status, written by the edge
      functions each cron run). A row that stops refreshing means the
      pg_cron job stalled — that's the warning state. ───────────────── */
interface AutoStatus {
  key: string
  ok: boolean
  detail: string | null
  lastRunAt: string
}
const AUTOMATIONS: Array<{ key: string; label: string }> = [
  { key: 'excel-to-list', label: 'Roster workbook → List' },
  { key: 'm365-lifecycle', label: 'M365 lifecycle' },
  { key: 'roster-sync', label: 'List → app accounts' },
]
/* All three run every ~5 minutes; quiet for 20+ means stalled. */
const STALE_MS = 20 * 60_000
const autoRows = ref<Map<string, AutoStatus> | null>(null)

function autoState(s: AutoStatus | undefined): 'ok' | 'warn' | 'bad' | 'none' {
  if (!s) return 'none'
  if (!s.ok) return 'bad'
  if (Date.now() - new Date(s.lastRunAt).getTime() > STALE_MS) return 'warn'
  return 'ok'
}
function agoLabel(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

/* ── Live tiles — best-effort, hidden when a query has no answer ───── */
const activeEmployees = ref<number | null>(null)
const qotwQueued = ref<number | null>(null)
const lastImport = ref<{ mode: string; at: string } | null>(null)

onMounted(async () => {
  if (!isLive) {
    activeEmployees.value = 6
    qotwQueued.value = 2
    lastImport.value = { mode: 'paycom', at: new Date().toISOString() }
    autoRows.value = new Map([
      ['excel-to-list', { key: 'excel-to-list', ok: true, detail: '74 on the Active sheet · 2 updated · 0 created · 0 auto-separated', lastRunAt: new Date(Date.now() - 4 * 60_000).toISOString() }],
      ['m365-lifecycle', { key: 'm365-lifecycle', ok: true, detail: 'nothing pending · 1 separation hold active', lastRunAt: new Date(Date.now() - 3 * 60_000).toISOString() }],
      ['roster-sync', { key: 'roster-sync', ok: true, detail: '74 on the List · 0 updated · 0 created · 0 deactivated', lastRunAt: new Date(Date.now() - 42 * 60_000).toISOString() }],
    ])
    return
  }
  try {
    const { data, error } = await supabase.from('automation_status').select('*')
    if (!error && data) {
      autoRows.value = new Map(
        (data as Array<{ key: string; ok: boolean; detail: string | null; last_run_at: string }>).map(
          (r) => [r.key, { key: r.key, ok: r.ok, detail: r.detail, lastRunAt: r.last_run_at }],
        ),
      )
    }
  } catch {
    /* strip stays hidden until the table exists / functions report */
  }
  try {
    const { count } = await supabase
      .from('app_users')
      .select('id', { count: 'exact', head: true })
      .eq('active', true)
    if (typeof count === 'number') activeEmployees.value = count
  } catch {
    /* tile stays hidden */
  }
  try {
    const { count } = await supabase
      .from('qotw_questions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'queued')
    if (typeof count === 'number') qotwQueued.value = count
  } catch {
    /* tile stays hidden */
  }
  try {
    const { data } = await supabase
      .from('cert_import_runs')
      .select('mode, created_at')
      .eq('apply', true)
      .order('created_at', { ascending: false })
      .limit(1)
    if (data?.[0]) lastImport.value = { mode: data[0].mode as string, at: data[0].created_at as string }
  } catch {
    /* pipeline-editor gated — hidden for admins without the grant */
  }
})

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

/* ── Recently used ─────────────────────────────────────────────────── */
const RECENT_KEY = 'wcems-admin-recent'
const recent = ref<Array<{ label: string; to: string }>>([])
onMounted(() => {
  try {
    const paths = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]
    recent.value = paths
      .map((p) => ADMIN_ENTRIES.find((e) => e.to === p))
      .filter((e): e is (typeof ADMIN_ENTRIES)[number] => !!e)
      .map((e) => ({ label: e.label, to: e.to! }))
  } catch {
    recent.value = []
  }
})
</script>

<template>
  <div class="ah">
    <header class="ah__head">
      <h1 class="display ah__title">Admin Console</h1>
      <p class="ah__sub">
        Every setup and management screen for the whole intranet, in one place:
        <span class="ah__route">/admin</span>
      </p>
    </header>

    <!-- Jump to any setting -->
    <div class="ah__searchwrap">
      <label class="ah__search">
        <Search :size="15" :stroke-width="2" class="ah__search-icon" />
        <input
          v-model="q"
          type="text"
          placeholder="Jump to any setting — try “door codes”, “QOTW”, “badge”…"
          aria-label="Search admin settings"
          @keydown.enter="openFirst"
        />
      </label>
      <div v-if="matches.length" class="ah__results">
        <template v-for="m in matches" :key="m.label">
          <a v-if="m.url" :href="m.url" target="_blank" rel="noopener" class="ah__result">
            <component :is="m.icon" :size="14" :stroke-width="2" class="ah__result-icon" />
            <span class="ah__result-label">{{ m.label }}</span>
            <span class="ah__result-group">{{ m.group }}</span>
            <ArrowUpRight :size="12" :stroke-width="2" class="ah__result-ext" />
          </a>
          <RouterLink v-else :to="m.to!" class="ah__result">
            <component :is="m.icon" :size="14" :stroke-width="2" class="ah__result-icon" />
            <span class="ah__result-label">{{ m.label }}</span>
            <span class="ah__result-group">{{ m.group }}</span>
            <ArrowUpRight v-if="m.external" :size="12" :stroke-width="2" class="ah__result-ext" />
          </RouterLink>
        </template>
      </div>
      <div v-else-if="q.trim()" class="ah__noresult">Nothing matches “{{ q }}”.</div>
    </div>

    <!-- Automation health: heartbeats the edge functions write each run -->
    <div v-if="autoRows && autoRows.size" class="ah__auto">
      <div v-for="a in AUTOMATIONS" :key="a.key" class="ah__auto-tile" :title="autoRows.get(a.key)?.detail ?? undefined">
        <span class="ah__tile-label">{{ a.label }}</span>
        <span class="ah__auto-line">
          <span class="ah__auto-dot" :class="`ah__auto-dot--${autoState(autoRows.get(a.key))}`" aria-hidden="true"></span>
          <template v-if="autoRows.get(a.key)">
            <strong>{{ autoState(autoRows.get(a.key)) === 'bad' ? 'Failing' : autoState(autoRows.get(a.key)) === 'warn' ? 'Stalled?' : 'Healthy' }}</strong>
            <span class="ah__auto-ago">{{ agoLabel(autoRows.get(a.key)!.lastRunAt) }}</span>
          </template>
          <template v-else><strong>No report yet</strong></template>
        </span>
        <span v-if="autoRows.get(a.key)?.detail" class="ah__auto-detail">{{ autoRows.get(a.key)!.detail }}</span>
      </div>
    </div>

    <!-- Live tiles -->
    <div v-if="activeEmployees !== null || qotwQueued !== null || lastImport" class="ah__tiles">
      <RouterLink v-if="activeEmployees !== null" to="/admin/employees" class="ah__tile">
        <span class="ah__tile-label">Active employees</span>
        <span class="ah__tile-value">{{ activeEmployees }}</span>
      </RouterLink>
      <RouterLink v-if="qotwQueued !== null" to="/admin/qotw" class="ah__tile">
        <span class="ah__tile-label">QOTW queue</span>
        <span class="ah__tile-value">{{ qotwQueued }} <small>queued · publishes Mon 07:00</small></span>
      </RouterLink>
      <RouterLink v-if="lastImport" to="/clinical/imports" class="ah__tile">
        <span class="ah__tile-label">Last cert import</span>
        <span class="ah__tile-value">{{ lastImport.mode === 'paycom' ? 'Paycom' : 'EMS1' }} <small>applied {{ fmtDate(lastImport.at) }}</small></span>
      </RouterLink>
    </div>

    <!-- Recently used -->
    <div v-if="recent.length" class="ah__recent">
      <span class="ah__recent-label">Recently used</span>
      <RouterLink v-for="r in recent" :key="r.to" :to="r.to" class="ah__recent-chip">{{ r.label }}</RouterLink>
    </div>

    <!-- Domain cards -->
    <div class="ah__cards">
      <section v-for="g in ADMIN_GROUPS" :key="g.key" class="ah__card">
        <h3 class="ah__card-title">{{ g.title }}</h3>
        <template v-for="e in g.entries" :key="e.label">
          <a v-if="e.url" :href="e.url" target="_blank" rel="noopener" class="ah__card-link">
            <component :is="e.icon" :size="13" :stroke-width="2" class="ah__card-icon" />
            <span class="ah__card-label">{{ e.label }}</span>
            <ArrowUpRight :size="11" :stroke-width="2" class="ah__card-ext" />
          </a>
          <RouterLink v-else :to="e.to!" class="ah__card-link">
            <component :is="e.icon" :size="13" :stroke-width="2" class="ah__card-icon" />
            <span class="ah__card-label">{{ e.label }}</span>
            <ArrowUpRight v-if="e.external" :size="11" :stroke-width="2" class="ah__card-ext" />
          </RouterLink>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ah {
  max-width: 880px;
  padding: 22px 26px 0;
}
.ah__title {
  font-size: 27px;
  color: var(--color-brand-800);
  margin: 0;
}
.ah__sub {
  font-size: 12.5px;
  color: var(--color-muted);
  margin: 4px 0 0;
}
.ah__route {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-ink-soft);
}
.ah__searchwrap {
  margin-top: 18px;
  max-width: 560px;
}
.ah__search {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 10px;
  padding: 10px 14px;
  box-shadow: var(--shadow-sm);
}
.ah__search:focus-within {
  border-color: var(--color-brand-500);
}
.ah__search-icon {
  color: var(--color-muted);
  flex-shrink: 0;
}
.ah__search input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--color-ink);
}
.ah__results {
  margin-top: 6px;
  border: 1px solid var(--color-line-soft);
  border-radius: 10px;
  overflow: hidden;
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}
.ah__result {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 13px;
  font-size: 12.5px;
  color: var(--color-ink);
  text-decoration: none;
  border-top: 1px solid var(--color-line-soft);
}
.ah__result:first-child {
  border-top: none;
}
.ah__result:hover {
  background: var(--color-surface-soft);
}
.ah__result-icon {
  color: var(--color-brand-600);
  flex-shrink: 0;
}
.ah__result-label {
  font-weight: 600;
}
.ah__result-group {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--color-muted-soft);
}
.ah__result-ext {
  color: var(--color-muted-soft);
}
.ah__noresult {
  margin-top: 6px;
  font-size: 12px;
  color: var(--color-muted);
  padding: 2px 4px;
}
.ah__auto {
  margin-top: 18px;
  border: 1px solid var(--color-line);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
  background: var(--color-line);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 1px;
  max-width: 820px;
}
.ah__auto-tile {
  background: var(--color-surface);
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.ah__auto-line {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  color: var(--color-ink);
}
.ah__auto-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.ah__auto-dot--ok { background: var(--color-success-500); }
.ah__auto-dot--warn { background: oklch(0.68 0.14 75); }
.ah__auto-dot--bad { background: var(--color-danger-500); }
.ah__auto-dot--none { background: var(--color-muted-soft); }
.ah__auto-ago {
  font-size: 11px;
  color: var(--color-muted);
}
.ah__auto-detail {
  font-size: 11px;
  color: var(--color-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ah__tiles {
  margin-top: 18px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  max-width: 680px;
}
.ah__tile {
  display: flex;
  flex-direction: column;
  gap: 3px;
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 10px;
  box-shadow: var(--shadow-sm);
  padding: 11px 14px;
  text-decoration: none;
  color: inherit;
}
.ah__tile:hover {
  border-color: var(--color-brand-400);
}
.ah__tile-label {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
}
.ah__tile-value {
  font-size: 15px;
  font-weight: 700;
  color: var(--color-ink);
}
.ah__tile-value small {
  font-size: 11px;
  font-weight: 500;
  color: var(--color-muted);
}
.ah__recent {
  margin-top: 16px;
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.ah__recent-label {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-right: 2px;
}
.ah__recent-chip {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-ink-soft);
  border: 1px solid var(--color-line);
  border-radius: 8px;
  padding: 3px 10px;
  background: var(--color-surface);
  text-decoration: none;
}
.ah__recent-chip:hover {
  border-color: var(--color-brand-400);
  color: var(--color-brand-700);
}
.ah__cards {
  margin-top: 20px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}
.ah__card {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 12px;
  box-shadow: var(--shadow-sm);
  padding: 13px 15px;
}
.ah__card-title {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-brand-600);
  margin: 0 0 4px;
}
.ah__card-title::after {
  content: '';
  display: block;
  width: 22px;
  height: 2px;
  background: var(--color-accent-500);
  margin-top: 4px;
}
.ah__card-link {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  font-size: 12.5px;
  color: var(--color-ink-soft);
  text-decoration: none;
  border-top: 1px solid var(--color-line-soft);
}
.ah__card-link:first-of-type {
  border-top: none;
}
.ah__card-link:hover {
  color: var(--color-brand-700);
}
.ah__card-icon {
  color: var(--color-brand-600);
  flex-shrink: 0;
}
.ah__card-label {
  flex: 1;
  min-width: 0;
}
.ah__card-ext {
  color: var(--color-muted-soft);
}
@media (max-width: 900px) {
  .ah {
    padding: 18px 16px 0;
  }
}
</style>
