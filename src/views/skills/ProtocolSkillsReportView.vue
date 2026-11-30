<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, FileDown, Send } from 'lucide-vue-next'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { useClinical } from '@/composables/useClinical'
import { useSkillsDay } from '@/composables/useSkillsDay'
import { useProtocolSkills } from '@/composables/useProtocolSkills'
import {
  generateProtocolSkillsReportPdf,
  shortSkillName,
  needsText,
  type SkillsReportRow,
  type SkillsReportGroup,
} from '@/lib/protocolSkillsReportPdf'

/**
 * Protocol-skills completion report — ONE LINE PER PERSON: name,
 * level, what they still need ("Needs all N skills" when they haven't
 * started), n/m. Full-time sectioned by shift, part-time & volunteers
 * at the bottom. Letterhead PDF + one-click mail to every supervisor.
 * Campaign-driven: future skills checks inherit it. (Third layout:
 * comma blobs were unreadable, the checklist grid drowned sparse data
 * in headers — keep it a plain list.)
 */

const router = useRouter()
const auth = useAuthStore()
const { ready: clinReady, clinicalPeople, canEdit } = useClinical()
const skillsDay = useSkillsDay()
const ps = useProtocolSkills()

const allowed = computed(() => canEdit.value || skillsDay.isEvaluator.value)
const ready = computed(() => clinReady.value && ps.ready.value)

/* Paramedic and Licensed Paramedic share one label (Justin,
   2026-11-30); each person's checkoffs still come from their own cert
   level. */
const LEVEL_ORDER: { label: string; keys: string[] }[] = [
  { label: 'EMT', keys: ['EMT-B'] },
  { label: 'Advanced EMT', keys: ['ADV EMT'] },
  { label: 'Paramedic', keys: ['EMT-P', 'LP'] },
]
function levelLabelFor(certLevel: string): string {
  return LEVEL_ORDER.find((l) => l.keys.includes(certLevel))?.label ?? certLevel
}
function levelRank(certLevel: string): number {
  const i = LEVEL_ORDER.findIndex((l) => l.keys.includes(certLevel))
  return i === -1 ? 99 : i
}

/* Employment type and role aren't on PipelinePerson — one lookup.
   role='admin' = office staff (chiefs, directors, clinical, HR):
   excluded from this report, Clinical Development verifies them
   directly in the office (Justin, 2026-11-30). */
const employmentByUser = ref<Record<string, string>>({})
const officeUsers = ref<Set<string>>(new Set())
onMounted(async () => {
  if (auth.usingDevStub) return
  const { data } = await supabase
    .from('app_users')
    .select('id, employment_type, role')
    .eq('active', true)
  const map: Record<string, string> = {}
  const office = new Set<string>()
  for (const u of (data ?? []) as { id: string; employment_type: string | null; role: string }[]) {
    map[u.id] = u.employment_type ?? 'full_time'
    if (u.role === 'admin') office.add(u.id)
  }
  employmentByUser.value = map
  officeUsers.value = office
})

/* Upcoming scheduled shifts — flags when an outstanding part-timer
   will actually be on a truck. First 3 working dates in the next 45
   days (pickups, trades, rotation slots; not student/rider rides). */
const upcomingByUser = ref<Record<string, string[]>>({})
onMounted(async () => {
  if (auth.usingDevStub) return
  const horizon = new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10)
  const { data } = await supabase
    .from('sched_entries')
    .select('user_id, work_date')
    .eq('status', 'scheduled')
    .in('kind', ['pickup', 'trade', 'rotation'])
    .gte('work_date', new Date().toISOString().slice(0, 10))
    .lte('work_date', horizon)
    .order('work_date', { ascending: true })
  const map: Record<string, string[]> = {}
  for (const e of (data ?? []) as { user_id: string | null; work_date: string }[]) {
    if (!e.user_id) continue
    const list = (map[e.user_id] ??= [])
    if (list.length < 3 && !list.includes(e.work_date)) list.push(e.work_date)
  }
  upcomingByUser.value = map
})

function onDutyNote(userId: string): string | undefined {
  const dates = upcomingByUser.value[userId]
  if (!dates?.length) return undefined
  const fmt = (d: string) =>
    new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `On duty ${dates.map(fmt).join(' · ')}`
}

const incompleteOnly = ref(true)

interface PersonRow extends SkillsReportRow {
  userId: string
  shift: string | null
  fullTime: boolean
  rank: number
}

const allRows = computed<PersonRow[]>(() => {
  const out: PersonRow[] = []
  for (const p of clinicalPeople.value) {
    if (!p.active) continue
    if (officeUsers.value.has(p.userId)) continue
    const level = p.record.certLevel ?? ''
    const skills = ps.skillsForLevel(level)
    if (!skills.length) continue
    const missing: string[] = []
    let done = 0
    for (const k of skills) {
      if (ps.verificationFor(p.userId, k.id)?.overall === 'pass') done++
      else missing.push(shortSkillName(k.title))
    }
    const fullTime = (employmentByUser.value[p.userId] ?? 'full_time') === 'full_time'
    out.push({
      userId: p.userId,
      name: p.fullName,
      shift: p.shift === 'A' || p.shift === 'B' || p.shift === 'C' ? p.shift : null,
      fullTime,
      note: fullTime ? undefined : onDutyNote(p.userId),
      levelLabel: levelLabelFor(level),
      rank: levelRank(level),
      done,
      total: skills.length,
      missing,
    })
  }
  return out
})

const totals = computed(() => ({
  people: allRows.value.length,
  complete: allRows.value.filter((r) => r.missing.length === 0).length,
}))

function groupRows(rows: PersonRow[]): PersonRow[] {
  const shown = incompleteOnly.value ? rows.filter((r) => r.missing.length > 0) : rows
  return shown.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
}

const groups = computed<(SkillsReportGroup & { rows: PersonRow[] })[]>(() => {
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

function fmtDue(iso: string | null): string {
  if (!iso) return 'no due date set'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

/* ── PDF ───────────────────────────────────────────────────────────── */
async function buildPdf() {
  return generateProtocolSkillsReportPdf({
    campaignTitle: ps.activeCampaign.value?.title ?? 'Skills Verification',
    dueBy: ps.activeCampaign.value?.dueBy ?? null,
    incompleteOnly: incompleteOnly.value,
    totals: totals.value,
    groups: groups.value,
  })
}
async function openPdf() {
  const pdf = await buildPdf()
  window.open(pdf.output('bloburl'), '_blank')
}

/* ── Email to supervisors ──────────────────────────────────────────── */
const supervisorCount = ref<number | null>(null)
onMounted(async () => {
  if (auth.usingDevStub) {
    supervisorCount.value = 4
    return
  }
  const { count } = await supabase
    .from('app_users')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'supervisor')
    .eq('active', true)
  supervisorCount.value = count ?? null
})

const sendArm = ref(false)
const sendBusy = ref(false)
const sendMsg = ref<string | null>(null)
const sendErr = ref<string | null>(null)

function emailHtml(): string {
  const due = ps.activeCampaign.value?.dueBy
  const th = (txt: string, align = 'left') =>
    `<th style="text-align:${align};padding:6px 10px;font-size:10px;letter-spacing:0.08em;color:#5a5f6b;border-bottom:1.5px solid #182644;">${txt}</th>`
  const sections = groups.value
    .map((g) => {
      const people = g.rows.filter((r) => r.missing.length > 0)
      if (!people.length) return ''
      const trs = people
        .map(
          (r, i) => `<tr style="background:${i % 2 === 0 ? '#f3f1ea' : '#ffffff'};">
            <td style="padding:7px 10px;font-weight:600;color:#182644;white-space:nowrap;vertical-align:top;">${r.name}${r.note ? `<div style="font-size:11px;font-weight:700;font-style:italic;color:#a8842c;">${r.note}</div>` : ''}</td>
            <td style="padding:7px 10px;color:#5a5f6b;white-space:nowrap;vertical-align:top;">${r.levelLabel}</td>
            <td style="padding:7px 10px;color:#273142;">${needsText(r)}</td>
            <td style="padding:7px 10px;color:#5a5f6b;text-align:center;vertical-align:top;">${r.done}/${r.total}</td>
          </tr>`,
        )
        .join('')
      return `<p style="margin:18px 0 5px;font-weight:700;color:#182644;">${g.title} — ${people.length} outstanding</p>
        <table style="border-collapse:collapse;width:100%;font-size:13px;border:1px solid #e6e2d8;">
          <tr>${th('NAME')}${th('LEVEL')}${th('OUTSTANDING')}${th('DONE', 'center')}</tr>
          ${trs}
        </table>`
    })
    .join('')
  return `
  <div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#273142;max-width:720px;">
    <div style="border-bottom:3px solid #182644;padding-bottom:10px;margin-bottom:14px;">
      <div style="font-size:17px;font-weight:700;color:#182644;letter-spacing:0.04em;">WALLER COUNTY EMS</div>
      <div style="font-size:11px;letter-spacing:0.14em;color:#a8842c;font-weight:600;">CLINICAL DEVELOPMENT</div>
    </div>
    <p>Supervisors,</p>
    <p>Below are the employees who have <b>not yet completed</b> their hands-on skills verification
    for <b>${ps.activeCampaign.value?.title ?? 'the active skills campaign'}</b>
    (due ${fmtDue(due ?? null)}). Please get your crews scheduled with an evaluator — any evaluator
    can run the check-off from the portal's Skills board. The full report is attached.</p>
    ${sections || '<p><b>Everyone is complete.</b></p>'}
    <p style="margin-top:16px;">Thank you,<br/><b>Clinical Development</b><br/>Waller County EMS</p>
  </div>`
}

async function sendToSupervisors() {
  if (sendBusy.value) return
  if (!sendArm.value) {
    sendArm.value = true
    setTimeout(() => (sendArm.value = false), 4000)
    return
  }
  sendArm.value = false
  sendBusy.value = true
  sendErr.value = null
  sendMsg.value = null
  try {
    if (auth.usingDevStub) throw new Error('Not available in dev mode.')
    const pdf = await buildPdf()
    const pdfBase64 = btoa(
      new Uint8Array(pdf.output('arraybuffer')).reduce((s, b) => s + String.fromCharCode(b), ''),
    )
    const { data: sess } = await supabase.auth.getSession()
    const token = sess.session?.access_token
    if (!token) throw new Error('Not signed in.')
    const res = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/skills-report-mail`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: `Skills verification — completion report (${ps.activeCampaign.value?.title ?? 'active campaign'})`,
          html: emailHtml(),
          pdfBase64,
          filename: 'skills-completion-report.pdf',
        }),
      },
    )
    const body = (await res.json()) as { ok?: boolean; sentCount?: number; error?: string }
    if (!res.ok || !body.ok) throw new Error(body.error ?? `Send failed (${res.status})`)
    sendMsg.value = `Sent to ${body.sentCount} supervisor${body.sentCount === 1 ? '' : 's'} (copy to you).`
  } catch (e) {
    sendErr.value = e instanceof Error ? e.message : String(e)
  } finally {
    sendBusy.value = false
  }
}
</script>

<template>
  <div class="sr">
    <button type="button" class="sr__back" @click="router.push('/skills/protocol-updates')">
      <ArrowLeft :size="14" /> Skills board
    </button>

    <template v-if="ready && !allowed">
      <p class="sr__denied">This report is for evaluators and clinical staff.</p>
    </template>

    <template v-else>
      <header class="sr__head">
        <h1 class="sr__title display">Completion report</h1>
        <p class="sr__sub">
          {{ ps.activeCampaign.value?.title ?? 'Skills verification' }} · due {{ fmtDue(ps.activeCampaign.value?.dueBy ?? null) }}
        </p>
      </header>

      <div class="sr__bar">
        <span class="sr__stat"><b>{{ totals.complete }}</b> of <b>{{ totals.people }}</b> complete</span>
        <label class="sr__toggle">
          <input v-model="incompleteOnly" type="checkbox" />
          Incomplete only
        </label>
        <span class="sr__hint">Office staff excluded — verified directly by Clinical Development</span>
        <div class="sr__actions">
          <button type="button" class="sr__btn" @click="openPdf"><FileDown :size="14" /> PDF</button>
          <button
            type="button"
            class="sr__btn sr__btn--primary"
            :disabled="sendBusy"
            @click="sendToSupervisors"
          >
            <Send :size="13" />
            {{ sendArm ? `Tap again — emails ${supervisorCount ?? '?'} supervisors` : sendBusy ? 'Sending…' : 'Email supervisors' }}
          </button>
        </div>
      </div>
      <div v-if="sendMsg" class="sr__ok">{{ sendMsg }}</div>
      <div v-if="sendErr" class="sr__err">{{ sendErr }}</div>

      <div v-if="!ready" class="sr__empty">Loading…</div>
      <div v-else-if="groups.length === 0" class="sr__empty">
        {{ incompleteOnly ? 'Nobody is outstanding — every credentialed employee is complete.' : 'No employees owe skills in the active campaign.' }}
      </div>

      <section v-for="g in groups" :key="g.title" class="sr__group">
        <div class="sr__group-hd">
          <span class="sr__group-title">{{ g.title }}</span>
          <span class="sr__group-n">{{ g.rows.length }}</span>
        </div>
        <div class="sr__scroll">
          <table class="sr__table">
            <thead>
              <tr>
                <th class="sr__th">Name</th>
                <th class="sr__th">Level</th>
                <th class="sr__th">Outstanding</th>
                <th class="sr__th sr__th--n">Done</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in g.rows" :key="r.userId">
                <td class="sr__name">
                  {{ r.name }}
                  <div v-if="r.note" class="sr__onduty">{{ r.note }}</div>
                </td>
                <td class="sr__level">{{ r.levelLabel }}</td>
                <td class="sr__needs" :class="{ 'sr__needs--done': r.missing.length === 0 }">
                  {{ needsText(r) }}
                </td>
                <td class="sr__count">{{ r.done }}/{{ r.total }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
/* Sortren register: hairline table, zebra rows, no chrome. */
.sr {
  max-width: 1020px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .sr { padding: 24px 32px 80px; }
}
.sr__back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-muted);
  background: none;
  border: none;
  padding: 0 0 14px;
  cursor: pointer;
}
.sr__back:hover { color: var(--color-ink); }
.sr__denied { color: var(--color-muted); padding: 40px 0; text-align: center; }
.sr__head { margin-bottom: 14px; }
.sr__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.sr__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); }

.sr__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  border-top: 1px solid var(--color-line-soft);
  border-bottom: 1px solid var(--color-line-soft);
  padding: 10px 0;
}
.sr__stat { font-size: 13px; color: var(--color-ink-soft); }
.sr__stat b { color: var(--color-ink); }
.sr__hint { font-size: 11.5px; color: var(--color-muted); font-style: italic; }
.sr__onduty {
  font-size: 11px;
  font-weight: 700;
  font-style: italic;
  color: var(--color-gold-700, #a8842c);
  white-space: nowrap;
}
.sr__toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink-soft);
  cursor: pointer;
}
.sr__actions { margin-left: auto; display: flex; gap: 8px; flex-wrap: wrap; }
.sr__btn {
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
.sr__btn:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); }
.sr__btn:disabled { opacity: 0.45; cursor: default; }
.sr__btn--primary { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.sr__btn--primary:hover:not(:disabled) { color: var(--color-surface); opacity: 0.9; }
.sr__ok { margin-top: 10px; font-size: 12.5px; color: var(--color-success-600, #1b6e4b); }
.sr__err { margin-top: 10px; font-size: 12.5px; color: #b3261e; }
.sr__empty { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13px; }

.sr__group { margin-top: 26px; }
.sr__group-hd {
  display: flex;
  align-items: baseline;
  gap: 10px;
  border-bottom: 2px solid var(--color-ink);
  padding-bottom: 6px;
}
.sr__group-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-ink);
}
.sr__group-n { font-size: 12px; color: var(--color-muted); }
.sr__scroll { overflow-x: auto; }
.sr__table { border-collapse: collapse; width: 100%; min-width: 560px; background: var(--color-surface); }
.sr__th {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  text-align: left;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--color-line);
}
.sr__th--n { text-align: right; }
.sr__table tbody tr:nth-child(odd) { background: color-mix(in oklab, var(--color-line-soft) 38%, var(--color-surface)); }
.sr__name { font-size: 13px; font-weight: 700; color: var(--color-ink); padding: 8px 10px; white-space: nowrap; }
.sr__level { font-size: 12.5px; color: var(--color-muted); padding: 8px 10px; white-space: nowrap; }
.sr__needs { font-size: 13px; font-weight: 600; color: var(--color-ink); padding: 8px 10px; }
.sr__needs--done { font-weight: 400; color: var(--color-muted); }
.sr__count { font-size: 12px; color: var(--color-muted); text-align: right; padding: 8px 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
