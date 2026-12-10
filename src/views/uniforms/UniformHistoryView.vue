<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { ChevronDown, ExternalLink } from 'lucide-vue-next'
import { useUniforms, fmtMoney, fmtOrderDate, type UniformOrder } from '@/composables/useUniforms'
import UniformOrderTracker from '@/components/uniforms/UniformOrderTracker.vue'

/**
 * Uniform order history (ported from the legacy PWA, 2026-12-02):
 * year tabs, expandable orders, line-item statuses + tracking.
 */

const uni = useUniforms()
onMounted(() => uni.load())

const currentYear = new Date().getFullYear()
const selectedYear = ref(currentYear)
const expandedId = ref<string | null>(null)

const years = computed(() => {
  const ys = new Set(uni.myOrders.value.map((o) => new Date(o.created_at).getFullYear()))
  ys.add(currentYear)
  return [...ys].sort((a, b) => b - a)
})
const filtered = computed(() =>
  uni.myOrders.value.filter((o) => new Date(o.created_at).getFullYear() === selectedYear.value),
)

function toggle(id: string) {
  expandedId.value = expandedId.value === id ? null : id
}
function confirmedTotal(o: UniformOrder): number {
  return o.uniform_order_items.reduce((s, i) => {
    if (i.final_price != null) return s + Number(i.final_price)
    if (o.type === 'reimbursement' && i.amount != null) return s + Number(i.amount)
    return s
  }, 0)
}
const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending', ordered: 'Ordered', received: 'At admin', embroidery: 'At embroidery',
  ready: 'Ready', out: 'Out for delivery', notified: 'Ready for pickup',
  delivered: 'Delivered', approved: 'Approved', issued: 'Paid', denied: 'Denied', cancelled: 'Cancelled',
}

const confirming = ref<string | null>(null)
async function confirmReceipt(o: UniformOrder) {
  confirming.value = o.id
  const err = await uni.confirmDelivery(o.id)
  confirming.value = null
  if (err) window.alert(err)
}
</script>

<template>
  <div class="uhs">
    <nav class="uhs__crumbs">
      <RouterLink to="/uniforms" class="uhs__crumb">Uniforms</RouterLink>
      <span class="uhs__crumb-sep">/</span>
      <span class="uhs__crumb uhs__crumb--here">Order history</span>
    </nav>

    <h1 class="uhs__title display">Your Orders</h1>

    <div class="uhs__years">
      <button
        v-for="y in years"
        :key="y"
        type="button"
        class="uhs__year"
        :class="{ 'uhs__year--on': selectedYear === y }"
        @click="selectedYear = y"
      >{{ y }}</button>
    </div>

    <p v-if="filtered.length === 0" class="uhs__empty">No orders for {{ selectedYear }}.</p>

    <div v-else class="uhs__list">
      <div v-for="o in filtered" :key="o.id" class="uhs__order">
        <button type="button" class="uhs__order-hd" @click="toggle(o.id)">
          <span class="uhs__type" :class="`uhs__type--${o.type}`">{{ o.type === 'request' ? 'Galls' : 'Reimburse' }}</span>
          <div class="uhs__order-meta">
            <span class="uhs__order-date">{{ fmtOrderDate(o.created_at) }}</span>
            <span v-if="o.notes" class="uhs__order-note">{{ o.notes }}</span>
          </div>
          <span class="uhs__status" :class="`uhs__status--${o.status}`">{{ STATUS_LABELS[o.status] ?? o.status }}</span>
          <ChevronDown :size="15" class="uhs__chev" :class="{ 'uhs__chev--open': expandedId === o.id }" />
        </button>

        <div v-if="expandedId === o.id" class="uhs__body">
          <UniformOrderTracker
            v-if="o.type === 'request'"
            :order="o"
            :can-confirm="true"
            :confirming="confirming === o.id"
            @confirm="confirmReceipt(o)"
          />
          <p v-if="o.denial_reason" class="uhs__denial">{{ o.denial_reason }}</p>
          <div v-for="i in o.uniform_order_items" :key="i.id" class="uhs__item">
            <div class="uhs__item-top">
              <div class="uhs__item-info">
                <span class="uhs__item-name">{{ i.item_name }}</span>
                <div class="uhs__item-chips">
                  <span v-if="i.size" class="uhs__chip">{{ i.size }}</span>
                  <span v-if="i.qty > 1" class="uhs__chip">Qty {{ i.qty }}</span>
                  <span v-if="i.jacket_benefit" class="uhs__chip uhs__chip--gold">½ company-paid</span>
                  <span v-if="i.tracking_number" class="uhs__chip">{{ i.tracking_number }}</span>
                </div>
              </div>
              <div class="uhs__item-right">
                <span v-if="i.final_price != null" class="uhs__price">${{ fmtMoney(i.final_price) }}</span>
                <span v-else-if="i.amount != null" class="uhs__price uhs__price--req">${{ fmtMoney(i.amount) }}</span>
                <span class="uhs__status uhs__status--sm" :class="`uhs__status--${i.status}`">{{ STATUS_LABELS[i.status] ?? i.status }}</span>
              </div>
            </div>
            <a v-if="i.item_url" :href="i.item_url" target="_blank" rel="noopener" class="uhs__item-link">
              View on Galls <ExternalLink :size="10" />
            </a>
            <p v-if="i.denial_reason" class="uhs__denial uhs__denial--item">{{ i.denial_reason }}</p>
          </div>
          <div v-if="confirmedTotal(o) > 0" class="uhs__total">
            <span>{{ o.status === 'approved' || o.status === 'issued' ? 'Approved total' : 'Confirmed so far' }}</span>
            <b>${{ fmtMoney(confirmedTotal(o)) }}</b>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.uhs { max-width: 720px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .uhs { padding: 24px 32px 80px; } }

.uhs__crumbs { display: flex; gap: 7px; font-size: 12px; margin-bottom: 10px; }
.uhs__crumb { color: var(--color-muted); text-decoration: none; }
.uhs__crumb--here { color: var(--color-ink); font-weight: 600; }
.uhs__crumb-sep { color: var(--color-line); }
.uhs__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); margin-bottom: 14px; }

.uhs__years { display: flex; gap: 6px; margin-bottom: 16px; }
.uhs__year {
  font: inherit; font-size: 12.5px; font-weight: 600; color: var(--color-ink-soft);
  background: var(--color-surface); border: 1px solid var(--color-line); border-radius: 2px;
  padding: 6px 13px; cursor: pointer;
}
.uhs__year--on { background: var(--color-ink); border-color: var(--color-ink); color: var(--color-surface); }
.uhs__empty { padding: 30px 0; font-size: 13px; color: var(--color-muted); }

.uhs__list { display: flex; flex-direction: column; gap: 8px; }
.uhs__order { border: 1px solid var(--color-line); background: var(--color-surface); }
.uhs__order-hd {
  width: 100%; display: flex; align-items: center; gap: 12px; font: inherit; text-align: left;
  background: none; border: none; padding: 12px 14px; cursor: pointer;
}
.uhs__type { font-size: 10px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; padding: 3px 8px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); flex-shrink: 0; }
.uhs__type--request { border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); color: #8a6a1d; }
.uhs__order-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.uhs__order-date { font-size: 13px; font-weight: 600; color: var(--color-ink); }
.uhs__order-note { font-size: 11.5px; color: var(--color-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.uhs__chev { color: var(--color-muted); transition: transform 150ms; flex-shrink: 0; }
.uhs__chev--open { transform: rotate(180deg); }

.uhs__status { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); flex-shrink: 0; }
.uhs__status--sm { padding: 2px 7px; }
.uhs__status--pending { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); }
.uhs__status--ordered, .uhs__status--received, .uhs__status--notified { color: #1b4d8a; border-color: color-mix(in oklab, #1b4d8a 35%, var(--color-surface)); }
.uhs__status--delivered, .uhs__status--approved, .uhs__status--issued { color: #1d6b3a; border-color: color-mix(in oklab, #1d6b3a 35%, var(--color-surface)); }
.uhs__status--denied, .uhs__status--cancelled { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 35%, var(--color-surface)); }

.uhs__body { border-top: 1px solid var(--color-line-soft); padding: 4px 14px 12px; }
.uhs__item { padding: 10px 0; border-bottom: 1px solid var(--color-line-soft); }
.uhs__item:last-of-type { border-bottom: none; }
.uhs__item-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.uhs__item-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.uhs__item-name { font-size: 13px; font-weight: 600; color: var(--color-ink); }
.uhs__item-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.uhs__chip { font-size: 10.5px; color: var(--color-ink-soft); border: 1px solid var(--color-line); border-radius: 20px; padding: 1px 8px; }
.uhs__chip--gold { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); }
.uhs__item-right { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex-shrink: 0; }
.uhs__price { font-size: 13px; font-weight: 700; color: var(--color-ink); }
.uhs__price--req { font-weight: 400; color: var(--color-ink-soft); }
.uhs__item-link { display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 11.5px; color: var(--color-muted); text-decoration: none; }
.uhs__item-link:hover { color: var(--color-ink); }
.uhs__denial { font-size: 12px; color: #8a2b2b; margin: 8px 0 0; }
.uhs__denial--item { margin: 6px 0 0; }
.uhs__total { display: flex; justify-content: space-between; align-items: baseline; padding-top: 10px; border-top: 1px solid var(--color-line); font-size: 12px; color: var(--color-ink-soft); }
.uhs__total b { font-size: 15px; color: var(--color-ink); }
</style>
