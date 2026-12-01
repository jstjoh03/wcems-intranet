<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { Check, Clock, X, Upload, FileText } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import { useClinical } from '@/composables/useClinical'
import { usePipeline } from '@/composables/usePipeline'
import { useActionQueue, fmtWhen } from '@/composables/useActionQueue'
import { useActionDismissals, type DismissReason, type ActionDismissal } from '@/composables/useActionDismissals'
import type { ActionItem } from '@/composables/useActionQueue'
import { generateComplianceReportPdf } from '@/lib/complianceReportPdf'
import { freshToken } from '@/lib/freshToken'
import type { RequirementCycle } from '@/types'

/**
 * /clinical/action-center — the CDO's work queue as its own page.
 * Everything that needs scheduling, reassigning or follow-up, computed
 * live from the pipeline, with per-row dismissals: Handled and Not
 * applicable persist (who/when) and auto-reopen when the record
 * changes; Snooze hides an item for 30 days. Also hosts the compliance
 * report + employee notifications and the requirement-catalog manager.
 * Report imports moved to /clinical/imports.
 */

const router = useRouter()
const { clinicalPeople } = useClinical()
const { canEdit, requirements, addRequirement, setRequirementActive, updateRequirement } = usePipeline()
const { groups, openKeys, totalCount, suppressedCount } = useActionQueue(clinicalPeople)
const dismissals = useActionDismissals()

/* ── Filter chips ──────────────────────────────────────────────────── */
const filterKey = ref<string>('all')
const chips = computed(() => [
  { key: 'all', label: 'All', n: totalCount.value },
  ...groups.value.map((g) => ({ key: g.key, label: g.title, n: g.items.length })),
])
const shownGroups = computed(() =>
  filterKey.value === 'all' ? groups.value : groups.value.filter((g) => g.key === filterKey.value),
)

const expandedGroups = reactive<Record<string, boolean>>({})
const VISIBLE = 10

function openPerson(item: ActionItem) {
  router.push(`/clinical/people/${item.person.userId}`)
}

/* ── Dismissals + undo toast ───────────────────────────────────────── */
const REASON_LABEL: Record<DismissReason, string> = {
  handled: 'Marked handled',
  na: 'Marked not applicable',
  snooze: 'Snoozed 30 days',
}
const toast = ref<{ text: string; id: string } | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | null = null
const dismissErr = ref<string | null>(null)

async function dismissItem(item: ActionItem, reason: DismissReason) {
  dismissErr.value = null
  try {
    const row = await dismissals.dismiss({
      userId: item.person.userId,
      personName: item.person.fullName,
      item: item.item,
      dueOn: item.when,
      reason,
    })
    if (toastTimer) clearTimeout(toastTimer)
    toast.value = { text: `${REASON_LABEL[reason]} — ${item.person.fullName} · ${item.item}`, id: row.id }
    toastTimer = setTimeout(() => (toast.value = null), 5000)
  } catch (e) {
    dismissErr.value = (e as Error).message
  }
}

async function undoToast() {
  if (!toast.value) return
  const id = toast.value.id
  toast.value = null
  if (toastTimer) clearTimeout(toastTimer)
  try {
    await dismissals.reopen(id)
  } catch (e) {
    dismissErr.value = (e as Error).message
  }
}

/* ── Handled list (last 30 days) ───────────────────────────────────── */
const showHandled = ref(false)
const recentDismissals = computed(() => {
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString()
  return dismissals.rows.value.filter((d) => d.createdAt >= cutoff)
})
function dismissalState(d: ActionDismissal): string {
  const key = `${d.userId}|${d.item}|${d.dueOn ?? ''}`
  if (d.reason === 'snooze') {
    const today = new Date().toISOString().slice(0, 10)
    if (!d.until || d.until < today) return 'snooze lapsed'
    return openKeys.value.has(key) ? `snoozed until ${fmtWhen(d.until)}` : 'resolved — record changed'
  }
  return openKeys.value.has(key) ? 'suppressed' : 'resolved — record changed'
}
async function reopenDismissal(id: string) {
  dismissErr.value = null
  try {
    await dismissals.reopen(id)
  } catch (e) {
    dismissErr.value = (e as Error).message
  }
}

/* ── Requirement catalog manager (moved with the page) ─────────────── */
const showManage = ref(false)
const newReq = reactive({ name: '', cycle: 'annual' as RequirementCycle, busy: false })

async function submitRequirement() {
  if (!newReq.name.trim()) return
  newReq.busy = true
  try {
    await addRequirement(newReq.name.trim(), newReq.cycle)
    newReq.name = ''
  } finally {
    newReq.busy = false
  }
}

/* Inline editor for one catalog row. Level scoping: an empty set means
   the item applies to everyone — but only people with a completion on
   file get nagged (per-cycle items with levels are the exception: the
   license window flags them even with nothing on file). */
const LEVEL_OPTIONS = ['EMT-B', 'ADV EMT', 'EMT-P', 'LP']
const editReq = reactive({
  id: null as string | null,
  name: '',
  cycle: 'annual' as RequirementCycle,
  levels: [] as string[],
  sort: 100,
  notes: '',
  initialDue: '',
  busy: false,
  error: null as string | null,
})

function startEditReq(req: { id: string; name: string; cycle: RequirementCycle; requiredLevels: string[]; sort: number; notes: string | null; initialDueAt: string | null }) {
  editReq.id = req.id
  editReq.name = req.name
  editReq.cycle = req.cycle
  editReq.levels = [...req.requiredLevels]
  editReq.sort = req.sort
  editReq.notes = req.notes ?? ''
  editReq.initialDue = req.initialDueAt ?? ''
  editReq.error = null
}

function toggleEditLevel(level: string) {
  const next = new Set(editReq.levels)
  if (next.has(level)) next.delete(level)
  else next.add(level)
  editReq.levels = LEVEL_OPTIONS.filter((l) => next.has(l))
}

async function saveEditReq() {
  if (!editReq.id || !editReq.name.trim()) return
  editReq.busy = true
  editReq.error = null
  try {
    await updateRequirement(editReq.id, {
      name: editReq.name.trim(),
      cycle: editReq.cycle,
      requiredLevels: [...editReq.levels],
      sort: Number.isFinite(editReq.sort) ? editReq.sort : 100,
      notes: editReq.notes.trim() || null,
      initialDueAt: editReq.initialDue || null,
    })
    editReq.id = null
  } catch (e) {
    editReq.error = (e as Error).message
  } finally {
    editReq.busy = false
  }
}

/* ── Compliance report + employee notifications ────────────────────
   The report prints the queues on letterhead; the email flow sends
   each affected person ONE email listing their own items, from
   education@wallercountyems.com via the cert-notify edge function
   (addresses resolved server-side from app_users). */

const showNotify = ref(false)
const REPORT_KEYS = ['lms', 'missing', 'cards', 'lic']
const EMAIL_KEYS = ['missing', 'cards', 'lic']

const reportBusy = ref(false)
async function complianceReport(mode: 'view' | 'download') {
  if (reportBusy.value) return
  reportBusy.value = true
  try {
    const secs = groups.value
      .filter((g) => REPORT_KEYS.includes(g.key))
      .map((g) => ({
        title: g.title,
        hint: g.hint,
        rows: g.items.map((i) => ({
          name: i.person.fullName,
          item: i.item,
          status: i.status,
          when: i.when,
        })),
      }))
    const doc = await generateComplianceReportPdf(secs)
    if (mode === 'view') window.open(doc.output('bloburl'), '_blank', 'noopener')
    else doc.save(`WCEMS_Compliance_Report_${new Date().toISOString().slice(0, 10)}.pdf`)
  } finally {
    reportBusy.value = false
  }
}

interface NotifyRecipient {
  userId: string
  name: string
  items: Array<{ item: string; status: string; when: string | null }>
}
const emailRecipients = computed<NotifyRecipient[]>(() => {
  const map = new Map<string, NotifyRecipient>()
  for (const g of groups.value.filter((g) => EMAIL_KEYS.includes(g.key))) {
    for (const it of g.items) {
      let e = map.get(it.person.userId)
      if (!e) {
        e = { userId: it.person.userId, name: it.person.fullName, items: [] }
        map.set(it.person.userId, e)
      }
      e.items.push({ item: it.item, status: it.status, when: it.when })
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
})

const notifyBusy = ref(false)
const notifyError = ref<string | null>(null)
const notifyLines = ref<string[]>([])

async function callNotify(extra: Record<string, unknown>) {
  if (notifyBusy.value || emailRecipients.value.length === 0) return
  notifyBusy.value = true
  notifyError.value = null
  try {
    const token = await freshToken()
    const base = import.meta.env.VITE_SUPABASE_URL as string
    const res = await fetch(`${base}/functions/v1/cert-notify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...extra,
        people: emailRecipients.value.map((r) => ({ userId: r.userId, items: r.items })),
      }),
    })
    const data = await res.json()
    if (!data.ok) throw new Error(String(data.error ?? 'Send failed'))
    const out: string[] = []
    if (data.dryRun) {
      out.push(`${data.recipients.length} recipients resolved (nothing sent) — from ${data.sender}`)
      for (const r of data.recipients as Array<{ name: string; email: string; itemCount: number }>) {
        out.push(`  · ${r.name} <${r.email}> — ${r.itemCount} item${r.itemCount === 1 ? '' : 's'}`)
      }
    } else {
      out.push(`${data.sentCount} email${data.sentCount === 1 ? '' : 's'} sent${data.test ? ' to YOUR inbox (test mode)' : ''} — from ${data.sender}`)
      for (const f of (data.failed ?? []) as Array<{ name: string; error: string }>) {
        out.push(`  FAILED · ${f.name}: ${f.error}`)
      }
    }
    for (const sk of (data.skipped ?? []) as Array<{ name: string | null; reason: string }>) {
      out.push(`  skipped · ${sk.name ?? 'unknown'} — ${sk.reason}`)
    }
    notifyLines.value = out
  } catch (e) {
    notifyError.value = (e as Error).message
  } finally {
    notifyBusy.value = false
  }
}

function previewRecipients() {
  void callNotify({ dryRun: true })
}
function sendTest() {
  const n = emailRecipients.value.length
  if (!confirm(`Send ${n} TEST email${n === 1 ? '' : 's'} to YOUR OWN inbox (one per affected employee, none to them)?`)) return
  void callNotify({ test: true })
}
function sendAll() {
  const n = emailRecipients.value.length
  if (!confirm(`Email ${n} employee${n === 1 ? '' : 's'} from education@wallercountyems.com, each listing their own outstanding items?`)) return
  void callNotify({})
}
</script>

<template>
  <div class="acp">
    <ClinicalNav :crumbs="['Action Center']" />

    <div v-if="!canEdit" class="acp__gate">The Action Center is for clinical editors.</div>
    <template v-else>
      <header class="acp__head">
        <div>
          <h1 class="display acp__title">Action Center</h1>
          <div class="acp__sub">
            {{ totalCount }} open<template v-if="suppressedCount"> · {{ suppressedCount }} handled or snoozed</template>
            · dismissed items reopen on their own when the record changes
          </div>
        </div>
        <div class="acp__actions">
          <button type="button" class="acp__linkbtn" :disabled="reportBusy" @click="complianceReport('view')">
            <FileText :size="13" :stroke-width="2" /> Compliance report
          </button>
          <button type="button" class="acp__linkbtn" @click="showNotify = !showNotify">
            {{ showNotify ? 'Close notifications' : 'Notify employees…' }}
          </button>
          <button type="button" class="acp__linkbtn" @click="showManage = !showManage">
            {{ showManage ? 'Close tracked items' : 'Manage tracked items' }}
          </button>
          <RouterLink to="/clinical/imports" class="acp__linkbtn">
            <Upload :size="13" :stroke-width="2" /> Imports
          </RouterLink>
        </div>
      </header>

      <!-- Requirement catalog manager -->
      <div v-if="showManage" class="acp__panel">
        <template v-for="req in requirements" :key="req.id">
          <div class="acp__cat-row" :class="{ 'acp__cat-row--off': !req.active }">
            <span class="acp__cat-name">{{ req.name }}</span>
            <span class="acp__cat-cycle">
              {{ { annual: 'annual', per_cert_cycle: 'per cycle', certification: 'card', one_time: 'one-time' }[req.cycle] }}<template v-if="req.requiredLevels.length"> · {{ req.requiredLevels.join(', ') }}</template><template v-if="req.initialDueAt"> · first due {{ new Date(`${req.initialDueAt}T00:00:00`).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit' }) }}</template>
            </span>
            <button type="button" class="acp__cat-toggle" @click="editReq.id === req.id ? (editReq.id = null) : startEditReq(req)">
              {{ editReq.id === req.id ? 'Close' : 'Edit' }}
            </button>
            <button type="button" class="acp__cat-toggle" @click="setRequirementActive(req.id, !req.active)">
              {{ req.active ? 'Archive' : 'Restore' }}
            </button>
          </div>
          <div v-if="editReq.id === req.id" class="acp__cat-edit">
            <div class="acp__cat-edit-row">
              <label class="acp__cat-field acp__cat-field--grow">
                <span>Name</span>
                <input v-model="editReq.name" type="text" />
              </label>
              <label class="acp__cat-field">
                <span>Renews</span>
                <select v-model="editReq.cycle">
                  <option value="annual">Annual</option>
                  <option value="per_cert_cycle">Per licensure cycle</option>
                  <option value="certification">Card (own expiry)</option>
                  <option value="one_time">One-time</option>
                </select>
              </label>
              <label class="acp__cat-field">
                <span>Order</span>
                <input v-model.number="editReq.sort" type="number" min="0" step="5" class="acp__cat-sort" />
              </label>
              <label class="acp__cat-field">
                <span>First due</span>
                <input v-model="editReq.initialDue" type="date" class="acp__cat-date" />
              </label>
            </div>
            <div v-if="editReq.initialDue" class="acp__cat-hint">
              Rollout deadline — no one shows past due for this item before {{ new Date(`${editReq.initialDue}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) }}.
            </div>
            <div class="acp__cat-levels">
              <span class="acp__cat-levels-label">Required for</span>
              <button
                v-for="lvl in LEVEL_OPTIONS"
                :key="lvl"
                type="button"
                class="acp__cat-chip"
                :class="{ 'acp__cat-chip--on': editReq.levels.includes(lvl) }"
                @click="toggleEditLevel(lvl)"
              >{{ lvl }}</button>
              <span v-if="!editReq.levels.length" class="acp__cat-hint">No levels — tracked for everyone, required of no one.</span>
            </div>
            <label class="acp__cat-field">
              <span>Notes</span>
              <input v-model="editReq.notes" type="text" placeholder="Context for admins — shown in this list only" />
            </label>
            <div class="acp__cat-edit-actions">
              <span v-if="editReq.error" class="acp__cat-err">{{ editReq.error }}</span>
              <button type="button" class="btn" @click="editReq.id = null">Cancel</button>
              <button type="button" class="btn btn--primary" :disabled="editReq.busy || !editReq.name.trim()" @click="saveEditReq">
                {{ editReq.busy ? 'Saving…' : 'Save' }}
              </button>
            </div>
          </div>
        </template>
        <div class="acp__cat-add">
          <input v-model="newReq.name" type="text" placeholder="New tracked item (e.g. Active Shooter)" @keydown.enter="submitRequirement" />
          <select v-model="newReq.cycle">
            <option value="annual">Annual</option>
            <option value="per_cert_cycle">Per licensure cycle</option>
            <option value="certification">Card (own expiry)</option>
            <option value="one_time">One-time</option>
          </select>
          <button type="button" class="btn" :disabled="newReq.busy || !newReq.name.trim()" @click="submitRequirement">Add</button>
        </div>
      </div>

      <!-- Compliance report + employee notifications -->
      <div v-if="showNotify" class="acp__panel">
        <div class="acp__imp-row">
          <div class="acp__imp-copy">
            <strong>Compliance report</strong>
            <span>Everything below — missing required certs, expiring/lapsed cards, LMS items and licenses — on letterhead for printing or filing.</span>
          </div>
          <div class="acp__imp-btns">
            <button type="button" class="btn" :disabled="reportBusy" @click="complianceReport('view')">View</button>
            <button type="button" class="btn btn--primary" :disabled="reportBusy" @click="complianceReport('download')">Download PDF</button>
          </div>
        </div>
        <div class="acp__imp-row">
          <div class="acp__imp-copy">
            <strong>Email affected employees</strong>
            <span>
              Each of the <b>{{ emailRecipients.length }}</b> people with a missing, expired or expiring cert (or a license ≤ 90 days out) gets one email listing their own items, sent from education@wallercountyems.com. Preview first; the test sends every email to your inbox only.
            </span>
          </div>
          <div class="acp__imp-btns">
            <button type="button" class="btn" :disabled="notifyBusy || emailRecipients.length === 0" @click="previewRecipients">Preview recipients</button>
            <button type="button" class="btn" :disabled="notifyBusy || emailRecipients.length === 0" @click="sendTest">Send test to me</button>
            <button type="button" class="btn btn--primary" :disabled="notifyBusy || emailRecipients.length === 0" @click="sendAll">Email {{ emailRecipients.length }} employees</button>
          </div>
        </div>
        <div v-if="notifyBusy" class="acp__imp-status">Working…</div>
        <div v-if="notifyError" class="acp__imp-error">{{ notifyError }}</div>
        <pre v-if="notifyLines.length" class="acp__imp-report">{{ notifyLines.join('\n') }}</pre>
      </div>

      <div v-if="dismissErr" class="acp__imp-error">{{ dismissErr }}</div>

      <!-- Filter chips + handled toggle -->
      <div class="acp__chips">
        <button
          v-for="c in chips"
          :key="c.key"
          type="button"
          class="acp__chip"
          :class="{ 'acp__chip--on': filterKey === c.key }"
          @click="filterKey = c.key"
        >{{ c.label }} ({{ c.n }})</button>
        <label class="acp__handled-toggle">
          <input v-model="showHandled" type="checkbox" /> Show handled (last 30 days)
        </label>
      </div>

      <p v-if="totalCount === 0" class="acp__empty">Nothing needs your attention — all caught up.</p>

      <div v-else class="acp__groups">
        <div v-for="g in shownGroups" :key="g.key" class="acp__group">
          <h4 class="acp__g-title">{{ g.title }} <span class="acp__g-n">{{ g.items.length }}</span> <span class="acp__g-hint">{{ g.hint }}</span></h4>
          <div class="acp__table">
            <div
              v-for="item in expandedGroups[g.key] ? g.items : g.items.slice(0, VISIBLE)"
              :key="item.key"
              class="acp__row"
            >
              <button type="button" class="acp__row-main" @click="openPerson(item)">
                <span class="acp__dot" :class="`acp__dot--${item.severity}`"></span>
                <span class="acp__who">{{ item.person.fullName }}</span>
                <span class="acp__what">{{ item.item }} <em class="acp__status">{{ item.status }}</em></span>
                <span class="acp__when" :class="{ 'acp__when--none': !item.when }">{{ fmtWhen(item.when) }}</span>
              </button>
              <span class="acp__row-acts">
                <button type="button" class="acp__iconbtn" title="Mark handled" aria-label="Mark handled" @click="dismissItem(item, 'handled')">
                  <Check :size="13" :stroke-width="2.4" />
                </button>
                <button type="button" class="acp__iconbtn" title="Snooze 30 days" aria-label="Snooze 30 days" @click="dismissItem(item, 'snooze')">
                  <Clock :size="13" :stroke-width="2" />
                </button>
                <button type="button" class="acp__iconbtn" title="Not applicable — suppress until the record changes" aria-label="Not applicable" @click="dismissItem(item, 'na')">
                  <X :size="13" :stroke-width="2.4" />
                </button>
              </span>
            </div>
          </div>
          <button
            v-if="g.items.length > VISIBLE"
            type="button"
            class="acp__more"
            @click="expandedGroups[g.key] = !expandedGroups[g.key]"
          >
            {{ expandedGroups[g.key] ? 'Show less' : `+ ${g.items.length - VISIBLE} more` }}
          </button>
        </div>
      </div>

      <!-- Handled / snoozed / not-applicable, last 30 days -->
      <div v-if="showHandled" class="acp__group acp__group--handled">
        <h4 class="acp__g-title">Handled <span class="acp__g-n">{{ recentDismissals.length }}</span> <span class="acp__g-hint">last 30 days — reopen puts an item back in the queue</span></h4>
        <p v-if="recentDismissals.length === 0" class="acp__empty">Nothing dismissed in the last 30 days.</p>
        <div v-else class="acp__table">
          <div v-for="d in recentDismissals" :key="d.id" class="acp__row">
            <span class="acp__row-main acp__row-main--static">
              <span class="acp__dot acp__dot--off"></span>
              <span class="acp__who">{{ d.personName }}</span>
              <span class="acp__what">
                {{ d.item }}
                <em class="acp__status">{{ { handled: 'handled', na: 'not applicable', snooze: 'snoozed' }[d.reason] }} by {{ d.createdByName ?? '—' }} · {{ fmtWhen(d.createdAt.slice(0, 10)) }} · {{ dismissalState(d) }}</em>
              </span>
              <span class="acp__when" :class="{ 'acp__when--none': !d.dueOn }">{{ fmtWhen(d.dueOn) }}</span>
            </span>
            <span class="acp__row-acts">
              <button type="button" class="acp__reopen" @click="reopenDismissal(d.id)">Reopen</button>
            </span>
          </div>
        </div>
      </div>

      <!-- Undo toast -->
      <div v-if="toast" class="acp__toast" role="status">
        {{ toast.text }}
        <button type="button" class="acp__undo" @click="undoToast">Undo</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.acp {
  max-width: 1060px;
  margin: 0 auto;
  padding: 0 18px 60px;
}
.acp__gate {
  padding: 40px 0;
  text-align: center;
  color: var(--color-muted);
  font-size: 13px;
}
.acp__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin: 18px 0 14px;
}
.acp__title {
  font-size: 26px;
  color: var(--color-brand-800);
  margin: 0;
}
.acp__sub {
  font-size: 12.5px;
  color: var(--color-muted);
  margin-top: 3px;
}
.acp__actions {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.acp__linkbtn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-brand-600);
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  text-decoration: none;
}
.acp__linkbtn:hover {
  color: var(--color-brand-700);
  text-decoration: underline;
}
.acp__linkbtn:disabled {
  color: var(--color-muted-soft);
  cursor: default;
  text-decoration: none;
}
.acp__chips {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin: 2px 0 16px;
}
.acp__chip {
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 11px;
  border-radius: 7px;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-ink-soft);
  cursor: pointer;
}
.acp__chip--on {
  background: var(--color-brand-600);
  border-color: var(--color-brand-600);
  color: var(--color-surface);
}
.acp__handled-toggle {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-muted);
  cursor: pointer;
}
.acp__handled-toggle input {
  accent-color: var(--color-brand-600);
}
.acp__empty {
  font-size: 12.5px;
  color: var(--color-success-500);
  padding: 4px 0 2px;
}
.acp__groups {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.acp__group--handled {
  margin-top: 22px;
}
.acp__g-title {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-bottom: 4px;
}
.acp__g-n {
  color: var(--color-accent-700);
}
.acp__g-hint {
  font-weight: 500;
  letter-spacing: 0.02em;
  text-transform: none;
  color: var(--color-muted-soft);
  margin-left: 4px;
}
.acp__table {
  border: 1px solid var(--color-line-soft);
  border-radius: 10px;
  overflow: hidden;
  background: var(--color-surface);
}
.acp__row {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--color-line-soft);
}
.acp__row:last-child {
  border-bottom: none;
}
.acp__row:nth-child(even) {
  background: color-mix(in oklab, var(--color-surface-soft) 45%, var(--color-surface));
}
.acp__row:hover {
  background: var(--color-surface-soft);
}
.acp__row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px 7px 12px;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
  font-size: 12.5px;
}
.acp__row-main--static {
  cursor: default;
}
.acp__dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 999px;
}
.acp__dot--due { background: var(--color-danger-500); }
.acp__dot--warn { background: oklch(0.68 0.14 75); }
.acp__dot--info { background: var(--color-success-500); }
.acp__dot--off { background: var(--color-muted-soft); }
.acp__who {
  flex: 0 0 150px;
  font-weight: 600;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.acp__what {
  flex: 1;
  min-width: 0;
  color: var(--color-ink-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.acp__status {
  font-style: normal;
  color: var(--color-muted-soft);
  margin-left: 4px;
}
.acp__when {
  flex-shrink: 0;
  width: 92px;
  text-align: right;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--color-accent-strong, #a8842c);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.acp__when--none {
  color: var(--color-muted-soft);
  font-weight: 500;
}
.acp__row-acts {
  flex-shrink: 0;
  display: inline-flex;
  gap: 5px;
  padding: 0 10px;
}
.acp__iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  height: 25px;
  border-radius: 6px;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-muted);
  cursor: pointer;
}
.acp__iconbtn:hover {
  color: var(--color-brand-600);
  border-color: var(--color-brand-400);
  background: var(--color-brand-50);
}
.acp__reopen {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-brand-600);
  background: none;
  border: none;
  cursor: pointer;
}
.acp__reopen:hover {
  text-decoration: underline;
}
.acp__more {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-brand-600);
  background: none;
  border: none;
  cursor: pointer;
  padding: 3px 6px;
}
.acp__toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 14px;
  background: linear-gradient(135deg, var(--color-brand-800), var(--color-brand-950));
  color: #fff;
  border-radius: 10px;
  padding: 10px 16px;
  font-size: 12.5px;
  box-shadow: var(--shadow-lg);
}
.acp__undo {
  background: none;
  border: none;
  color: var(--color-accent-400);
  font-weight: 700;
  font-size: 12.5px;
  cursor: pointer;
}
.acp__panel {
  border: 1px solid var(--color-line-soft);
  border-radius: 10px;
  padding: 12px;
  margin-bottom: 14px;
  background: var(--color-surface-soft);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.acp__imp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.acp__imp-copy {
  flex: 1;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.acp__imp-copy strong {
  font-size: 12.5px;
  color: var(--color-ink);
}
.acp__imp-copy span {
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-muted);
}
.acp__imp-btns {
  display: flex;
  gap: 6px;
}
.acp__imp-btns .btn--primary {
  background: var(--color-brand-800);
  color: white;
  border-color: var(--color-brand-800);
}
.acp__imp-status {
  font-size: 12px;
  color: var(--color-muted);
}
.acp__imp-error {
  font-size: 12px;
  color: oklch(0.5 0.16 30);
  margin-bottom: 10px;
}
.acp__imp-report {
  margin: 0;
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
.acp__cat-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
  font-size: 12.5px;
  border-bottom: 1px solid var(--color-line-soft);
}
.acp__cat-row--off .acp__cat-name {
  color: var(--color-muted-soft);
  text-decoration: line-through;
}
.acp__cat-name {
  flex: 1;
  color: var(--color-ink);
}
.acp__cat-cycle {
  font-size: 10.5px;
  color: var(--color-muted-soft);
}
.acp__cat-toggle {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-brand-600);
  background: none;
  border: none;
  cursor: pointer;
}
.acp__cat-add {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.acp__cat-add input {
  flex: 1;
  min-width: 150px;
  font-size: 12.5px;
  padding: 6px 9px;
  border: 1px solid var(--color-line);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-ink);
}
.acp__cat-add select {
  font-size: 12.5px;
  padding: 6px 9px;
  border: 1px solid var(--color-line);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-ink);
}
.acp__cat-edit {
  display: grid;
  gap: 9px;
  padding: 10px 0 13px;
  border-bottom: 1px solid var(--color-line-soft);
}
.acp__cat-edit-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.acp__cat-field {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.acp__cat-field > span {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-muted);
}
.acp__cat-field input,
.acp__cat-field select {
  font-size: 12.5px;
  padding: 6px 9px;
  border: 1px solid var(--color-line);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-ink);
}
.acp__cat-field--grow {
  flex: 1 1 180px;
}
.acp__cat-sort {
  width: 72px;
}
.acp__cat-levels {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.acp__cat-levels-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin-right: 2px;
}
.acp__cat-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 7px;
  border: 1px solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-muted);
  cursor: pointer;
}
.acp__cat-chip--on {
  border-color: var(--color-brand-600);
  background: var(--color-brand-600);
  color: var(--color-surface);
}
.acp__cat-hint {
  font-size: 11px;
  color: var(--color-muted-soft);
}
.acp__cat-edit-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}
.acp__cat-err {
  font-size: 11.5px;
  color: var(--color-danger-500);
  margin-right: auto;
}
@media (max-width: 560px) {
  .acp__who { flex-basis: 108px; }
  .acp__when { display: none; }
}
</style>
