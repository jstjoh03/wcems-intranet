<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { useClinical } from '@/composables/useClinical'
import { usePipeline } from '@/composables/usePipeline'
import {
  activeTransitionFor,
  gateItemsFor,
  GATE_SECTIONS,
  petitionItemsFor,
  TRANSITIONS,
  type GateItem,
} from '@/constants/pipelineGates'
import type { PipelinePerson } from '@/types'

/**
 * The credentialing checklist in the employee's clinical file. Was a
 * read-only mirror of the FTEP trainee card (2026-12-02 one-place
 * rule), but closing out a file from here kept dead-ending the CDO
 * (Justin, 2026-12-08: "still is not allowing me to check off") — so
 * editors can now check off HERE too, with the exact same writes the
 * card makes. Both surfaces stay live; the pipeline modal remains the
 * read-only one.
 */

const props = defineProps<{ person: PipelinePerson }>()
const emit = defineEmits<{ megacode: [] }>()

const { gatesFor, gateStatsFor, canEdit } = useClinical()
const pipeline = usePipeline()
const gateError = ref<string | null>(null)
const busyKey = ref<string | null>(null)

/* Same cycle as the trainee card: (to do / pending) → complete → n/a →
   pending. Access-kind items don't exist on these tracks. */
async function cycleGate(item: GateItem) {
  if (!canEdit.value || !transition.value || item.kind === 'access') return
  gateError.value = null
  busyKey.value = item.key
  try {
    const next = item.status === 'complete' ? 'na' : item.status === 'na' ? 'pending' : 'complete'
    await pipeline.setGate(props.person.record.id, transition.value, item.key, next, item.value)
  } catch (err) {
    gateError.value = (err as Error).message
  } finally {
    busyKey.value = null
  }
}

const transition = computed(() => activeTransitionFor(props.person.record))

const items = computed(() => {
  if (!transition.value) return []
  return gateItemsFor(props.person.record, gatesFor(props.person.record.id), gateStatsFor(props.person))
})
const petitions = computed(() =>
  petitionItemsFor(props.person.record, gatesFor(props.person.record.id)),
)

const sections = computed(() => {
  const out = GATE_SECTIONS.map((s) => ({
    key: s.key as string,
    label: s.label,
    items: items.value.filter((i) => i.section === s.key),
  })).filter((s) => s.items.length > 0)
  const untagged = items.value.filter((i) => !i.section)
  if (untagged.length) out.push({ key: 'other', label: '', items: untagged })
  return out
})

const doneCount = computed(
  () =>
    items.value.filter((i) => i.status === 'complete' || i.status === 'na').length +
    petitions.value.filter((p) => p.status === 'complete').length,
)
const totalCount = computed(() => items.value.length + petitions.value.length)

function detail(i: { status: string; value: string | null; completedAt: string | null }): string {
  if (i.status === 'na') return 'n/a'
  const bits = [i.value, fmt(i.completedAt)].filter(Boolean)
  return bits.join(' · ')
}

function fmt(iso: string | null): string {
  if (!iso) return ''
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}
</script>

<template>
  <div v-if="transition && items.length" class="cc">
    <div class="cc__hd">
      <b>{{ person.fullName }}</b>
      <span class="cc__trans">{{ TRANSITIONS[transition].label }}</span>
      <span class="cc__count">{{ doneCount }} of {{ totalCount }}</span>
    </div>
    <div class="cc__sub">
      <template v-if="canEdit">
        Tap a box to check an item off — the same list the FTEP trainee card works from.
        Exams, mega codes, counts and signatures still verify themselves.
      </template>
      <template v-else>
        Credentialing checklist — items are checked off by the clinical department.
      </template>
    </div>
    <p v-if="gateError" class="cc__err">{{ gateError }}</p>
    <template v-for="sec in sections" :key="sec.key">
      <div v-if="sec.label" class="cc__sec">{{ sec.label }}</div>
      <div v-for="r in sec.items" :key="r.key" class="cc__row">
        <component
          :is="canEdit ? 'button' : 'span'"
          type="button"
          class="cc__tick"
          :class="{
            'cc__tick--done': r.status === 'complete' || r.status === 'na',
            'cc__tick--btn': canEdit,
          }"
          :disabled="busyKey === r.key"
          :title="canEdit ? `Mark (now: ${r.status === 'untracked' ? 'to do' : r.status})` : undefined"
          @click="canEdit ? cycleGate(r) : undefined"
        >
          <Check v-if="r.status === 'complete'" :size="12" :stroke-width="3" />
          <template v-else-if="r.status === 'na'">–</template>
        </component>
        <span class="cc__label" :class="{ 'cc__label--done': r.status === 'complete' }">
          {{ r.label }}
          <span v-if="r.hint" class="cc__hint">{{ r.hint }}</span>
        </span>
        <span class="cc__detail">
          <button
            v-if="r.key === 'mega_code' && r.status !== 'complete'"
            type="button"
            class="cc__lnk"
            @click="emit('megacode')"
          >Open the runner</button>
          <template v-else>{{ detail(r) }}</template>
        </span>
      </div>
      <div v-if="sec.key === 'verify' && petitions.length" class="cc__row cc__row--pets">
        <span class="cc__tick" :class="{ 'cc__tick--done': petitions.every((p) => p.status === 'complete') }">
          <Check v-if="petitions.every((p) => p.status === 'complete')" :size="12" :stroke-width="3" />
        </span>
        <span class="cc__label">Advancement recommendations on file (2 required)</span>
        <span class="cc__detail">
          <template v-for="(p, i) in petitions" :key="p.key">{{ i > 0 ? ' · ' : '' }}{{ p.label }}: {{ p.status === 'complete' ? (p.value || '✓') : '—' }}</template>
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cc {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-left: 3px solid var(--color-brand-700);
  border-radius: 14px;
  padding: 12px 16px;
  margin-bottom: 10px;
}
.cc__hd { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; font-size: 14px; color: var(--color-ink); }
.cc__trans {
  font-size: 10px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
  border-radius: 5px; padding: 2px 7px;
  background: oklch(0.93 0.02 260); color: oklch(0.35 0.07 260);
}
.cc__count { margin-left: auto; font-size: 12px; font-weight: 700; color: var(--color-muted); font-variant-numeric: tabular-nums; }
.cc__sub { font-size: 11px; color: var(--color-muted); margin: 3px 0 7px; }
.cc__sec {
  font-size: 10px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--color-brand-700); margin: 8px 0 2px;
}
.cc__row {
  display: flex; align-items: baseline; gap: 10px;
  padding: 6px 0; border-top: 1px solid var(--color-line-soft);
  font-size: 12.5px;
}
.cc__tick {
  flex-shrink: 0; width: 17px; height: 17px; border-radius: 5px;
  border: 1.5px solid var(--color-line); background: var(--color-surface);
  display: inline-flex; align-items: center; justify-content: center;
  color: #fff; align-self: center;
}
.cc__tick--done { background: var(--color-success-500); border-color: var(--color-success-500); }
button.cc__tick { cursor: pointer; padding: 0; font: inherit; font-size: 11px; font-weight: 700; }
button.cc__tick:hover { border-color: var(--color-accent-600); }
button.cc__tick--done:hover { border-color: var(--color-success-600, var(--color-success-500)); }
.cc__err { font-size: 11.5px; color: var(--color-danger-500, #8a2b2b); margin: 0 0 6px; }
.cc__label { color: var(--color-ink-soft); min-width: 0; }
.cc__label--done { color: var(--color-ink); }
.cc__hint { margin-left: 5px; font-size: 10.5px; color: var(--color-muted-soft); }
.cc__detail { margin-left: auto; font-size: 11px; color: var(--color-muted); font-variant-numeric: tabular-nums; text-align: right; flex-shrink: 0; max-width: 45%; }
.cc__lnk {
  background: none; border: 0; padding: 0; cursor: pointer;
  font-family: var(--font-sans); color: var(--color-brand-600); font-size: 11.5px; font-weight: 650;
  text-decoration: underline dotted var(--color-line); text-underline-offset: 3px;
}
.cc__lnk:hover { color: var(--color-ink); }
</style>
