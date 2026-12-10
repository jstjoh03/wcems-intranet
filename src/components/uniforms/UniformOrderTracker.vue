<script setup lang="ts">
import { computed } from 'vue'
import { Check } from 'lucide-vue-next'
import type { UniformOrder } from '@/composables/useUniforms'

/**
 * Order progress tracker (Justin, 2026-12-10) — the Amazon/Domino's-style
 * stepper for a Galls request, drawn from the order's items. Steps adapt
 * to the fulfillment lane: office-stock items skip the Galls legs, and
 * the embroidery step only appears when something actually goes out for
 * embroidery. Emits 'confirm' when the employee taps the receipt button.
 */
const props = defineProps<{
  order: UniformOrder
  /** Show the explicit "I received my items" button (employee view). */
  canConfirm?: boolean
  confirming?: boolean
}>()
const emit = defineEmits<{ (e: 'confirm'): void }>()

const ORDER_RANK: Record<string, number> = {
  pending: 0, ordered: 1, received: 2, embroidery: 3, ready: 4, out: 5, notified: 4, delivered: 6,
}

const openItems = computed(() =>
  props.order.uniform_order_items.filter((i) => !['denied', 'cancelled'].includes(i.status)),
)
const allClosed = computed(() => openItems.value.length === 0)

const hasGalls = computed(() => openItems.value.some((i) => (i.fulfillment ?? 'galls') === 'galls'))
const hasEmbroidery = computed(() =>
  openItems.value.some(
    (i) => i.fulfillment === 'office_embroidery' || (i.fulfillment ?? 'galls') === 'galls',
  ),
)
/** The slowest open item sets the order's position. */
const progress = computed(() => {
  if (!openItems.value.length) return 0
  return Math.min(...openItems.value.map((i) => ORDER_RANK[i.status] ?? 0))
})

interface Step { key: string; label: string; rank: number; stamp?: string | null }
const steps = computed<Step[]>(() => {
  const s: Step[] = [{ key: 'requested', label: 'Requested', rank: 0, stamp: props.order.created_at }]
  if (hasGalls.value) {
    s.push({ key: 'ordered', label: 'Ordered', rank: 1 })
    s.push({ key: 'received', label: 'At admin', rank: 2 })
  }
  if (hasEmbroidery.value) s.push({ key: 'embroidery', label: 'Embroidery', rank: 3 })
  s.push({ key: 'ready', label: 'Ready', rank: 4 })
  s.push({ key: 'out', label: 'Out for delivery', rank: 5, stamp: props.order.picked_up_at })
  s.push({ key: 'delivered', label: 'Delivered', rank: 6, stamp: props.order.delivery_confirmed_at })
  return s
})
function stepState(st: Step): 'done' | 'now' | 'todo' {
  if (st.rank < progress.value || (st.rank === 6 && progress.value >= 6)) return 'done'
  /* "now" = the furthest completed-or-current stage */
  const idx = steps.value.findIndex((x) => x.rank > progress.value)
  const nowRank = idx === -1 ? 6 : steps.value[Math.max(0, idx - 1)].rank
  return st.rank === nowRank ? 'now' : st.rank < nowRank ? 'done' : 'todo'
}
function fmtStamp(iso?: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
const showConfirm = computed(
  () => !!props.canConfirm && !!props.order.picked_up_at && !props.order.delivery_confirmed_at,
)
</script>

<template>
  <div class="uot">
    <div v-if="allClosed" class="uot__closed">This order was denied or cancelled.</div>
    <template v-else>
      <ol class="uot__track">
        <li v-for="(st, n) in steps" :key="st.key" class="uot__step" :class="`uot__step--${stepState(st)}`">
          <span v-if="n" class="uot__link" :class="{ 'uot__link--done': stepState(st) !== 'todo' }"></span>
          <span class="uot__dot">
            <Check v-if="stepState(st) === 'done'" :size="11" />
          </span>
          <span class="uot__lbl">{{ st.label }}</span>
          <span v-if="st.stamp" class="uot__stamp">{{ fmtStamp(st.stamp) }}</span>
        </li>
      </ol>

      <p v-if="order.picked_up_at && !order.delivery_confirmed_at" class="uot__pickup">
        Picked up by <b>{{ order.picked_up_by || 'a supervisor' }}</b> on {{ fmtStamp(order.picked_up_at) }} —
        headed your way.
      </p>
      <p v-else-if="order.delivery_confirmed_at" class="uot__pickup uot__pickup--done">
        Delivered · confirmed {{ fmtStamp(order.delivery_confirmed_at) }}
      </p>
      <p v-else-if="order.pickup_preference === 'self'" class="uot__pickup">
        You chose to pick this order up from EMS Admin yourself — you'll be notified when it's ready.
      </p>

      <button
        v-if="showConfirm"
        type="button"
        class="uot__confirm"
        :disabled="confirming"
        @click="emit('confirm')"
      >
        <Check :size="15" /> {{ confirming ? 'Confirming…' : 'I received my items — confirm delivery' }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.uot { padding: 12px 2px 4px; }
.uot__closed { font-size: 12.5px; color: #8a2b2b; }

.uot__track {
  list-style: none; margin: 0 0 4px; padding: 0;
  display: flex; align-items: flex-start;
}
.uot__step {
  position: relative; flex: 1; min-width: 0;
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding-top: 2px;
}
.uot__link {
  position: absolute; top: 10px; right: 50%; width: 100%; height: 2px;
  background: var(--color-line, #e1e4ea); z-index: 0;
}
.uot__link--done { background: #182644; }
.uot__dot {
  position: relative; z-index: 1;
  width: 18px; height: 18px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--color-surface, #fff); border: 2px solid var(--color-line, #d7dbe3);
  color: #fff;
}
.uot__step--done .uot__dot { background: #182644; border-color: #182644; }
.uot__step--now .uot__dot {
  border-color: #a8842c; box-shadow: 0 0 0 3px color-mix(in oklab, #a8842c 25%, transparent);
}
.uot__step--now .uot__dot::after {
  content: ''; width: 7px; height: 7px; border-radius: 50%; background: #a8842c;
}
.uot__lbl {
  font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
  color: var(--color-muted, #8a909c); text-align: center; line-height: 1.25; padding: 0 2px;
}
.uot__step--done .uot__lbl, .uot__step--now .uot__lbl { color: #182644; }
.uot__stamp { font-size: 10px; color: var(--color-muted, #8a909c); }

.uot__pickup { margin: 8px 0 0; font-size: 12.5px; color: var(--color-ink-soft, #3a4150); }
.uot__pickup b { color: #182644; }
.uot__pickup--done { color: #1d6b3a; }

.uot__confirm {
  margin-top: 10px; display: inline-flex; align-items: center; gap: 7px;
  font: inherit; font-size: 13.5px; font-weight: 700; color: #fff;
  background: #1d6b3a; border: none; border-radius: 7px; padding: 11px 18px; cursor: pointer;
}
.uot__confirm:disabled { opacity: 0.6; cursor: default; }

@media (max-width: 480px) {
  .uot__lbl { font-size: 9px; }
}
</style>
