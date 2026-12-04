<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ExternalLink } from 'lucide-vue-next'
import ClinicalNav from '@/components/clinical/ClinicalNav.vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { useClinical } from '@/composables/useClinical'
import { usePipeline } from '@/composables/usePipeline'

/**
 * Cert wallet uploads — the admin side of /my-certs (Justin,
 * 2026-12-04: "we had built a way for volunteers to upload and track
 * their certs… but I cannot find a way to see those uploads").
 * Volunteers track certs here instead of Paycom, so their uploads lead;
 * anything paid staff uploaded shows below. RLS already lets admins and
 * pipeline editors read every row and file — this page is just the view.
 */

const auth = useAuthStore()
const clin = useClinical()
const pipeline = usePipeline()

interface UploadRow {
  id: string
  userId: string
  who: string
  volunteer: boolean
  userActive: boolean
  name: string
  certNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
  storagePath: string | null
  note: string | null
  createdAt: string
}

const rows = ref<UploadRow[]>([])
const loaded = ref(false)
const loadError = ref('')

onMounted(async () => {
  if (auth.usingDevStub) {
    rows.value = [
      {
        id: 'dev-1', userId: 'dev-a', who: 'April Mancini', volunteer: true, userActive: true,
        name: 'BLS Provider', certNumber: '215501234', issuedOn: '2026-03-01', expiresOn: '2028-03-31',
        storagePath: null, note: null, createdAt: '2026-11-20T15:00:00Z',
      },
      {
        id: 'dev-2', userId: 'dev-a', who: 'April Mancini', volunteer: true, userActive: true,
        name: 'ACLS Provider', certNumber: null, issuedOn: null, expiresOn: '2026-12-31',
        storagePath: null, note: 'Renewal class booked', createdAt: '2026-11-21T15:00:00Z',
      },
    ]
    loaded.value = true
    return
  }
  const { data, error } = await supabase
    .from('employee_certs')
    .select(
      'id, user_id, name, cert_number, issued_on, expires_on, storage_path, note, created_at, user:app_users(full_name, employment_type, active)',
    )
    .order('created_at', { ascending: false })
  if (error) {
    loadError.value = error.message
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rows.value = ((data ?? []) as any[]).map((r) => ({
      id: r.id,
      userId: r.user_id,
      who: r.user?.full_name ?? 'Unknown',
      volunteer: (r.user?.employment_type ?? '') === 'volunteer',
      userActive: r.user?.active ?? true,
      name: r.name,
      certNumber: r.cert_number ?? null,
      issuedOn: r.issued_on ?? null,
      expiresOn: r.expires_on ?? null,
      storagePath: r.storage_path ?? null,
      note: r.note ?? null,
      createdAt: r.created_at,
    }))
  }
  loaded.value = true
})

function fmt(iso: string | null): string {
  if (!iso) return '—'
  return new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
  })
}

function status(r: UploadRow): { label: string; tone: 'bad' | 'warn' | 'ok' | 'mut' } {
  if (!r.expiresOn) return { label: 'no expiration', tone: 'mut' }
  const days = Math.ceil((new Date(`${r.expiresOn}T00:00:00`).getTime() - Date.now()) / 86_400_000)
  if (days < 0) return { label: `expired ${-days}d ago`, tone: 'bad' }
  if (days <= 60) return { label: `expires in ${days}d`, tone: 'warn' }
  return { label: 'current', tone: 'ok' }
}

interface PersonGroup {
  userId: string
  who: string
  volunteer: boolean
  userActive: boolean
  certs: UploadRow[]
}

function groupPeople(list: UploadRow[]): PersonGroup[] {
  const by = new Map<string, PersonGroup>()
  for (const r of list) {
    const g = by.get(r.userId) ?? {
      userId: r.userId, who: r.who, volunteer: r.volunteer, userActive: r.userActive, certs: [],
    }
    g.certs.push(r)
    by.set(r.userId, g)
  }
  return [...by.values()]
    .map((g) => ({
      ...g,
      certs: [...g.certs].sort((a, b) => (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999')),
    }))
    .sort((a, b) => a.who.localeCompare(b.who))
}

const volunteerGroups = computed(() => groupPeople(rows.value.filter((r) => r.volunteer)))
const staffGroups = computed(() => groupPeople(rows.value.filter((r) => !r.volunteer)))

async function viewFile(r: UploadRow): Promise<void> {
  if (!r.storagePath) return
  const { data } = await supabase.storage.from('employee-certs').createSignedUrl(r.storagePath, 300)
  if (data?.signedUrl) window.open(data.signedUrl, '_blank', 'noopener')
}

const denied = computed(
  () => clin.ready.value && !pipeline.canViewBoard.value && !auth.usingDevStub,
)
</script>

<template>
  <div class="cu">
    <ClinicalNav :crumbs="['Reports', 'Cert wallet uploads']" />

    <p v-if="denied" class="cu__denied">This page is for clinical board viewers.</p>

    <template v-else>
      <header class="cu__head">
        <h1 class="cu__title display">Cert wallet uploads</h1>
        <p class="cu__sub">
          Every certification card uploaded through the portal's cert wallet (/my-certs). Volunteers
          track their cards here instead of Paycom, so they lead. Tap a card to open the stored
          image or PDF.
        </p>
      </header>

      <p v-if="loadError" class="cu__denied">Could not load uploads: {{ loadError }}</p>
      <p v-else-if="loaded && rows.length === 0" class="cu__empty">Nobody has uploaded a cert yet.</p>
      <p v-else-if="!loaded" class="cu__empty">Loading…</p>

      <template v-for="(bucket, bi) in [
        { label: 'Volunteers', groups: volunteerGroups },
        { label: 'Paid staff uploads', groups: staffGroups },
      ]" :key="bi">
        <section v-if="bucket.groups.length" class="cu__bucket">
          <h2 class="cu__bucket-title">{{ bucket.label }}</h2>
          <article v-for="g in bucket.groups" :key="g.userId" class="cu__person">
            <div class="cu__person-hd">
              <span class="cu__person-name">{{ g.who }}</span>
              <span v-if="!g.userActive" class="cu__inactive">inactive</span>
              <span class="cu__person-n">{{ g.certs.length }} card{{ g.certs.length === 1 ? '' : 's' }}</span>
            </div>
            <div class="cu__scroll">
              <table class="cu__table">
                <thead>
                  <tr>
                    <th class="cu__th">Certification</th>
                    <th class="cu__th">Number</th>
                    <th class="cu__th">Issued</th>
                    <th class="cu__th">Expires</th>
                    <th class="cu__th">Status</th>
                    <th class="cu__th">Uploaded</th>
                    <th class="cu__th">Note</th>
                    <th class="cu__th"></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in g.certs" :key="r.id">
                    <td class="cu__name">{{ r.name }}</td>
                    <td class="cu__cell">{{ r.certNumber ?? '—' }}</td>
                    <td class="cu__cell">{{ fmt(r.issuedOn) }}</td>
                    <td class="cu__cell">{{ fmt(r.expiresOn) }}</td>
                    <td class="cu__cell"><span class="cu__st" :class="`cu__st--${status(r).tone}`">{{ status(r).label }}</span></td>
                    <td class="cu__cell">{{ fmt(r.createdAt) }}</td>
                    <td class="cu__cell cu__note">{{ r.note ?? '' }}</td>
                    <td class="cu__cell">
                      <button v-if="r.storagePath" type="button" class="cu__view" @click="viewFile(r)">
                        <ExternalLink :size="13" /> View card
                      </button>
                      <span v-else class="cu__nofile">no file</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </article>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.cu {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .cu { padding: 24px 32px 80px; }
}
.cu__denied { color: var(--color-muted); padding: 40px 0; text-align: center; }
.cu__head { margin-bottom: 18px; }
.cu__title { font-size: 30px; line-height: 1.1; color: var(--color-ink); }
.cu__sub { margin-top: 4px; font-size: 13px; color: var(--color-muted); max-width: 680px; }
.cu__empty { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13px; }

.cu__bucket { margin-top: 20px; }
.cu__bucket-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-ink);
  border-bottom: 2px solid var(--color-ink);
  padding-bottom: 6px;
}
.cu__person { margin-top: 16px; }
.cu__person-hd { display: flex; align-items: baseline; gap: 10px; }
.cu__person-name { font-size: 14.5px; font-weight: 700; color: var(--color-ink); }
.cu__person-n { font-size: 12px; color: var(--color-muted); }
.cu__inactive {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-muted);
  border: 1px solid var(--color-line);
  border-radius: 2px;
  padding: 1px 6px;
}
.cu__scroll { overflow-x: auto; margin-top: 6px; }
.cu__table { border-collapse: collapse; width: 100%; min-width: 760px; background: var(--color-surface); }
.cu__th {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-muted);
  text-align: left;
  padding: 7px 10px 5px;
  border-bottom: 1px solid var(--color-line);
}
.cu__table tbody tr:nth-child(odd) { background: color-mix(in oklab, var(--color-line-soft) 38%, var(--color-surface)); }
.cu__name { font-size: 13px; font-weight: 700; color: var(--color-ink); padding: 7px 10px; white-space: nowrap; }
.cu__cell { font-size: 12.5px; color: var(--color-ink-soft); padding: 7px 10px; white-space: nowrap; }
.cu__note { white-space: normal; min-width: 140px; }
.cu__st { font-weight: 700; font-size: 12px; }
.cu__st--bad { color: var(--color-danger, #b00020); }
.cu__st--warn { color: var(--color-warn, #a8842c); }
.cu__st--ok { color: var(--color-success, #1c7c43); }
.cu__st--mut { color: var(--color-muted); font-weight: 400; }
.cu__view {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 12px;
  font-weight: 650;
  color: var(--color-brand-700, var(--color-brand-800));
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-decoration: underline dotted var(--color-line);
  text-underline-offset: 3px;
}
.cu__view:hover { color: var(--color-ink); }
.cu__nofile { font-size: 12px; color: var(--color-muted); }
</style>
