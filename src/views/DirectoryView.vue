<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Contact, Search } from 'lucide-vue-next'
import Avatar from '@/components/primitives/Avatar.vue'
import DirectoryProfileCard from '@/components/directory/DirectoryProfileCard.vue'
import {
  useEmployeeDirectory,
  type DirectoryEntry,
} from '@/composables/useEmployeeDirectory'
import { dutyStatusFor } from '@/lib/dutyStatus'

/**
 * Employee Directory (redesign step 4, mockup approved 2026-12-01):
 * search-first list with live duty status from the shift rotation, and
 * the M365-style profile card. Desktop is master–detail (tap a person,
 * the card updates beside the list); phones route the same tap to
 * /directory/:id as its own page — crews use this one-handed in the
 * field, so the list stays a single column of big tap targets.
 */

const router = useRouter()
const { entries, loading, ready } = useEmployeeDirectory()

/* ── Filters: search, single-select shift tabs, on-duty toggle ─────── */
const search = ref('')
const filterShift = ref<string | null>(null)
const dutyOnly = ref(false)
const filterStation = ref<string | null>(null)

const shifts = computed(() => {
  const set = new Set<string>()
  for (const e of entries.value) if (e.shift) set.add(e.shift)
  return Array.from(set).sort()
})
const stations = computed(() => {
  const set = new Set<string>()
  for (const e of entries.value) if (e.station) set.add(e.station)
  return Array.from(set).sort((a, b) => a.localeCompare(b))
})

function pickShift(s: string | null) {
  /* Tap again to clear — same single-select behavior as the hospital
     capability chips. */
  filterShift.value = filterShift.value === s ? null : s
}

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return entries.value.filter((e) => {
    if (filterShift.value && e.shift !== filterShift.value) return false
    if (filterStation.value && e.station !== filterStation.value) return false
    if (dutyOnly.value && !dutyStatusFor(e.shift).onDuty) return false
    if (!q) return true
    return (
      e.fullName.toLowerCase().includes(q) ||
      (e.title ?? '').toLowerCase().includes(q) ||
      (e.station ?? '').toLowerCase().includes(q) ||
      e.email.toLowerCase().includes(q)
    )
  })
})

const onDutyNow = computed(() => entries.value.filter((e) => dutyStatusFor(e.shift).onDuty))

function statusFor(e: DirectoryEntry) {
  return dutyStatusFor(e.shift)
}

function subFor(e: DirectoryEntry): string {
  const parts = [e.title ?? (e.role !== 'crew' ? e.role : null), e.station]
  return parts.filter(Boolean).join(' · ')
}

/* ── Selection: in-page panel ≥960px, own route below ──────────────── */
const mdUp = ref(true)
let mq: MediaQueryList | null = null
const onMq = () => {
  if (mq) mdUp.value = mq.matches
}
onMounted(() => {
  mq = window.matchMedia('(min-width: 960px)')
  mdUp.value = mq.matches
  mq.addEventListener('change', onMq)
})
onBeforeUnmount(() => mq?.removeEventListener('change', onMq))

const selId = ref<string | null>(null)
const selected = computed<DirectoryEntry | null>(() => {
  const list = filtered.value
  if (list.length === 0) return null
  return (
    list.find((e) => e.id === selId.value) ??
    entries.value.find((e) => e.id === selId.value) ??
    list.find((e) => dutyStatusFor(e.shift).onDuty) ??
    list[0]
  )
})

/* First load: land on someone on duty so the panel opens alive. */
watch(ready, (r) => {
  if (r && !selId.value && entries.value.length) {
    selId.value = (onDutyNow.value[0] ?? entries.value[0]).id
  }
}, { immediate: true })

function openPerson(e: DirectoryEntry) {
  if (mdUp.value) selId.value = e.id
  else router.push(`/directory/${e.id}`)
}

function activeFilters(): boolean {
  return !!filterShift.value || !!filterStation.value || dutyOnly.value || !!search.value.trim()
}
function clearFilters() {
  filterShift.value = null
  filterStation.value = null
  dutyOnly.value = false
  search.value = ''
}
</script>

<template>
  <div class="dir">
    <header class="dir__header">
      <div class="flex items-center gap-2">
        <Contact :size="22" :stroke-width="1.85" style="color: var(--color-brand-600)" />
        <h1 class="display dir__title">Employee Directory</h1>
      </div>
      <span v-if="ready" class="dir__count">{{ filtered.length }} of {{ entries.length }} people</span>
    </header>

    <!-- Toolbar: search · shift tabs · on duty · station -->
    <div class="dir__toolbar">
      <label class="dir__search">
        <Search :size="14" :stroke-width="1.85" class="dir__search-icon" />
        <input
          v-model="search"
          type="search"
          placeholder="Search by name, title, station, or email…"
          aria-label="Search directory"
        />
      </label>
      <div class="dir__tabs" role="radiogroup" aria-label="Shift">
        <button
          type="button"
          class="dir__tab"
          :class="{ 'dir__tab--on': filterShift === null }"
          role="radio"
          :aria-checked="filterShift === null"
          @click="filterShift = null"
        >All</button>
        <button
          v-for="s in shifts"
          :key="s"
          type="button"
          class="dir__tab"
          :class="{ 'dir__tab--on': filterShift === s }"
          role="radio"
          :aria-checked="filterShift === s"
          @click="pickShift(s)"
        >{{ s }} shift</button>
        <button
          type="button"
          class="dir__tab dir__tab--duty"
          :class="{ 'dir__tab--duty-on': dutyOnly }"
          :aria-pressed="dutyOnly"
          @click="dutyOnly = !dutyOnly"
        ><span class="dir__duty-dot" aria-hidden="true"></span>On duty now</button>
      </div>
      <select v-if="stations.length > 1" v-model="filterStation" class="dir__station" aria-label="Station">
        <option :value="null">All stations</option>
        <option v-for="s in stations" :key="s" :value="s">{{ s }}</option>
      </select>
    </div>

    <div v-if="!ready && loading" class="dir__empty">Loading directory…</div>
    <div v-else-if="entries.length === 0" class="dir__empty">
      No one has opted into the directory yet.
    </div>

    <div v-else class="dir__layout">
      <!-- People list -->
      <section class="dir__list">
        <div v-if="filtered.length === 0" class="dir__empty dir__empty--inlist">
          No matches.
          <button v-if="activeFilters()" type="button" class="dir__clear" @click="clearFilters">
            Clear filters
          </button>
        </div>
        <button
          v-for="e in filtered"
          :key="e.id"
          type="button"
          class="dir__row"
          :class="{ 'dir__row--on': mdUp && selected?.id === e.id }"
          @click="openPerson(e)"
        >
          <Avatar :photo-url="e.photoUrl" :initials="e.initials" :size="38" round :alt="''" />
          <span class="dir__row-text">
            <span class="dir__row-name">{{ e.fullName }}</span>
            <span class="dir__row-sub">
              {{ subFor(e) || e.email }}<template v-if="statusFor(e).onDuty"> · <span class="dir__row-duty">on duty</span></template>
            </span>
          </span>
          <span v-if="statusFor(e).onDuty" class="dir__duty-dot dir__duty-dot--row" title="On duty" aria-label="On duty"></span>
        </button>
      </section>

      <!-- Profile panel (desktop) -->
      <aside v-if="selected" class="dir__panel">
        <DirectoryProfileCard
          :entry="selected"
          :on-duty-now="onDutyNow"
          @pick="(p) => (selId = p.id)"
        />
      </aside>
    </div>

    <p class="dir__optout">
      Duty status comes from the shift rotation. Want out of the directory? Open your profile
      (avatar top-right) and toggle “Include me in the Employee Directory.”
    </p>
  </div>
</template>

<style scoped>
.dir {
  max-width: 1100px;
  margin: 0 auto;
  padding: 24px 16px 80px;
}
@media (min-width: 768px) {
  .dir {
    padding: 36px 40px 80px;
  }
}
.dir__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.dir__title {
  font-size: 28px;
  letter-spacing: -0.01em;
}
@media (min-width: 768px) {
  .dir__title {
    font-size: 34px;
  }
}
.dir__count {
  font-size: 12.5px;
  color: var(--color-muted);
}
.dir__toolbar {
  margin-top: 16px;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--color-line);
  padding-bottom: 0;
}
.dir__search {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 240px;
  max-width: 340px;
  padding: 0 0 9px 24px;
}
.dir__search-icon {
  position: absolute;
  left: 0;
  color: var(--color-muted);
}
.dir__search input {
  flex: 1;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--color-ink);
  background: transparent;
  border: none;
  outline: none;
}
.dir__tabs {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-left: auto;
  flex-wrap: wrap;
}
.dir__tab {
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--color-muted);
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  padding: 0 1px 9px;
  cursor: pointer;
}
.dir__tab:hover {
  color: var(--color-ink);
}
.dir__tab--on {
  color: var(--color-brand-600);
  font-weight: 600;
  border-bottom-color: var(--color-brand-600);
}
.dir__tab--duty {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dir__tab--duty-on {
  color: var(--color-success-500);
  font-weight: 600;
  border-bottom-color: var(--color-success-500);
}
.dir__duty-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--color-success-500);
  flex-shrink: 0;
}
.dir__station {
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--color-ink-soft);
  border: 1px solid var(--color-line);
  border-radius: 7px;
  background: var(--color-surface);
  padding: 4px 8px;
  margin-bottom: 7px;
}
.dir__layout {
  margin-top: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
@media (min-width: 960px) {
  .dir__layout {
    grid-template-columns: minmax(0, 1fr) 350px;
  }
}
.dir__list {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-top: none;
  border-radius: 0 0 12px 12px;
  overflow: hidden;
}
.dir__row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 14px;
  background: var(--color-surface);
  border: none;
  border-bottom: 1px solid var(--color-line-soft);
  cursor: pointer;
  text-align: left;
  font-family: var(--font-sans);
}
.dir__row:last-child {
  border-bottom: none;
}
.dir__row:hover {
  background: var(--color-surface-soft);
}
.dir__row--on {
  background: var(--color-brand-50);
  box-shadow: inset 3px 0 0 var(--color-brand-600);
}
.dir__row-text {
  flex: 1;
  min-width: 0;
}
.dir__row-name {
  display: block;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--color-ink);
}
.dir__row--on .dir__row-name {
  color: var(--color-brand-700);
}
.dir__row-sub {
  display: block;
  font-size: 11.5px;
  color: var(--color-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dir__row-duty {
  color: var(--color-success-500);
  font-weight: 600;
}
.dir__duty-dot--row {
  width: 8px;
  height: 8px;
}
.dir__panel {
  position: sticky;
  top: 74px;
  display: none;
}
@media (min-width: 960px) {
  .dir__panel {
    display: block;
  }
}
.dir__empty {
  margin-top: 28px;
  padding: 36px 18px;
  text-align: center;
  font-size: 13px;
  color: var(--color-muted);
  border: 1px dashed var(--color-line);
  border-radius: 12px;
}
.dir__empty--inlist {
  margin: 0;
  border: none;
}
.dir__clear {
  display: inline-block;
  margin-top: 10px;
  background: transparent;
  border: 1px solid var(--color-line);
  border-radius: 6px;
  padding: 5px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-ink-soft);
  cursor: pointer;
}
.dir__clear:hover {
  border-color: var(--color-brand-600);
  color: var(--color-brand-600);
}
.dir__optout {
  margin-top: 16px;
  font-size: 11px;
  color: var(--color-muted);
  max-width: 70ch;
}
</style>
