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
 *
 * Styled to match the uniform notification emails: navy hero with the
 * WCEMS patch, gold eyebrow, white title over a gold rule, white body,
 * navy footer bar.
 */
import { computed, onMounted, ref } from 'vue'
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

const heroTitle = computed(() => {
  switch (state.value) {
    case 'loading':
    case 'working':
      return 'One Moment…'
    case 'invalid':
      return 'Link Not Valid'
    case 'already':
      return 'Already Decided'
    case 'done':
      return outcome.value === 'approved' ? 'Item Approved' : 'Request Denied'
    default:
      return action === 'approve' ? 'Approve This Item?' : 'Deny This Request?'
  }
})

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
    <div class="und__card">
      <div class="und__hero">
        <img class="und__patch" src="/wcems-patch.png" alt="Waller County EMS patch" />
        <div class="und__eyebrow">WALLER COUNTY EMS</div>
        <h1 class="und__title">{{ heroTitle }}</h1>
      </div>

      <div class="und__body-wrap">
        <template v-if="state === 'loading' || state === 'working'">
          <p class="und__body">Checking this link…</p>
        </template>

        <template v-else-if="state === 'invalid'">
          <p class="und__body">This link doesn't match an open request. It may have been used already or revoked — use the buttons from the request email.</p>
        </template>

        <template v-else-if="state === 'already'">
          <p class="und__body">
            <b>{{ info?.item_name }}</b> was already {{ info?.status }}<template v-if="info?.decided_by"> by {{ info.decided_by }}</template><template v-if="info?.decided_at"> on {{ fmtWhen(info.decided_at) }}</template>. Nothing more to do.
          </p>
        </template>

        <template v-else-if="state === 'done'">
          <p v-if="outcome === 'approved'" class="und__body">
            <b>{{ info?.item_name }}</b> is now on the approved uniform list — employees can pick it in the portal immediately. {{ info?.requested_by_name }} has been notified.
          </p>
          <p v-else class="und__body">
            The request for <b>{{ info?.item_name }}</b> was denied. {{ info?.requested_by_name }} has been notified.
          </p>
        </template>

        <template v-else>
          <div class="und__kicker">CONFIRM TO CONTINUE</div>
          <div class="und__detail">
            <div class="und__row">
              <div class="und__label">ITEM</div>
              <div class="und__value">{{ info?.item_name }}</div>
            </div>
            <div v-if="info?.item_url" class="und__row">
              <div class="und__label">LINK</div>
              <div class="und__value und__value--link"><a :href="info.item_url" target="_blank" rel="noopener">{{ info.item_url }}</a></div>
            </div>
            <div class="und__row">
              <div class="und__label">REQUESTED BY</div>
              <div class="und__value">{{ info?.requested_by_name }}<template v-if="info?.reason"><span class="und__reason"> — “{{ info.reason }}”</span></template></div>
            </div>
          </div>
          <button type="button" class="und__btn" :class="action === 'approve' ? 'und__btn--ok' : 'und__btn--err'" @click="decide">
            {{ action === 'approve' ? 'CONFIRM — ADD TO THE LIST' : 'CONFIRM DENIAL' }}
          </button>
        </template>
      </div>

      <div class="und__footbar">WALLER COUNTY EMS &middot; HEMPSTEAD, TX &middot; Automated page from the WCEMS Employee Portal</div>
    </div>
  </div>
</template>

<style scoped>
/* Hardcoded to the email palette so the page and the email it came
   from read as one piece, in light or dark portal theme alike. */
.und__wrap { max-width: 560px; margin: 0 auto; padding: 48px 16px; }
.und__card {
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 2px 8px oklch(0.2 0.02 260 / 0.1);
}
.und__hero {
  background: #182644;
  border-bottom: 4px solid #c9a648;
  padding: 30px 24px 24px;
  text-align: center;
}
.und__patch { width: 62px; display: block; margin: 0 auto 12px; }
.und__eyebrow {
  font-size: 12px; font-weight: 600; letter-spacing: 0.24em;
  color: #c9a648;
}
.und__title { margin: 6px 0 0; font-size: 24px; font-weight: 600; color: #ffffff; }
.und__body-wrap { background: #ffffff; padding: 26px 30px 30px; color: #273142; }
.und__body { margin: 0; line-height: 1.55; font-size: 14.5px; }
.und__body b { color: #1a2238; }
.und__kicker {
  font-size: 11px; font-weight: 600; letter-spacing: 0.2em;
  color: #8a8f99; margin: 0 0 12px;
}
.und__detail {
  border: 1px solid #e2e5ec; border-radius: 8px;
  padding: 2px 18px; margin: 0 0 20px;
}
.und__row { padding: 12px 0; border-bottom: 1px solid #edeff4; }
.und__row:last-child { border-bottom: 0; }
.und__label {
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.18em;
  color: #8a8f99; margin: 0 0 3px;
}
.und__value { font-size: 15px; font-weight: 700; color: #1a2238; }
.und__value--link { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.und__value--link a { color: #182644; }
.und__reason { font-weight: 400; color: #273142; }
.und__btn {
  display: inline-block; padding: 14px 26px; border: 0; border-radius: 6px;
  font-weight: 700; font-size: 13px; letter-spacing: 0.12em; cursor: pointer;
}
.und__btn--ok { background: #c9a648; color: #182644; }
.und__btn--ok:hover { background: #bd9a3e; }
.und__btn--err { background: #8a2b2b; color: #ffffff; }
.und__btn--err:hover { background: #7a2525; }
.und__footbar {
  background: #182644; color: #aeb6c6;
  font-size: 11px; letter-spacing: 0.06em; text-align: center;
  padding: 14px 18px;
}
</style>
