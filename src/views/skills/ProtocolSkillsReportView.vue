<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowLeft, Check, FileDown, Send } from 'lucide-vue-next'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { useClinical } from '@/composables/useClinical'
import { useSkillsDay } from '@/composables/useSkillsDay'
import { useProtocolSkills } from '@/composables/useProtocolSkills'
import {
  generateProtocolSkillsReportPdf,
  shortSkillName,
  type SkillCell,
  type SkillsReportGroup,
} from '@/lib/protocolSkillsReportPdf'

/**
 * Protocol-skills completion report — a CHECKLIST GRID per level: rows
 * are people, columns are the level's skills, check = verified, empty
 * box = outstanding. Read down a column to see who owes a skill.
 * Full-time sectioned by shift, part-time & volunteers at the bottom.
 * One click to the letterhead PDF, one more to mail it to every
 * supervisor. Campaign-driven: future skills checks inherit it.
 */

const router = useRouter()
const auth = useAuthStore()
const { ready: clinReady, clinicalPeople, canEdit } = useClinical()
const skillsDay = useSkillsDay()
const ps = useProtocolSkills()

const allowed = computed(() => canEdit.value || skillsDay.isEvaluator.value)
const ready = computed(() => clinReady.value && ps.ready.value)

/* Display grouping: Paramedic and Licensed Paramedic share one list
   (Justin, 2026-11-30); each person's checkoffs still come from their
   own cert level. */
const DISPLAY_LEVELS: { label: string; keys: string[] }[] = [
  { label: 'EMT', keys: ['EMT-B'] },
  { label: 'Advanced EMT', keys: ['ADV EMT'] },
  { label: 'Paramedic', keys: ['EMT-P', 'LP'] },
]

/* Employment type isn't on PipelinePerson — one lookup. */
const employmentByUser = ref<Record<string, string>>({})
onMounted(async () => {
  if (auth.usingDevStub) return
  const { data } = await supabase.from('app_users').select('id, employment_type').eq('active', true)
  const map: Record<string, string> = {}
  for (const u of (data ?? []) as { id: string; employment_type: string | null }[]) {
    map[u.id] = u.employment_type ?? 'full_time'
  }
  employmentByUser.value = map
})

const incompleteOnly = ref(true)

interface Person {
  userId: string
  name: string
  shift: string | null
  fullTime: boolean
  levelKey: string
}

const people = computed<Person[]>(() =>
  clinicalPeople.value
    .filter((p) => p.active && ps.skillsForLevel(p.record.certLevel).length > 0)
    .map((p) => ({
      userId: p.userId,
      name: p.fullName,
      shift: p.shift === 'A' || p.shift === 'B' || p.shift === 'C' ? p.shift : null,
      fullTime: (employmentByUser.value[p.userId] ?? 'full_time') === 'full_time',
      levelKey: p.record.certLevel ?? '',
    })),
)

const totals = computed(() => {
  let complete = 0
  for (const p of people.value) {
    const skills = ps.skillsForLevel(p.levelKey)
    if (skills.every((k) => ps.verificationFor(p.userId, k.id)?.overall === 'pass')) complete++
  }
  return { people: people.value.length, complete }
})

interface MatrixRow {
  userId: string
  name: string
  cells: SkillCell[]
  done: number
  total: number
}
interface MatrixBlock {
  label: string
  skills: string[]
  skillsFull: string[]
  rows: MatrixRow[]
}

function matrixFor(persons: Person[]): MatrixBlock[] {
  return DISPLAY_LEVELS.map((lvl) => {
    /* Column set: every active checkoff any of this display level's
       cert levels requires, in board order. */
    const cols = ps.activeCheckoffs.value.filter((k) =>
      k.requiredLevels.some((rl) => lvl.keys.includes(rl)),
    )
    if (!cols.length) return { label: lvl.label, skills: [], skillsFull: [], rows: [] }
    let rows: MatrixRow[] = persons
      .filter((p) => lvl.keys.includes(p.levelKey))
      .map((p) => {
        const cells: SkillCell[] = cols.map((k) => {
          if (!k.requiredLevels.includes(p.levelKey)) return 'na'
          return ps.verificationFor(p.userId, k.id)?.overall === 'pass' ? 'done' : 'missing'
        })
        const required = cells.filter((c) => c !== 'na').length
        const done = cells.filter((c) => c === 'done').length
        return { userId: p.userId, name: p.name, cells, done, total: required }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
    if (incompleteOnly.value) rows = rows.filter((r) => r.done !== r.total)
    return {
      label: lvl.label,
      skills: cols.map((k) => shortSkillName(k.title)),
      skillsFull: cols.map((k) => k.title),
      rows,
    }
  }).filter((b) => b.rows.length > 0)
}

const groups = computed<(SkillsReportGroup & { levels: MatrixBlock[] })[]>(() => {
  const ft = people.value.filter((p) => p.fullTime)
  const rest = people.value.filter((p) => !p.fullTime)
  return [
    { title: 'Shift A — full-time', levels: matrixFor(ft.filter((p) => p.shift === 'A')) },
    { title: 'Shift B — full-time', levels: matrixFor(ft.filter((p) => p.shift === 'B')) },
    { title: 'Shift C — full-time', levels: matrixFor(ft.filter((p) => p.shift === 'C')) },
    { title: 'Full-time — no shift assigned', levels: matrixFor(ft.filter((p) => !p.shift)) },
    { title: 'Part-time & volunteers', levels: matrixFor(rest) },
  ].filter((g) => g.levels.length > 0)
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

function cellGlyph(c: SkillCell): string {
  return c === 'done' ? '✓' : c === 'missing' ? '☐' : '–'
}

function emailHtml(): string {
  const due = ps.activeCampaign.value?.dueBy
  const th = (txt: string) =>
    `<th style="padding:6px 6px;font-size:10px;line-height:1.25;letter-spacing:0.03em;color:#5a5f6b;border-bottom:1.5px solid #182644;text-align:center;vertical-align:bottom;max-width:86px;">${txt}</th>`
  const sections = groups.value
    .map((g) => {
      const tables = g.levels
        .map((b) => {
          const rows = b.rows.filter((r) => r.done !== r.total)
          if (!rows.length) return ''
          const trs = rows
            .map(
              (r, i) => `<tr style="background:${i % 2 === 0 ? '#f3f1ea' : '#ffffff'};">
                <td style="padding:6px 10px;font-weight:600;color:#182644;white-space:nowrap;">${r.name}</td>
                ${r.cells
                  .map(
                    (c) =>
                      `<td style="padding:6px 6px;text-align:center;font-size:14px;color:${c === 'missing' ? '#182644' : '#8a8f99'};">${cellGlyph(c)}</td>`,
                  )
                  .join('')}
                <td style="padding:6px 10px;text-align:center;color:#5a5f6b;white-space:nowrap;">${r.done}/${r.total}</td>
              </tr>`,
            )
            .join('')
          return `<p style="margin:14px 0 4px;font-size:12px;letter-spacing:0.08em;color:#5a5f6b;"><b>${b.label.toUpperCase()}</b></p>
            <table style="border-collapse:collapse;width:100%;font-size:13px;border:1px solid #e6e2d8;">
              <tr>
                ${th('NAME')}${b.skills.map((s) => th(s)).join('')}${th('DONE')}
              </tr>
              ${trs}
            </table>`
        })
        .join('')
      if (!tables) return ''
      return `<p style="margin:20px 0 2px;font-weight:700;color:#182644;border-bottom:2px solid #182644;padding-bottom:4px;">${g.title}</p>${tables}`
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
    (due ${fmtDue(due ?? null)}). ✓&nbsp;=&nbsp;verified, ☐&nbsp;=&nbsp;outstanding. Please get your
    crews scheduled with an evaluator — any evaluator can run the check-off from the portal's
    Skills board. The full report is attached.</p>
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
        <span class="sr__legend"><Check :size="12" /> verified · <span class="sr__legend-box" /> outstanding</span>
        <label class="sr__toggle">
          <input v-model="incompleteOnly" type="checkbox" />
          Incomplete only
        </label>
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
          <span class="sr__group-n">{{ g.levels.reduce((n, l) => n + l.rows.length, 0) }}</span>
        </div>
        <div v-for="b in g.levels" :key="b.label" class="sr__blockwrap">
          <div class="sr__lvl">{{ b.label }}</div>
          <div class="sr__scroll">
            <table class="sr__grid">
              <thead>
                <tr>
                  <th class="sr__th sr__th--name">Name</th>
                  <th v-for="(s, i) in b.skills" :key="i" class="sr__th" :title="b.skillsFull[i]">{{ s }}</th>
                  <th class="sr__th sr__th--n">Done</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in b.rows" :key="r.userId">
                  <td class="sr__name">{{ r.name }}</td>
                  <td v-for="(c, i) in r.cells" :key="i" class="sr__cell" :class="`sr__cell--${c}`">
                    <Check v-if="c === 'done'" :size="14" />
                    <span v-else-if="c === 'missing'" class="sr__box" />
                    <span v-else class="sr__na">–</span>
                  </td>
                  <td class="sr__count">{{ r.done }}/{{ r.total }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
/* Sortren register: hairline-joined grid, zebra rows, no chrome. */
.sr {
  max-width: 1080px;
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
.sr__legend { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--color-muted); }
.sr__legend-box { display: inline-block; width: 10px; height: 10px; border: 1.5px solid var(--color-ink-soft); }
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

.sr__group { margin-top: 28px; }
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
.sr__blockwrap { margin-top: 12px; }
.sr__lvl {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--color-muted);
  padding-bottom: 4px;
}
.sr__scroll { overflow-x: auto; }
.sr__grid { border-collapse: collapse; width: 100%; min-width: 620px; background: var(--color-surface); }
.sr__th {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-ink-soft);
  border-bottom: 1.5px solid var(--color-ink);
  padding: 6px 6px 6px;
  text-align: center;
  vertical-align: bottom;
  line-height: 1.25;
  max-width: 96px;
}
.sr__th--name { text-align: left; padding-left: 8px; }
.sr__th--n { max-width: none; }
.sr__grid tbody tr:nth-child(odd) { background: color-mix(in oklab, var(--color-line-soft) 38%, var(--color-surface)); }
.sr__name {
  font-size: 13px;
  font-weight: 700;
  color: var(--color-ink);
  padding: 7px 10px 7px 8px;
  white-space: nowrap;
}
.sr__cell { text-align: center; padding: 5px 6px; color: var(--color-success-600, #1b6e4b); }
.sr__cell--missing { color: var(--color-ink); }
.sr__box { display: inline-block; width: 11px; height: 11px; border: 1.5px solid var(--color-ink); }
.sr__na { color: var(--color-muted); }
.sr__count { font-size: 12px; color: var(--color-muted); text-align: center; padding: 5px 8px; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
