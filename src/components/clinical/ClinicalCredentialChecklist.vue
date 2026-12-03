<script setup lang="ts">
import { computed } from 'vue'
import { Check } from 'lucide-vue-next'
import { useClinical } from '@/composables/useClinical'
import {
  activeTransitionFor,
  gateItemsFor,
  GATE_SECTIONS,
  petitionItemsFor,
  TRANSITIONS,
} from '@/constants/pipelineGates'
import type { PipelinePerson } from '@/types'

/**
 * Read-only mirror of the credentialing checklist in the employee's
 * clinical file. The ONE working list lives on the FTEP pipeline's
 * trainee card (Justin, 2026-12-02: "I want only 1 place to check
 * these things off") — this renders the exact same items, grouped by
 * the printed checklist's A/B/C sections, and never writes.
 */

const props = defineProps<{ person: PipelinePerson }>()
const emit = defineEmits<{ megacode: [] }>()

const { gatesFor, gateStatsFor } = useClinical()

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
      Mirror of the credentialing checklist — check-offs happen in one place, on the FTEP
      pipeline's trainee card.
    </div>
    <template v-for="sec in sections" :key="sec.key">
      <div v-if="sec.label" class="cc__sec">{{ sec.label }}</div>
      <div v-for="r in sec.items" :key="r.key" class="cc__row">
        <span
          class="cc__tick"
          :class="{ 'cc__tick--done': r.status === 'complete' || r.status === 'na' }"
        >
          <Check v-if="r.status === 'complete' || r.status === 'na'" :size="12" :stroke-width="3" />
        </span>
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
