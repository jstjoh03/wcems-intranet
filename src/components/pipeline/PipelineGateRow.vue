<script setup lang="ts">
import { ref, watch } from 'vue'
import type { GateItem } from '@/constants/pipelineGates'

/**
 * One credentialing-gate line: status icon · label · evidence value.
 * Editable mode (pipeline editors only) turns the icon into a
 * click-to-cycle control (→ complete → n/a → pending) and gives
 * metric gates a small evidence input ("3.7 / 3.5", "8 / 10").
 */

const props = defineProps<{
  item: GateItem
  editable: boolean
  /** Why the row is read-only for someone who could otherwise edit —
   *  clicking the circle then emits 'locked' instead of doing nothing
   *  (Justin, 2026-12-08: dead circles read as a broken check-off). */
  lockedHint?: string
}>()

const emit = defineEmits<{
  (e: 'cycle'): void
  (e: 'set-value', value: string): void
  (e: 'locked'): void
}>()

const draft = ref(props.item.value ?? '')
watch(
  () => props.item.value,
  (v) => {
    draft.value = v ?? ''
  },
)

function commitValue() {
  const v = draft.value.trim()
  if (v !== (props.item.value ?? '')) emit('set-value', v)
}

function fmtDate(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function icon(): string {
  switch (props.item.status) {
    case 'complete':
      return '✓'
    case 'na':
      return '–'
    default:
      return '' // pending/untracked: an empty circle reads as "to do"
  }
}
</script>

<template>
  <div class="gate" :class="{ 'gate--untracked': item.status === 'untracked' }">
    <button
      v-if="editable && item.kind !== 'access'"
      type="button"
      class="gate__ic"
      :class="`gate__ic--${item.status}`"
      :title="`Mark (now: ${item.status === 'untracked' ? 'to do' : item.status})`"
      @click="emit('cycle')"
    >
      {{ icon() }}
    </button>
    <button
      v-else-if="lockedHint"
      type="button"
      class="gate__ic gate__ic--locked"
      :class="`gate__ic--${item.status}`"
      :title="lockedHint"
      @click="emit('locked')"
    >
      {{ icon() }}
    </button>
    <span v-else class="gate__ic" :class="`gate__ic--${item.status}`">{{ icon() }}</span>

    <span class="gate__label">
      <span class="gate__name">{{ item.label }}</span>
      <span v-if="item.hint" class="gate__hint">{{ item.hint }}</span>
    </span>

    <input
      v-if="editable && item.kind === 'metric'"
      v-model="draft"
      class="gate__input"
      type="text"
      placeholder="value"
      @blur="commitValue"
      @keydown.enter="($event.target as HTMLInputElement).blur()"
    />
    <input
      v-else-if="editable && item.kind === 'date'"
      v-model="draft"
      class="gate__input gate__input--date"
      type="date"
      @change="commitValue"
    />
    <span v-else class="gate__value">
      <template v-if="item.status === 'untracked'">to do</template>
      <template v-else-if="item.status === 'na'">n/a</template>
      <template v-else-if="item.kind === 'date' && item.value">{{ fmtDate(item.value) }}</template>
      <template v-else>{{ item.value || item.completedAt || (item.status === 'complete' ? 'done' : 'pending') }}</template>
    </span>
  </div>
</template>

<style scoped>
.gate {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--color-line-soft);
  font-size: 13px;
  color: var(--color-ink);
}
.gate:last-child {
  border-bottom: none;
}
.gate--untracked {
  color: var(--color-muted-soft);
}
.gate__ic {
  flex-shrink: 0;
  margin-top: 1px;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  /* Unchecked circles must read as open boxes at a glance — the old
     hairline var(--color-line) border all but vanished (Justin,
     2026-12-02). */
  border: 2px solid color-mix(in oklab, var(--color-muted) 55%, var(--color-surface));
  background: var(--color-surface);
  color: var(--color-muted);
}
button.gate__ic {
  cursor: pointer;
}
button.gate__ic--locked {
  cursor: help;
}
button.gate__ic:hover {
  border-color: var(--color-accent-600);
}
.gate__ic--complete {
  background: var(--color-success-50);
  border-color: var(--color-success-500);
  color: var(--color-success-500);
}
.gate__ic--pending {
  border-style: solid;
  background: color-mix(in oklab, var(--color-muted) 8%, var(--color-surface));
}
.gate__ic--untracked {
  border-style: dashed;
  border-color: color-mix(in oklab, var(--color-muted) 45%, var(--color-surface));
}
.gate__ic--na {
  background: var(--color-surface-soft);
}
.gate__label {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.gate__name {
  font-weight: 550;
  line-height: 1.35;
}
.gate--untracked .gate__name {
  font-weight: 450;
}
/* The hint sits on its own line — inline it crowded long labels
   ("open book: protocol book + Handtevy · 2 hr 30 min · 85%"). */
.gate__hint {
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-muted-soft);
}
/* Portal sans everywhere — the mono evidence values read as a
   different product (Justin, 2026-12-02). */
.gate__value {
  font-family: var(--font-sans);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--color-muted);
  white-space: nowrap;
  margin-top: 3px;
}
.gate__input {
  width: 90px;
  font-family: var(--font-sans);
  font-size: 11.5px;
  padding: 3px 8px;
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--color-ink);
}
.gate__input:focus {
  outline: none;
  border-color: var(--color-accent-600);
}
.gate__input--date {
  width: 140px;
  font-family: var(--font-sans);
}
</style>
