<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import ScheduleSpinner from './ScheduleSpinner.vue'
import {
  useSchedule,
  INTERNAL_CREDENTIALS,
  QUAL_RULE_CREDENTIALS,
  NOTIFY_TYPES,
  NOTIFY_CHANNELS,
  notifyOn,
  type MemberSettings,
  type NotifyChannel,
  type SchedPerson,
} from '@/composables/useSchedule'

/**
 * Members — the scheduler-side roster. Click into a member to see their
 * information (internal credential, phone, email, text preference) and,
 * for editors, set the credential, position qualifications/exclusions,
 * and station/unit exclusions. Access levels live here too:
 * Global admin / Scheduler / Supervisor (from portal role) / Member /
 * No access.
 */

const sched = useSchedule()

/* Supervisors get this page read-only (Justin, 2026-09-24): the roster
   columns only — Access and all editing stay editor territory. */
const canManage = computed(() => sched.canEdit.value)

const search = ref('')
const access = ref<Map<string, string>>(new Map())
const accessLoaded = ref(false)
const err = ref<string | null>(null)

/* dropdown filter, same pattern as the other screens (pills retired) */
const filterSel = ref<'all' | 'elevated' | 'part_time' | 'hidden'>('all')

function employmentLabel(p: SchedPerson): string {
  if (p.employmentType === 'full_time') return 'Full-time'
  if (p.employmentType === 'part_time') return 'Part-time'
  return p.employmentType ? p.employmentType.replace('_', '-') : '—'
}

onMounted(async () => {
  await sched.ensureLoaded()
  const rows = await sched.fetchAccessList()
  access.value = new Map(rows.map((r) => [r.userId, r.level]))
  accessLoaded.value = true
})

const LEVEL_LABELS: Record<string, string> = {
  global_admin: 'Global admin',
  scheduler: 'Scheduler',
  supervisor: 'Supervisor',
  hr: 'HR (payroll)',
  view_only: 'View only',
  member: 'Member',
  none: 'No access',
}

function defaultLevel(p: { role: string }): string {
  return p.role === 'admin' || p.role === 'supervisor' ? 'supervisor' : 'member'
}

function effectiveLevel(p: { id: string; role: string }): string {
  return access.value.get(p.id) ?? defaultLevel(p)
}

/* Members lists the full ACTIVE roster (incl. anyone hidden from
   scheduling pickers, so a hide can be undone) — deactivated employees
   stay loaded in the store only so their names render on past days.
   Last-name order comes from the store. */
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  let list = sched.allPeople.value.filter((p) => p.active)
  if (filterSel.value === 'elevated')
    list = list.filter((p) => !['member', 'none'].includes(effectiveLevel(p)))
  else if (filterSel.value === 'part_time') list = list.filter((p) => p.employmentType === 'part_time')
  else if (filterSel.value === 'hidden') list = list.filter((p) => hiddenIds.value.has(p.id))
  if (!q) return list
  return list.filter((p) => p.fullName.toLowerCase().includes(q))
})

const filterCounts = computed(() => {
  const list = sched.allPeople.value.filter((p) => p.active)
  return {
    all: list.length,
    elevated: list.filter((p) => !['member', 'none'].includes(effectiveLevel(p))).length,
    part_time: list.filter((p) => p.employmentType === 'part_time').length,
    hidden: list.filter((p) => hiddenIds.value.has(p.id)).length,
  }
})

const STORABLE_LEVELS = ['global_admin', 'scheduler', 'supervisor', 'hr', 'view_only', 'none'] as const
type StorableLevel = (typeof STORABLE_LEVELS)[number]

async function changeAccess(userId: string, ev: Event) {
  err.value = null
  const val = (ev.target as HTMLSelectElement).value
  const lvl = (STORABLE_LEVELS as readonly string[]).includes(val) ? (val as StorableLevel) : null
  const e = await sched.setAccess(userId, lvl)
  if (e) {
    err.value = e
    return
  }
  if (lvl) access.value.set(userId, lvl)
  else access.value.delete(userId)
  access.value = new Map(access.value)
}

// ── hide from scheduling (rosters, pickers, boards) ──────────────────

const hiddenIds = computed(() => {
  const v = (sched.settings.value['roster'] ?? {}) as { exclude_user_ids?: unknown }
  const ids = Array.isArray(v.exclude_user_ids) ? (v.exclude_user_ids as unknown[]) : []
  return new Set(ids.filter((x): x is string => typeof x === 'string'))
})

async function toggleHidden(p: SchedPerson) {
  err.value = null
  const ids = new Set(hiddenIds.value)
  if (ids.has(p.id)) ids.delete(p.id)
  else ids.add(p.id)
  const e = await sched.saveSetting('roster', { exclude_user_ids: [...ids] })
  if (e) {
    err.value = e
    return
  }
  sched.applyRosterVisibility()
}

// ── member detail ────────────────────────────────────────────────────

const openId = ref<string | null>(null)
const detail = ref<MemberSettings | null>(null)
const detailBusy = ref(false)
const detailSaved = ref(false)

/** Positions a member can be qualified for; keys match seat qual rules. */
const POSITIONS: { key: string; label: string }[] = [
  { key: 'p2', label: 'Paramedic (in charge)' },
  { key: 'aemt_or_higher', label: 'AIC / Medic (AEMT or higher)' },
  { key: 'any_field', label: 'Attendant' },
  { key: 'supervisor', label: 'Supervisor' },
]

async function toggleMember(p: SchedPerson) {
  err.value = null
  detailSaved.value = false
  if (openId.value === p.id) {
    openId.value = null
    detail.value = null
    return
  }
  openId.value = p.id
  detail.value = null
  detail.value = await sched.fetchMemberSettings(p.id)
}

/** What the member's credential qualifies them for with NO override. */
function qualDefault(p: SchedPerson, key: string): boolean {
  const allowed = QUAL_RULE_CREDENTIALS[key] ?? []
  return !!p.credential && allowed.includes(p.credential)
}

/** Effective state the checkbox shows: override wins, else the default. */
function qualEffective(p: SchedPerson, key: string): boolean {
  const o = detail.value?.qualOverrides[key]
  if (o === 'allow') return true
  if (o === 'deny') return false
  return qualDefault(p, key)
}

/** Ticking back to what the credential already implies clears the
 *  override, so the row keeps tracking credential changes. */
function toggleQual(p: SchedPerson, key: string, ev: Event) {
  if (!detail.value) return
  const on = (ev.target as HTMLInputElement).checked
  if (on === qualDefault(p, key)) delete detail.value.qualOverrides[key]
  else detail.value.qualOverrides[key] = on ? 'allow' : 'deny'
}

function qualHint(p: SchedPerson, key: string): string {
  const dflt = qualDefault(p, key)
  const o = detail.value?.qualOverrides[key]
  if (o) return `override — ${p.credential ?? 'credential'} default is ${dflt ? 'qualified' : 'not qualified'}`
  return `default from ${p.credential ?? 'no credential'}`
}

function unitExcluded(unitId: string): boolean {
  return detail.value?.unitExclusions.includes(unitId) ?? false
}

function toggleUnitExclusion(unitId: string) {
  if (!detail.value) return
  const i = detail.value.unitExclusions.indexOf(unitId)
  if (i >= 0) detail.value.unitExclusions.splice(i, 1)
  else detail.value.unitExclusions.push(unitId)
}

/** Editors and supervisors get the approvals row; crew don't see it. */
function notifyTypesFor(p: { id: string; role: string }) {
  const lvl = effectiveLevel(p)
  const editorish = lvl === 'global_admin' || lvl === 'scheduler' || lvl === 'supervisor'
  return NOTIFY_TYPES.filter((t) => !t.editorOnly || editorish)
}

function notifyChecked(key: string, ch: NotifyChannel): boolean {
  return detail.value ? notifyOn(detail.value.notify, key, ch) : true
}

function toggleNotify(key: string, ch: NotifyChannel, ev: Event) {
  if (!detail.value) return
  const on = (ev.target as HTMLInputElement).checked
  const n = { ...(detail.value.notify as Record<string, Record<string, boolean>>) }
  n[key] = { ...(n[key] ?? {}), [ch]: on }
  detail.value.notify = n
}

async function saveDetail() {
  if (!detail.value) return
  detailBusy.value = true
  err.value = null
  const e = await sched.saveMemberSettings(detail.value)
  detailBusy.value = false
  if (e) {
    err.value = e
    return
  }
  detailSaved.value = true
}

async function changeCredential(userId: string, ev: Event) {
  err.value = null
  const val = (ev.target as HTMLSelectElement).value
  const e = await sched.setCredential(userId, val || null)
  if (e) err.value = e
}

/** A manual pin that now disagrees with the pipeline-derived ladder
 *  credential — the silent staleness case (Justin, 2026-12-08). Only
 *  fires when BOTH values are ladder credentials, so deliberate
 *  designations (Chief, CDO, P4…) never warn. */
const LADDER_RE = /^(EMT|AEMT|P1C|P1|P2|P3)(-FTO)?$/
function pinMismatch(p: SchedPerson): boolean {
  return (
    p.credentialSource === 'manual' &&
    !!p.credential &&
    !!p.credentialAuto &&
    p.credential !== p.credentialAuto &&
    LADDER_RE.test(p.credential) &&
    LADDER_RE.test(p.credentialAuto)
  )
}

/** One-line provenance under the credential select. */
function credSourceLine(p: SchedPerson): string {
  switch (p.credentialSource) {
    case 'manual':
      return `Manual override — auto would be ${p.credentialAuto ?? 'none'} (choose Auto to track the clinical pipeline)`
    case 'pipeline':
      return 'Auto — tracks the clinical pipeline'
    case 'role':
      return 'Auto — from portal role'
    case 'title':
      return 'Auto — from title (not in the clinical pipeline)'
    default:
      return 'No credential — set one, or enroll them in the clinical pipeline'
  }
}
</script>

<template>
  <div class="mem">
    <div class="mem__toolbar">
      <select v-model="filterSel" class="mem__filter" aria-label="Filter members">
        <option value="all">Everyone ({{ filterCounts.all }})</option>
        <option value="elevated">Elevated access ({{ filterCounts.elevated }})</option>
        <option value="part_time">Part-time ({{ filterCounts.part_time }})</option>
        <option v-if="canManage" value="hidden">Hidden from scheduling ({{ filterCounts.hidden }})</option>
      </select>
      <input
        v-model="search"
        type="search"
        class="mem__search"
        placeholder="Search members"
        aria-label="Search members"
      />
      <p class="mem__count">{{ filtered.length }} shown</p>
    </div>

    <p v-if="err" class="mem__error">{{ err }}</p>

    <ScheduleSpinner v-if="!accessLoaded" label="Loading members…" />
    <div v-if="accessLoaded" class="mem__scroll">
    <table class="mem__table">
      <thead>
        <tr>
          <th></th>
          <th>Member</th>
          <th>Credential</th>
          <th>Phone</th>
          <th>Employment</th>
          <th v-if="canManage">Access</th>
        </tr>
      </thead>
      <tbody>
      <template v-for="p in filtered" :key="p.id">
        <tr class="mem__row" @click="toggleMember(p)">
          <td class="mem__chevcell">
            <span class="mem__rowchev" :class="{ 'mem__rowchev--open': openId === p.id }" aria-hidden="true">▸</span>
          </td>
          <td class="mem__c-name">
            <span class="mem__name mem__name--link">{{ p.fullName }}</span>
            <span v-if="p.title" class="mem__hint"> · {{ p.title }}</span>
            <span v-if="hiddenIds.has(p.id)" class="mem__hiddentag">hidden</span>
          </td>
          <td class="mem__mut mem__c-cred">{{ p.credential ?? '—' }}</td>
          <td class="mem__mut mem__num">{{ p.phone ?? '—' }}</td>
          <td class="mem__mut mem__c-empl">{{ employmentLabel(p) }}</td>
          <td v-if="canManage" class="mem__c-acc">
            <span
              class="mem__lvl"
              :class="{ 'mem__lvl--none': effectiveLevel(p) === 'none', 'mem__lvl--el': !['member', 'none'].includes(effectiveLevel(p)) }"
            >{{ LEVEL_LABELS[effectiveLevel(p)] }}</span>
          </td>
        </tr>

        <tr v-if="openId === p.id" class="mem__detailtr">
          <td :colspan="canManage ? 6 : 5">
        <div class="mem__detail">
          <p class="mem__extrow">
            <RouterLink to="/admin/employees" class="mem__extlink">Employee record — name, role, shift, hire date ↗</RouterLink>
          </p>
          <div class="mem__detail-grid">
            <section class="mem__block">
              <h3 class="mem__block-h">Information</h3>
              <dl class="mem__dl">
                <div><dt>Credential</dt>
                  <dd>
                    <select
                      v-if="sched.canEdit.value"
                      class="mem__select"
                      :value="p.credentialSource === 'manual' ? (p.credential ?? '') : ''"
                      @change="changeCredential(p.id, $event)"
                    >
                      <option value="">Auto{{ p.credentialAuto ? ' (' + p.credentialAuto + ')' : '' }}</option>
                      <option v-for="c in INTERNAL_CREDENTIALS" :key="c" :value="c">{{ c }}</option>
                    </select>
                    <template v-else>{{ p.credential ?? '—' }}</template>
                    <p v-if="pinMismatch(p)" class="mem__cred-warn">
                      ⚠ Pinned <b>{{ p.credential }}</b> but the clinical pipeline now derives
                      <b>{{ p.credentialAuto }}</b> — choose Auto to track it.
                    </p>
                    <p class="mem__cred-src">{{ credSourceLine(p) }}</p>
                  </dd>
                </div>
                <div><dt>Title</dt><dd>{{ p.title ?? '—' }}</dd></div>
                <div><dt>Phone</dt><dd>{{ p.phone ?? '—' }}</dd></div>
                <div><dt>Email</dt><dd class="mem__email">{{ p.email ?? '—' }}</dd></div>
                <div v-if="detail"><dt>Text messages</dt>
                  <dd>
                    <label class="mem__check">
                      <input v-model="detail.smsOptIn" type="checkbox" :disabled="!sched.canEdit.value && p.id !== sched.myUserId.value" />
                      Opted in to text notifications
                    </label>
                  </dd>
                </div>
              </dl>
            </section>

            <section class="mem__block">
              <h3 class="mem__block-h">Position qualifications</h3>
              <p class="mem__note-sm">
                Checked = can hold that seat type. Defaults come from the credential;
                ticking away from the default saves an override.
              </p>
              <div v-if="detail" class="mem__quals">
                <div v-for="pos in POSITIONS" :key="pos.key" class="mem__qualrow">
                  <label class="mem__check">
                    <input
                      type="checkbox"
                      :checked="qualEffective(p, pos.key)"
                      :disabled="!sched.canEdit.value"
                      @change="toggleQual(p, pos.key, $event)"
                    />
                    {{ pos.label }}
                  </label>
                  <span
                    class="mem__qualsrc"
                    :class="{ 'mem__qualsrc--override': !!detail.qualOverrides[pos.key] }"
                  >{{ qualHint(p, pos.key) }}</span>
                </div>
              </div>
              <p v-else class="mem__note-sm">Loading…</p>
            </section>

            <section class="mem__block">
              <h3 class="mem__block-h">Unit / station exclusions</h3>
              <p class="mem__note-sm">Checked units are ones this member never works.</p>
              <div v-if="detail" class="mem__units">
                <label v-for="u in sched.units.value" :key="u.id" class="mem__check">
                  <input
                    type="checkbox"
                    :checked="unitExcluded(u.id)"
                    :disabled="!sched.canEdit.value"
                    @change="toggleUnitExclusion(u.id)"
                  />
                  {{ u.code }}
                </label>
              </div>
            </section>
          </div>

          <section class="mem__block mem__block--notify">
            <h3 class="mem__block-h">Notifications</h3>
            <p class="mem__note-sm">
              Which messages reach this member, per channel. Text needs the opt-in above<template v-if="detail && !detail.smsOptIn"> — currently opted out</template>; delivery begins with the notifications rollout.
            </p>
            <table v-if="detail" class="mem__ntable">
              <thead>
                <tr>
                  <th></th>
                  <th v-for="ch in NOTIFY_CHANNELS" :key="ch.key">{{ ch.label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in notifyTypesFor(p)" :key="t.key">
                  <td class="mem__ntype">{{ t.label }}</td>
                  <td v-for="ch in NOTIFY_CHANNELS" :key="ch.key">
                    <input
                      type="checkbox"
                      :checked="notifyChecked(t.key, ch.key)"
                      :disabled="(!sched.canEdit.value && p.id !== sched.myUserId.value) || (ch.key === 'sms' && !detail.smsOptIn)"
                      :aria-label="`${t.label} — ${ch.label}`"
                      @change="toggleNotify(t.key, ch.key, $event)"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <div class="mem__detail-foot">
            <span v-if="detailSaved" class="mem__saved">Saved.</span>
            <select
              v-if="sched.isGlobalAdmin.value"
              class="mem__select"
              :value="access.get(p.id) ?? ''"
              aria-label="Access level"
              @change="changeAccess(p.id, $event)"
            >
              <option value="">Access: default ({{ LEVEL_LABELS[defaultLevel(p)] }})</option>
              <option value="scheduler">Access: Scheduler</option>
              <option value="supervisor">Access: Supervisor (can send page-outs)</option>
              <option value="global_admin">Access: Global admin</option>
              <option value="hr">Access: HR (payroll only)</option>
              <option value="view_only">Access: View only</option>
              <option value="none">Access: No access</option>
            </select>
            <button
              v-if="sched.isGlobalAdmin.value"
              class="mem__hidebtn"
              type="button"
              @click="toggleHidden(p)"
            >
              {{ hiddenIds.has(p.id) ? 'Show in scheduling again' : 'Hide from scheduling' }}
            </button>
            <button
              v-if="sched.canEdit.value || p.id === sched.myUserId.value"
              class="mem__save"
              :disabled="detailBusy || !detail"
              @click="saveDetail"
            >
              {{ detailBusy ? 'Saving…' : 'Save changes' }}
            </button>
          </div>
        </div>
          </td>
        </tr>
      </template>
      </tbody>
    </table>
    </div>

  </div>
</template>

<style scoped>
.mem__toolbar {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  margin-bottom: 0.8rem;
}

.mem__search {
  font: inherit;
  font-size: 0.88rem;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--color-line);
  border-radius: 8px;
  background: var(--color-surface);
  width: min(280px, 100%);
}

.mem__count {
  font-size: 0.78rem;
  color: var(--color-muted);
  margin: 0;
}

.mem__error {
  color: var(--color-danger-500);
  font-size: 0.85rem;
}

.mem__scroll {
  overflow-x: auto;
}

.mem__table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.84rem;
}

.mem__table th {
  text-align: left;
  font-size: 0.62rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-muted);
  font-weight: 700;
  padding: 4px 10px 6px;
  border-bottom: 1px solid var(--color-line);
}

.mem__table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--color-line-soft);
  vertical-align: middle;
}

.mem__row {
  cursor: pointer;
}

.mem__row:hover td {
  background: var(--color-surface);
}

.mem__row:hover .mem__name--link {
  text-decoration-color: var(--color-accent-600);
}

.mem__name--link {
  text-decoration: underline;
  text-decoration-style: dotted;
  text-decoration-color: var(--color-line);
  text-underline-offset: 3px;
}

.mem__chevcell {
  width: 24px;
  padding-right: 0;
}

.mem__rowchev {
  display: inline-block;
  font-size: 0.6rem;
  color: var(--color-muted);
  transition: transform 0.12s;
}

.mem__rowchev--open {
  transform: rotate(90deg);
}

.mem__mut {
  color: var(--color-muted);
}

.mem__num {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.mem__hiddentag {
  font-size: 0.64rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: oklch(0.5 0.13 60);
  margin-left: 8px;
}

.mem__filter {
  font: inherit;
  font-size: 0.82rem;
  padding: 0.38rem 0.5rem;
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--color-ink);
}

.mem__detailtr > td {
  background: var(--color-surface-sunk, var(--color-surface-soft));
  padding: 0;
}

.mem__lvl {
  font-size: 0.78rem;
  color: var(--color-muted);
  white-space: nowrap;
}

.mem__lvl--el {
  color: var(--color-ink);
  font-weight: 650;
}

.mem__lvl--none {
  color: var(--color-danger-500);
  font-weight: 650;
}

.mem__extrow {
  margin: 0 0 0.6rem;
}

.mem__extlink {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--color-accent-700);
  text-decoration: none;
}

.mem__extlink:hover {
  text-decoration: underline;
}

.mem__name {
  font-weight: 600;
  color: var(--color-ink);
}

.mem__hint {
  font-size: 0.74rem;
  color: var(--color-muted);
}

.mem__chip {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-ink-soft);
  border: 1px solid var(--color-line);
  border-radius: 999px;
  padding: 2px 9px;
  background: var(--color-surface);
  white-space: nowrap;
}

.mem__chip--none {
  color: var(--color-danger-500);
  border-color: oklch(0.85 0.06 20);
}

.mem__chev {
  width: 15px;
  height: 15px;
  color: var(--color-muted);
  flex: none;
  transition: transform 140ms var(--ease-out);
}

.mem__chev--open {
  transform: rotate(180deg);
}

.mem__detail {
  border-bottom: 1px solid var(--color-line-soft);
  background: var(--color-surface-soft);
  padding: 0.8rem 0.9rem;
}

.mem__detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.9rem;
}

.mem__block-h {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  margin: 0 0 0.4rem;
}

.mem__dl {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.mem__dl > div {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}

.mem__dl dt {
  font-size: 0.74rem;
  color: var(--color-muted);
  width: 92px;
  flex: none;
}

.mem__dl dd {
  font-size: 0.85rem;
  color: var(--color-ink);
  margin: 0;
  min-width: 0;
}

.mem__email {
  overflow-wrap: anywhere;
}

.mem__select {
  font: inherit;
  font-size: 0.8rem;
  padding: 0.25rem 0.4rem;
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-surface);
}

.mem__quals {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.mem__qualrow {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  font-size: 0.84rem;
  color: var(--color-ink);
  padding: 0.15rem 0;
}

.mem__qualsrc {
  font-size: 0.68rem;
  color: var(--color-muted);
  padding-left: 1.35rem;
}

.mem__qualsrc--override {
  color: oklch(0.5 0.13 60);
  font-weight: 600;
}

.mem__chip--hidden {
  color: oklch(0.5 0.13 60);
  border-color: oklch(0.88 0.05 60);
  background: var(--color-warning-50, oklch(0.98 0.02 85));
}

.mem__hidebtn {
  font: inherit;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--color-ink-soft);
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 7px;
  padding: 0.3rem 0.7rem;
  cursor: pointer;
}

.mem__hidebtn:hover {
  border-color: var(--color-muted-soft);
}

.mem__units {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(74px, 1fr));
  gap: 0.25rem;
}

.mem__check {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.82rem;
  color: var(--color-ink-soft);
}

.mem__note-sm {
  font-size: 0.72rem;
  color: var(--color-muted);
  margin: 0 0 0.4rem;
}

.mem__detail-foot {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin-top: 0.8rem;
  flex-wrap: wrap;
}

.mem__saved {
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-success-500);
}

.mem__save {
  font: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  padding: 0.32rem 0.9rem;
  border: 0;
  border-radius: 7px;
  background: var(--color-brand-700);
  color: white;
  cursor: pointer;
  margin-left: auto;
}

.mem__note {
  font-size: 0.78rem;
  color: var(--color-muted);
  margin-top: 0.8rem;
}

.mem__block--notify {
  margin-top: 0.9rem;
}

.mem__ntable {
  border-collapse: collapse;
  font-size: 0.82rem;
  margin-top: 0.4rem;
}

.mem__ntable th {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-muted);
  padding: 0.25rem 0.9rem 0.25rem 0;
  text-align: center;
}

.mem__ntable td {
  padding: 0.28rem 0.9rem 0.28rem 0;
  border-top: 1px solid var(--color-line-soft);
  text-align: center;
}

.mem__ntable td.mem__ntype {
  text-align: left;
  color: var(--color-ink-soft);
  padding-right: 1.2rem;
}

.mem__ntable input[type='checkbox']:disabled {
  opacity: 0.4;
}

.mem__cred-warn {
  font-size: 0.74rem;
  color: oklch(0.45 0.12 60);
  background: oklch(0.975 0.03 85);
  border: 1px solid oklch(0.85 0.08 85);
  border-radius: 6px;
  padding: 4px 8px;
  margin: 0.3rem 0 0;
  max-width: 280px;
}
.mem__cred-warn b { color: oklch(0.35 0.12 55); }
.mem__cred-src {
  font-size: 0.72rem;
  color: var(--color-muted);
  margin: 0.25rem 0 0;
  max-width: 260px;
  line-height: 1.35;
}

/* ── Phone: member rows become cards (Justin, 2026-12-09 mobile pass
   #1) — chevron + name + access pill, then credential/employment,
   then phone. The expanded detail stacks full-width (its grid is
   already auto-fit). */
@media (max-width: 767px) {
  .mem__table,
  .mem__table tbody {
    display: block;
  }
  .mem__table > thead {
    display: none;
  }
  .mem__table td {
    display: block;
    padding: 0;
    border: none;
  }
  .mem__table tbody tr.mem__row {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 4px 10px;
    align-items: center;
    margin-bottom: 8px;
    padding: 11px 13px;
    border: 1px solid var(--color-line);
    border-radius: 10px;
    background: var(--color-surface);
  }
  .mem__chevcell {
    grid-column: 1;
    grid-row: 1 / 4;
    align-self: center;
    width: auto;
  }
  .mem__c-name {
    grid-column: 2;
    grid-row: 1;
  }
  .mem__c-acc {
    grid-column: 3;
    grid-row: 1;
    justify-self: end;
  }
  .mem__c-cred {
    grid-column: 2;
    grid-row: 2;
    font-size: 11.5px;
  }
  .mem__c-empl {
    grid-column: 3;
    grid-row: 2;
    justify-self: end;
    font-size: 11.5px;
  }
  .mem__num {
    grid-column: 2;
    grid-row: 3;
    font-size: 11.5px;
  }
  .mem__detailtr {
    display: block;
    margin: -4px 0 10px;
  }
  .mem__detailtr > td {
    display: block;
    padding: 0;
  }
  /* The nested notification matrix keeps the global scroll fallback. */
  .mem__ntable {
    display: block;
    overflow-x: auto;
  }
}
</style>
