<script setup lang="ts">
/*
 * Approve / Deny landing page for add-an-item request emails
 * (Justin, 2026-12-02). Public + chromeless: the Chief clicks a link
 * in Outlook with no portal session — the single-use token in the URL
 * is the auth, checked server-side (sha-256) by uniform-request-decide.
 *
 * Lives in the portal because Supabase serves any HTML a function
 * returns as sandboxed text/plain on *.supabase.co (anti-phishing).
 * Link scanners prefetch GETs of this page harmlessly; the decision
 * only happens on the button's POST. First decision wins.
 */
import { onMounted, ref } from 'vue'
import { supabase } from '@/lib/supabase'

const route = new URLSearchParams(window.location.search)
const id = route.get('id') ?? ''
const token = route.get('token') ?? ''
const action = route.get('action') === 'deny' ? 'deny' : 'approve'
const who = route.get('who') ?? ''

type Info = {
  status: string
  item_name: string
  item_url: string | null
  reason: string | null
  requested_by_name: string
  decided_by: string | null
  decided_at: string | null
}

const state = ref<'loading' | 'confirm' | 'working' | 'done' | 'already' | 'invalid'>('loading')
const info = ref<Info | null>(null)
const outcome = ref<'approved' | 'denied' | null>(null)

function fmtWhen(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

async function call(body: Record<string, string>) {
  const { data, error } = await supabase.functions.invoke('uniform-request-decide', { body })
  if (error) throw error
  return data as Record<string, unknown>
}

onMounted(async () => {
  if (!id || !token) {
    state.value = 'invalid'
    return
  }
  try {
    const d = await call({ id, token, mode: 'peek' })
    if (!d.ok) {
      state.value = 'invalid'
      return
    }
    info.value = d as unknown as Info
    state.value = d.status === 'pending' ? 'confirm' : 'already'
  } catch {
    state.value = 'invalid'
  }
})

async function decide() {
  state.value = 'working'
  try {
    const d = await call({ id, token, mode: 'decide', action, who })
    if (!d.ok) {
      state.value = 'invalid'
    } else if (d.already) {
      info.value = { ...(info.value as Info), status: String(d.status), decided_by: (d.decided_by as string) ?? null, decided_at: (d.decided_at as string) ?? null }
      state.value = 'already'
    } else {
      outcome.value = d.outcome as 'approved' | 'denied'
      state.value = 'done'
    }
  } catch {
    state.value = 'invalid'
  }
}
</script>

<template>
  <div class="und__wrap">
    <div
      class="und__card"
      :class="{
        'und__card--ok': state === 'confirm' && action === 'approve',
        'und__card--err': (state === 'confirm' && action === 'deny') || state === 'invalid' || outcome === 'denied',
        'und__card--warn': state === 'already',
      }"
    >
      <p class="und__kicker">Waller County EMS · Uniform Program</p>

      <template v-if="state === 'loading' || state === 'working'">
        <h1 class="und__title">One moment…</h1>
      </template>

      <template v-else-if="state === 'invalid'">
        <h1 class="und__title">Link not valid</h1>
        <p class="und__body">This link doesn't match an open request. It may have been used already or revoked — use the buttons from the request email.</p>
      </template>

      <template v-else-if="state === 'already'">
        <h1 class="und__title">Already decided</h1>
        <p class="und__body">
          <b>{{ info?.item_name }}</b> was already {{ info?.status }}<template v-if="info?.decided_by"> by {{ info.decided_by }}</template><template v-if="info?.decided_at"> on {{ fmtWhen(info.decided_at) }}</template>. Nothing more to do.
        </p>
      </template>

      <template v-else-if="state === 'done'">
        <h1 class="und__title">{{ outcome === 'approved' ? 'Approved' : 'Denied' }}</h1>
        <p v-if="outcome === 'approved'" class="und__body">
          <b>{{ info?.item_name }}</b> is now on the approved uniform list — employees can pick it in the portal immediately. {{ info?.requested_by_name }} has been notified.
        </p>
        <p v-else class="und__body">
          The request for <b>{{ info?.item_name }}</b> was denied. {{ info?.requested_by_name }} has been notified.
        </p>
      </template>

      <template v-else>
        <h1 class="und__title">{{ action === 'approve' ? 'Approve this item?' : 'Deny this request?' }}</h1>
        <p class="und__body"><b>{{ info?.item_name }}</b></p>
        <p v-if="info?.item_url" class="und__link"><a :href="info.item_url" target="_blank" rel="noopener">{{ info.item_url }}</a></p>
        <p class="und__meta">Requested by {{ info?.requested_by_name }}<template v-if="info?.reason"> — “{{ info.reason }}”</template></p>
        <button type="button" class="und__btn" :class="action === 'approve' ? 'und__btn--ok' : 'und__btn--err'" @click="decide">
          {{ action === 'approve' ? 'Confirm — add to the approved list' : 'Confirm denial' }}
        </button>
      </template>
    </div>
    <p class="und__foot">Employee portal · automated page</p>
  </div>
</template>

<style scoped>
.und__wrap { max-width: 480px; margin: 0 auto; padding: 60px 20px; }
.und__card {
  background: var(--color-surface, #fff);
  border: 1px solid var(--color-border, #d9dce3);
  border-top: 4px solid #996c15;
  border-radius: 6px;
  padding: 28px 26px;
}
.und__card--ok { border-top-color: #1d6b3a; }
.und__card--err { border-top-color: #8a2b2b; }
.und__card--warn { border-top-color: #996c15; }
.und__kicker { margin: 0 0 4px; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-muted, #6a7080); }
.und__title { margin: 0 0 12px; font-size: 20px; color: var(--color-text, #1a2238); }
.und__body { color: var(--color-text, #444); margin: 0 0 6px; }
.und__link { margin: 0 0 6px; font-size: 13px; overflow-wrap: anywhere; }
.und__meta { color: var(--color-muted, #666); font-size: 13px; margin: 0 0 18px; }
.und__btn {
  display: inline-block; padding: 13px 30px; border: 0; border-radius: 4px;
  color: #fff; font-weight: 700; font-size: 15px; cursor: pointer;
}
.und__btn--ok { background: #1d6b3a; }
.und__btn--err { background: #8a2b2b; }
.und__foot { color: var(--color-muted, #9aa0ad); font-size: 12px; text-align: center; margin-top: 14px; }
</style>
