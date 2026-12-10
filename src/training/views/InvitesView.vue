<script setup lang="ts">
/* Invite-only event RSVP tracking (cadaver labs etc.). Data comes from
   invite_events / invite_rsvps, whose RLS limits reads to portal admins;
   the nav tab and this view are additionally shown only to the CDO. */
import { onMounted, ref, computed } from 'vue'
import AppShell from '@/training/components/AppShell.vue'
import { supabase } from '@/training/lib/supabase'
import { useAuthStore } from '@/training/stores/auth'
import { RefreshCw, Link2, Check, Users } from 'lucide-vue-next'

const OWNER = 'justin.stjohn@wallercountyems.com'
const PAGE = 'https://employee.wallercountyems.com/lab-rsvp.html'

interface InviteEvent {
  id: string
  slug: string
  token: string
  title: string
  location: string | null
  starts_at: string
  ends_at: string | null
  capacity: number
  note: string | null
  active: boolean
}
interface InviteRsvp {
  id: string
  event_id: string
  name: string
  email: string
  phone: string | null
  status: string
  created_at: string
  cancelled_at: string | null
}

const auth = useAuthStore()
const allowed = computed(() => (auth.appUser?.email || '').toLowerCase() === OWNER)

const events = ref<InviteEvent[]>([])
const rsvps = ref<InviteRsvp[]>([])
const loading = ref(false)
const copied = ref('')

async function load() {
  loading.value = true
  const [e, r] = await Promise.all([
    supabase.from('invite_events').select('*').order('starts_at'),
    supabase.from('invite_rsvps').select('*').order('created_at'),
  ])
  events.value = (e.data as InviteEvent[]) || []
  rsvps.value = (r.data as InviteRsvp[]) || []
  loading.value = false
}
onMounted(load)

function forEvent(id: string): InviteRsvp[] {
  return rsvps.value.filter((r) => r.event_id === id)
}
function confirmedCount(id: string): number {
  return forEvent(id).filter((r) => r.status === 'confirmed').length
}
function when(ev: InviteEvent): string {
  const day = new Date(ev.starts_at).toLocaleDateString('en-US', {
    timeZone: 'America/Chicago', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  })
  const t = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '')
  return ev.ends_at ? `${day} · ${t(ev.starts_at)}–${t(ev.ends_at)}` : day
}
function stamp(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}
async function copyLink(ev: InviteEvent) {
  const url = `${PAGE}?e=${encodeURIComponent(ev.token)}`
  try {
    await navigator.clipboard.writeText(url)
    copied.value = ev.id
    setTimeout(() => { if (copied.value === ev.id) copied.value = '' }, 2000)
  } catch { window.prompt('Invite link:', url) }
}
</script>

<template>
  <AppShell>
    <div v-if="!allowed" class="inv__empty">This page is limited to the Clinical Development Officer.</div>

    <template v-else>
      <div class="inv__bar">
        <p class="inv__hint">Invite-only events with live RSVP tracking. Confirmations and cancellations also arrive by email.</p>
        <button class="inv__btn" :disabled="loading" @click="load">
          <RefreshCw :size="15" :class="{ 'inv__spin': loading }" /> Refresh
        </button>
      </div>

      <div v-if="!loading && events.length === 0" class="inv__empty">No invite events yet.</div>

      <section v-for="ev in events" :key="ev.id" class="inv__event">
        <header class="inv__head">
          <div>
            <h2 class="inv__title">{{ ev.title }}</h2>
            <p class="inv__meta">{{ when(ev) }}<span v-if="ev.location"> · {{ ev.location }}</span></p>
          </div>
          <div class="inv__headright">
            <span class="inv__count" :class="{ 'inv__count--full': confirmedCount(ev.id) >= ev.capacity }">
              <Users :size="14" /> {{ confirmedCount(ev.id) }} / {{ ev.capacity }}
            </span>
            <button class="inv__btn" @click="copyLink(ev)">
              <component :is="copied === ev.id ? Check : Link2" :size="15" />
              {{ copied === ev.id ? 'Copied' : 'Copy invite link' }}
            </button>
          </div>
        </header>

        <table v-if="forEvent(ev.id).length" class="inv__table">
          <thead>
            <tr><th>Name</th><th>Email</th><th>Phone</th><th>Status</th><th>Registered</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in forEvent(ev.id)" :key="r.id" :class="{ 'inv__row--cancelled': r.status !== 'confirmed' }">
              <td class="inv__c-name">{{ r.name }}</td>
              <td class="inv__c-email">{{ r.email }}</td>
              <td>{{ r.phone || '—' }}</td>
              <td>
                <span class="inv__chip" :class="r.status === 'confirmed' ? 'inv__chip--ok' : 'inv__chip--x'">
                  {{ r.status === 'confirmed' ? 'Confirmed' : 'Cancelled' }}
                </span>
                <span v-if="r.cancelled_at" class="inv__sub">{{ stamp(r.cancelled_at) }}</span>
              </td>
              <td>{{ stamp(r.created_at) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="inv__none">No RSVPs yet — the counter updates as they come in.</p>
      </section>
    </template>
  </AppShell>
</template>

<style scoped>
.inv__bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 16px; }
.inv__hint { margin: 0; font-size: 13px; color: var(--c-text-soft, #697080); }
.inv__btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid #cfd4dd; background: #fff;
  border-radius: 7px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer; color: #182644; }
.inv__btn:disabled { opacity: 0.6; }
.inv__spin { animation: inv-rot 0.9s linear infinite; }
@keyframes inv-rot { to { transform: rotate(360deg); } }
.inv__event { background: #fff; border: 1px solid #e1e4ea; border-radius: 10px; margin: 0 0 18px; overflow: hidden; }
.inv__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 14px 18px; border-bottom: 1px solid #edeff3; background: #f7f8fb; border-top: 3px solid #a8842c; }
.inv__title { margin: 0; font-size: 15.5px; color: #182644; }
.inv__meta { margin: 3px 0 0; font-size: 12.5px; color: #697080; }
.inv__headright { display: flex; align-items: center; gap: 10px; }
.inv__count { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 700; color: #2d5a2d;
  background: #eef2e9; border-radius: 999px; padding: 4px 11px; }
.inv__count--full { color: #8a2b2b; background: #f7e9e9; }
.inv__table { width: 100%; border-collapse: collapse; font-size: 13px; }
.inv__table th { text-align: left; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #8a909c;
  padding: 9px 18px 7px; border-bottom: 1px solid #edeff3; }
.inv__table td { padding: 9px 18px; border-bottom: 1px solid #f1f2f6; vertical-align: top; }
.inv__c-name { font-weight: 600; color: #20242c; }
.inv__row--cancelled td { color: #9aa1ae; }
.inv__row--cancelled .inv__c-name { color: #9aa1ae; text-decoration: line-through; }
.inv__chip { display: inline-block; font-size: 11.5px; font-weight: 700; border-radius: 999px; padding: 2px 9px; }
.inv__chip--ok { background: #eef2e9; color: #2d5a2d; }
.inv__chip--x { background: #f7e9e9; color: #8a2b2b; }
.inv__sub { display: block; font-size: 11px; color: #9aa1ae; margin-top: 2px; }
.inv__none { margin: 0; padding: 16px 18px; font-size: 13px; color: #8a909c; }
.inv__empty { padding: 28px 16px; text-align: center; color: #8a909c; font-size: 14px; }

@media (max-width: 767px) {
  .inv__table { display: block; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
}
</style>
