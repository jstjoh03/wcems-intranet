<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { CalendarPlus, Download, X } from 'lucide-vue-next'
import { useTestSchedules, type ShiftDay, type TestSchedule } from '@/composables/useTestSchedules'
import { buildEventIcs, downloadIcs } from '@/lib/ics'
import { TRANSITIONS } from '@/constants/pipelineGates'
import type { FtepTimeline } from '@/composables/useFtepTimeline'
import type { PipelinePerson } from '@/types'

/**
 * Schedule a credentialing test from the portal (Justin, 2026-12-08).
 * All testing happens while the employee is on shift, so the date
 * picker is the trainee's actual upcoming shift days (rotation +
 * pickups/trades, minus time off) from user_shift_days(). The saved
 * schedule links to Outlook via a downloadable .ics the organizer can
 * save and invite from; the trainee sees it on My Progress.
 */

const props = defineProps<{
  person: PipelinePerson
  timeline: FtepTimeline | null
}>()

const emit = defineEmits<{ close: [] }>()

const ts = useTestSchedules()
const days = ref<ShiftDay[]>([])
const existing = ref<TestSchedule[]>([])
const loading = ref(true)
const saved = ref<TestSchedule | null>(null)

const kind = ref<TestSchedule['kind']>('credentialing')
const picked = ref<string | null>(null)
const startTime = ref('09:00')
const endTime = ref('10:30')
const note = ref('')

const transition = computed(() => props.timeline?.transition ?? 'P1C_P1')
const transitionLabel = computed(() => TRANSITIONS[transition.value]?.label ?? transition.value)
const toLabel = computed(() => TRANSITIONS[transition.value]?.toLabel ?? '')

const estEligible = computed(() => props.timeline?.estTestStd ?? null)

/** Chip styling hint: on/after the standard-pace estimate = ready. */
function dayClass(d: ShiftDay): string {
  if (!estEligible.value) return ''
  return d.workDate >= estEligible.value ? 'tsm__day--ready' : 'tsm__day--early'
}

function fmtDay(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

async function load() {
  loading.value = true
  const [d, ex] = await Promise.all([ts.shiftDays(props.person.userId, 45), ts.listFor(props.person.userId)])
  days.value = d
  existing.value = ex
  loading.value = false
}
watch(() => props.person.userId, load, { immediate: true })

const KIND_LABELS: Record<TestSchedule['kind'], string> = {
  credentialing: 'Credentialing test (protocol exam + megacode)',
  protocol_exam: 'Protocol exam only',
  megacode: 'Megacode only',
  other: 'Other',
}

async function save() {
  if (!picked.value) return
  const res = await ts.create({
    userId: props.person.userId,
    transition: transition.value,
    kind: kind.value,
    scheduledDate: picked.value,
    startTime: startTime.value,
    endTime: endTime.value,
    note: note.value,
  })
  if (res.ok) {
    saved.value = res.row
    existing.value = [...existing.value, res.row].sort((a, b) =>
      a.scheduledDate.localeCompare(b.scheduledDate),
    )
  }
}

function icsFor(row: TestSchedule) {
  const unit = days.value.find((d) => d.workDate === row.scheduledDate)?.unitCode
  const ics = buildEventIcs({
    uid: row.id,
    title: `${props.person.fullName} — ${toLabel.value ? `${toLabel.value} ` : ''}${
      row.kind === 'credentialing' ? 'credentialing test' : KIND_LABELS[row.kind].toLowerCase()
    }`,
    dateIso: row.scheduledDate,
    startTime: row.startTime,
    endTime: row.endTime,
    location: row.location,
    description: [
      `Transition: ${transitionLabel.value}`,
      unit ? `Trainee is on shift (${unit}) — coordinate release with the on-duty supervisor.` : '',
      row.note ?? '',
      'Scheduled from the WCEMS Employee Portal.',
    ]
      .filter(Boolean)
      .join('\n'),
  })
  downloadIcs(
    `test_${props.person.fullName.replace(/\s+/g, '-').toLowerCase()}_${row.scheduledDate}`,
    ics,
  )
}

async function cancelRow(row: TestSchedule) {
  if (await ts.cancel(row.id)) {
    existing.value = existing.value.filter((r) => r.id !== row.id)
    if (saved.value?.id === row.id) saved.value = null
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="tsm__scrim" @click.self="emit('close')">
      <div class="tsm" role="dialog" aria-modal="true">
        <div class="tsm__hd">
          <CalendarPlus :size="16" :stroke-width="2" />
          <b>Schedule test — {{ person.fullName }}</b>
          <span class="tsm__trans">{{ transitionLabel }}</span>
          <button type="button" class="tsm__x" @click="emit('close')"><X :size="16" /></button>
        </div>

        <div v-if="existing.length" class="tsm__existing">
          <div v-for="r in existing" :key="r.id" class="tsm__exrow">
            <b>{{ fmtDay(r.scheduledDate) }}</b> · {{ r.startTime }}–{{ r.endTime }} ·
            {{ KIND_LABELS[r.kind] }}
            <button type="button" class="tsm__lnk" @click="icsFor(r)">
              <Download :size="12" :stroke-width="2" /> Outlook invite (.ics)
            </button>
            <button type="button" class="tsm__lnk tsm__lnk--mut" @click="cancelRow(r)">cancel</button>
          </div>
        </div>

        <p v-if="estEligible" class="tsm__est">
          Estimated eligible (standard pace): <b>{{ fmtDay(estEligible) }}</b>
          <template v-if="timeline?.estTestMin"> · minimum {{ fmtDay(timeline.estTestMin) }}</template>
        </p>

        <p v-if="loading" class="tsm__muted">Reading the schedule…</p>
        <template v-else>
          <div class="tsm__lbl">On-shift days (next 45) — testing happens on duty</div>
          <div class="tsm__days">
            <button
              v-for="d in days"
              :key="d.workDate"
              type="button"
              class="tsm__day"
              :class="[dayClass(d), { 'tsm__day--on': picked === d.workDate }]"
              @click="picked = d.workDate"
            >
              <span>{{ fmtDay(d.workDate) }}</span>
              <span class="tsm__dayunit">{{ d.unitCode ?? '—' }}<template v-if="d.how !== 'rotation'"> · {{ d.how }}</template></span>
            </button>
          </div>
          <p v-if="days.length === 0" class="tsm__muted">
            No upcoming shift days found in the next 45 days — check their rotation seat.
          </p>

          <div class="tsm__form">
            <label class="tsm__f">
              <span class="tsm__lbl">What</span>
              <select v-model="kind">
                <option v-for="(label, k) in KIND_LABELS" :key="k" :value="k">{{ label }}</option>
              </select>
            </label>
            <label class="tsm__f">
              <span class="tsm__lbl">Start</span>
              <input v-model="startTime" type="time" />
            </label>
            <label class="tsm__f">
              <span class="tsm__lbl">End</span>
              <input v-model="endTime" type="time" />
            </label>
          </div>
          <label class="tsm__f">
            <span class="tsm__lbl">Note (shows on the trainee's My Progress and in the invite)</span>
            <input v-model="note" type="text" maxlength="200" placeholder="e.g. report to the training room at 0900" />
          </label>

          <div class="tsm__foot">
            <span v-if="ts.error.value" class="tsm__err">{{ ts.error.value }}</span>
            <span v-if="saved" class="tsm__ok">Scheduled — download the Outlook invite above.</span>
            <button type="button" class="btn btn-primary" :disabled="!picked || ts.busy.value" @click="save">
              {{ ts.busy.value ? 'Saving…' : 'Schedule' }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tsm__scrim {
  position: fixed;
  inset: 0;
  background: rgb(10 14 24 / 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 80;
  padding: 16px;
}
.tsm {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  width: min(560px, 100%);
  max-height: 86vh;
  overflow: auto;
  padding: 16px 18px;
}
.tsm__hd {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.tsm__trans {
  font-size: 12px;
  color: var(--color-text-muted);
}
.tsm__x {
  margin-left: auto;
  background: none;
  border: 0;
  cursor: pointer;
  color: var(--color-text-muted);
}
.tsm__existing {
  border: 1px solid var(--color-border);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
  font-size: 13px;
  display: grid;
  gap: 4px;
}
.tsm__exrow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tsm__lnk {
  background: none;
  border: 0;
  cursor: pointer;
  color: var(--color-brand-600);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.tsm__lnk--mut {
  color: var(--color-text-muted);
}
.tsm__est {
  font-size: 12.5px;
  color: var(--color-text-muted);
  margin: 0 0 8px;
}
.tsm__muted {
  font-size: 13px;
  color: var(--color-text-muted);
}
.tsm__lbl {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-muted);
  margin: 6px 0 4px;
  display: block;
}
.tsm__days {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.tsm__day {
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
  padding: 6px 10px;
  cursor: pointer;
  display: grid;
  text-align: left;
  font-size: 12.5px;
}
.tsm__dayunit {
  font-size: 11px;
  color: var(--color-text-muted);
}
.tsm__day--ready {
  border-color: var(--color-success, #2e7d4f);
}
.tsm__day--on {
  outline: 2px solid var(--color-brand-600);
}
.tsm__form {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.tsm__f {
  display: grid;
  gap: 2px;
  font-size: 13px;
  flex: 1;
  min-width: 120px;
}
.tsm__f select,
.tsm__f input {
  font: inherit;
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: 7px;
  background: var(--color-surface);
  color: inherit;
}
.tsm__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 12px;
}
.tsm__err {
  color: var(--color-danger, #b3261e);
  font-size: 12.5px;
}
.tsm__ok {
  color: var(--color-success, #2e7d4f);
  font-size: 12.5px;
}
</style>
