<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ShoppingBag, Receipt, Clock, Shield, Check, Truck } from 'lucide-vue-next'
import { useAuthStore } from '@/stores/auth'
import { useUniforms, fmtMoney, fmtOrderDate } from '@/composables/useUniforms'

/**
 * Uniform program home (Justin, 2026-12-02) — the standalone uniforms
 * PWA folded into the portal: allowance balance, the Chief's approved
 * jackets, recent submissions, and the doors into shop / reimburse /
 * history / admin.
 */

const auth = useAuthStore()
const uni = useUniforms()
onMounted(async () => {
  await uni.load()
  await uni.loadSupervisorDeliveries()
})

/* Orders of mine that a supervisor is carrying — surface the confirm
   button right on the landing page (flow v2, 2026-12-10). */
const awaitingMyConfirm = computed(() =>
  uni.myOrders.value.filter((o) => o.type === 'request' && o.picked_up_at && !o.delivery_confirmed_at),
)
const confirming = ref<string | null>(null)
async function confirmReceipt(id: string) {
  confirming.value = id
  const err = await uni.confirmDelivery(id)
  confirming.value = null
  if (err) window.alert(err)
}
function fmtShort(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : ''
}

const usedPct = computed(() => {
  const a = uni.account.value
  if (!a || !a.annual_allowance) return 0
  return Math.min(100, Math.max(0, (uni.usedAmount.value / a.annual_allowance) * 100))
})

const recent = computed(() => uni.myOrders.value.slice(0, 4))
const isUniformAdmin = computed(() => auth.isAdmin || !!uni.account.value?.is_admin)

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending', ordered: 'Ordered', received: 'At admin', embroidery: 'Embroidery',
  ready: 'Ready', out: 'Out for delivery', notified: 'Ready',
  delivered: 'Delivered', approved: 'Approved', issued: 'Paid', denied: 'Denied', cancelled: 'Cancelled',
}
</script>

<template>
  <div class="unh">
    <header class="unh__head">
      <div>
        <h1 class="unh__title display">Uniforms</h1>
        <p class="unh__sub">
          Order gear from Galls, submit reimbursements, and track your annual uniform allowance.
        </p>
      </div>
      <img src="/wcems-patch.png" alt="" class="unh__patch" />
    </header>

    <!-- An unlinked ADMIN still needs the admin tile below (Tori Bell,
         2026-12-04: hid the whole page and locked her out of the panel). -->
    <div v-if="uni.ready.value && !uni.account.value && !isUniformAdmin" class="unh__noacct">
      Your login isn't linked to a uniform account yet — check with admin to get your allowance set up.
    </div>

    <template v-else>
      <div v-if="uni.ready.value && !uni.account.value" class="unh__noacct">
        Your login isn't linked to a uniform account yet, so you have no allowance of your own — the
        admin panel below still works.
      </div>

      <!-- Deliveries waiting on MY confirmation (employee) -->
      <section v-for="o in awaitingMyConfirm" :key="o.id" class="unh__confirm">
        <Truck :size="17" class="unh__confirm-icon" />
        <div class="unh__confirm-body">
          <b>{{ o.picked_up_by || 'A supervisor' }}</b> picked up your uniform items on
          {{ fmtShort(o.picked_up_at) }} and is bringing them to you.
        </div>
        <button type="button" class="unh__confirm-btn" :disabled="confirming === o.id" @click="confirmReceipt(o.id)">
          <Check :size="14" /> {{ confirming === o.id ? 'Confirming…' : 'I received my items' }}
        </button>
      </section>

      <!-- Deliveries I'M carrying as a supervisor -->
      <section v-for="d in uni.supervisorDeliveries.value" :key="d.id" class="unh__confirm unh__confirm--sup">
        <Truck :size="17" class="unh__confirm-icon" />
        <div class="unh__confirm-body">
          You picked up uniform items for <b>{{ d.account?.name || 'an employee' }}</b> on
          {{ fmtShort(d.picked_up_at) }} — the order stays open under your name until it's confirmed delivered.
        </div>
        <button type="button" class="unh__confirm-btn" :disabled="confirming === d.id" @click="confirmReceipt(d.id)">
          <Check :size="14" /> {{ confirming === d.id ? 'Confirming…' : 'I delivered the items' }}
        </button>
      </section>

      <!-- Balance -->
      <section v-if="uni.account.value" class="unh__balance">
        <div class="unh__balance-main">
          <span class="unh__balance-label">Allowance remaining</span>
          <span class="unh__balance-amount">${{ fmtMoney(uni.account.value.current_balance) }}</span>
          <span class="unh__balance-of">of ${{ fmtMoney(uni.account.value.annual_allowance) }} · {{ uni.account.value.employee_type === 'full_time' ? 'full-time' : 'part-time' }}</span>
        </div>
        <div class="unh__balance-side">
          <div class="unh__balance-row">
            <span>Used</span><b>${{ fmtMoney(uni.usedAmount.value) }}</b>
          </div>
          <div class="unh__bar"><div class="unh__bar-fill" :style="{ width: usedPct + '%' }"></div></div>
          <p class="unh__balance-note">Balances reset each January 1 — unused allowance doesn't roll over.</p>
        </div>
      </section>

      <!-- Doors -->
      <nav class="unh__tiles">
        <RouterLink to="/uniforms/request" class="unh__tile">
          <ShoppingBag :size="18" class="unh__tile-icon" />
          <span class="unh__tile-label">Shop &amp; request</span>
          <span class="unh__tile-sub">Browse gear, build an order</span>
        </RouterLink>
        <RouterLink to="/uniforms/reimbursement" class="unh__tile">
          <Receipt :size="18" class="unh__tile-icon" />
          <span class="unh__tile-label">Reimbursement</span>
          <span class="unh__tile-sub">Submit a receipt</span>
        </RouterLink>
        <RouterLink to="/uniforms/history" class="unh__tile">
          <Clock :size="18" class="unh__tile-icon" />
          <span class="unh__tile-label">Order history</span>
          <span class="unh__tile-sub">Track your submissions</span>
        </RouterLink>
        <RouterLink v-if="isUniformAdmin" to="/uniforms/admin" class="unh__tile unh__tile--admin">
          <Shield :size="18" class="unh__tile-icon" />
          <span class="unh__tile-label">Admin panel</span>
          <span class="unh__tile-sub">Orders · employees · approved list</span>
        </RouterLink>
      </nav>

      <!-- What the allowance covers -->
      <section class="unh__section">
        <div class="unh__section-hd">
          <h2 class="unh__section-title">What your allowance covers</h2>
        </div>
        <p class="unh__covers-intro">
          Your annual allowance is for duty gear you can wear in the field:
        </p>
        <ul class="unh__covers">
          <li class="unh__covers-item"><Check :size="14" class="unh__covers-check" /> Boots</li>
          <li class="unh__covers-item"><Check :size="14" class="unh__covers-check" /> Pants — navy or black</li>
          <li class="unh__covers-item"><Check :size="14" class="unh__covers-check" /> Black belts</li>
          <li class="unh__covers-item"><Check :size="14" class="unh__covers-check" /> Jackets from the approved list</li>
        </ul>
        <p class="unh__covers-note">
          Think something else fits the criteria?
          <RouterLink to="/uniforms/request" class="unh__footnote-link">Paste the product link on the shop page</RouterLink>
          and submit it for approval. Hoodies, shorts, and items in colors outside the uniform policy won't be approved.
        </p>
      </section>

      <!-- Recent activity -->
      <section class="unh__section">
        <div class="unh__section-hd">
          <h2 class="unh__section-title">Recent activity</h2>
          <RouterLink to="/uniforms/history" class="unh__seeall">See all</RouterLink>
        </div>
        <p v-if="recent.length === 0" class="unh__empty">No submissions yet — start with a Galls request.</p>
        <div v-else class="unh__recent">
          <div v-for="o in recent" :key="o.id" class="unh__recent-row">
            <span class="unh__type" :class="`unh__type--${o.type}`">{{ o.type === 'request' ? 'Galls' : 'Reimburse' }}</span>
            <div class="unh__recent-meta">
              <span class="unh__recent-date">{{ fmtOrderDate(o.created_at) }}</span>
              <span class="unh__recent-items">{{ o.uniform_order_items.length }} item{{ o.uniform_order_items.length === 1 ? '' : 's' }}</span>
            </div>
            <span class="unh__status" :class="`unh__status--${o.status}`">{{ STATUS_LABELS[o.status] ?? o.status }}</span>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.unh { max-width: 860px; margin: 0 auto; padding: 24px 16px 80px; }
@media (min-width: 768px) { .unh { padding: 24px 32px 80px; } }

.unh__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
.unh__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.unh__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 520px; }
.unh__patch { height: 56px; width: auto; flex-shrink: 0; }

.unh__noacct { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13.5px; }

.unh__confirm {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  border: 1px solid color-mix(in oklab, #a8842c 45%, var(--color-surface));
  border-left: 3px solid #a8842c; background: color-mix(in oklab, #a8842c 7%, var(--color-surface));
  padding: 13px 16px; margin-bottom: 12px;
}
.unh__confirm--sup { border-color: color-mix(in oklab, #182644 35%, var(--color-surface)); border-left-color: #182644; background: color-mix(in oklab, #182644 5%, var(--color-surface)); }
.unh__confirm-icon { color: #8a6a1d; flex-shrink: 0; }
.unh__confirm--sup .unh__confirm-icon { color: #182644; }
.unh__confirm-body { flex: 1; min-width: 220px; font-size: 13px; color: var(--color-ink-soft); line-height: 1.5; }
.unh__confirm-body b { color: var(--color-ink); }
.unh__confirm-btn {
  display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12.5px; font-weight: 700;
  color: #fff; background: #1d6b3a; border: none; border-radius: 7px; padding: 9px 14px; cursor: pointer;
}
.unh__confirm-btn:disabled { opacity: 0.6; cursor: default; }

.unh__balance {
  display: flex; flex-wrap: wrap; gap: 20px 36px; align-items: center;
  border: 1px solid var(--color-line); border-left: 3px solid var(--color-ink);
  background: var(--color-surface); padding: 18px 20px; margin-bottom: 16px;
}
.unh__balance-main { display: flex; flex-direction: column; gap: 2px; }
.unh__balance-label { font-size: 10.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-muted); }
.unh__balance-amount { font-size: 32px; font-weight: 700; color: var(--color-ink); line-height: 1.1; }
.unh__balance-of { font-size: 12px; color: var(--color-muted); }
.unh__balance-side { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 6px; }
.unh__balance-row { display: flex; justify-content: space-between; font-size: 12.5px; color: var(--color-ink-soft); }
.unh__balance-row b { color: var(--color-ink); }
.unh__bar { height: 4px; background: var(--color-line-soft); border-radius: 2px; overflow: hidden; }
.unh__bar-fill { height: 100%; background: var(--color-ink); transition: width 600ms ease; }
.unh__balance-note { margin: 2px 0 0; font-size: 11.5px; color: var(--color-muted); }

.unh__tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; margin-bottom: 26px; }
.unh__tile {
  position: relative; overflow: hidden;
  display: flex; flex-direction: column; gap: 3px; padding: 16px 16px 13px;
  border-radius: 10px;
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  box-shadow: var(--shadow-sm);
  text-decoration: none;
  transition: box-shadow 160ms var(--ease-out), transform 160ms var(--ease-out), border-color 160ms var(--ease-out);
}
/* hairline gold accent across the top */
.unh__tile::before {
  content: ''; position: absolute; top: 0; left: 0; right: 0; height: 2px;
  background: linear-gradient(90deg, #c9a648, oklch(0.734 0.114 86.8 / 0.25));
}
.unh__tile:hover { box-shadow: var(--shadow-md); transform: translateY(-2px); border-color: oklch(0.734 0.114 86.8 / 0.6); }
.unh__tile--admin { border-style: dashed; }
.unh__tile-icon { color: #c9a648; margin-bottom: 5px; }
.unh__tile-label { font-size: 13.5px; font-weight: 700; color: var(--color-brand-900, #182644); }
.unh__tile-sub { font-size: 11.5px; color: var(--color-muted); }

.unh__section { margin-top: 26px; }
.unh__section-hd { display: flex; align-items: baseline; gap: 12px; justify-content: space-between; border-bottom: 2px solid var(--color-ink); padding-bottom: 6px; }
.unh__section-title { font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-ink); }
.unh__seeall { font-size: 12px; font-weight: 600; color: var(--color-ink-soft); text-decoration: none; }
.unh__seeall:hover { color: var(--color-ink); }
.unh__empty { padding: 20px 0; font-size: 13px; color: var(--color-muted); }

.unh__covers-intro { margin: 10px 0 8px; font-size: 13px; color: var(--color-ink-soft); }
.unh__covers { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px 18px; }
.unh__covers-item { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--color-ink); padding: 3px 0; }
.unh__covers-check { color: #1d6b3a; flex-shrink: 0; }
.unh__covers-note { margin: 12px 0 0; font-size: 12px; color: var(--color-muted); }

.unh__footnote-link { color: var(--color-ink-soft); }

.unh__recent { display: flex; flex-direction: column; }
.unh__recent-row { display: flex; align-items: center; gap: 12px; padding: 10px 2px; border-bottom: 1px solid var(--color-line-soft); }
.unh__type { font-size: 10px; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; padding: 3px 8px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); }
.unh__type--request { border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); color: #8a6a1d; }
.unh__recent-meta { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; }
.unh__recent-date { font-size: 12.5px; color: var(--color-ink); }
.unh__recent-items { font-size: 11.5px; color: var(--color-muted); }
.unh__status { font-size: 10.5px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 9px; border-radius: 20px; border: 1px solid var(--color-line); color: var(--color-ink-soft); }
.unh__status--pending { color: #8a6a1d; border-color: color-mix(in oklab, #c9a84c 50%, var(--color-surface)); }
.unh__status--delivered, .unh__status--approved, .unh__status--issued { color: #1d6b3a; border-color: color-mix(in oklab, #1d6b3a 35%, var(--color-surface)); }
.unh__status--denied, .unh__status--cancelled { color: #8a2b2b; border-color: color-mix(in oklab, #8a2b2b 35%, var(--color-surface)); }
</style>
