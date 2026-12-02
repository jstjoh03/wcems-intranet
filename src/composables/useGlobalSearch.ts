import { computed } from 'vue'
import {
  Hospital,
  GraduationCap,
  MapPin,
  BarChart3,
  Building2,
  Users,
  Image as ImageIcon,
  LayoutGrid,
  Home,
  Settings,
  Film,
  Contact,
  Boxes,
  CalendarDays,
  Shirt,
  type LucideIcon,
} from 'lucide-vue-next'
import { useAuthStore } from '@/stores/auth'
import { useQuickLinks } from '@/composables/useQuickLinks'
import { useScheduleAccess } from '@/composables/useScheduleAccess'
import { useHospitalsStore } from '@/stores/hospitals'
import { useStationsStore } from '@/stores/stations'
import { useTraining } from '@/composables/useTraining'
import { useTrainingRecordings } from '@/composables/useTrainingRecordings'
import { useEmployeeDirectory } from '@/composables/useEmployeeDirectory'

/**
 * Whole-site search index. Combines:
 *
 *   - Static page routes (Hospitals, Training, Insights, Gallery, etc.)
 *   - Admin-curated Quick Links catalog
 *   - Hospital directory (filterable by name)
 *   - Stations directory
 *   - Upcoming training sessions
 *
 * Filtering is case-insensitive substring match on title + subtitle.
 * Results are grouped by category for the command-palette UI.
 *
 * Internal results carry `to` (vue-router path) and optional `hash`;
 * external results (only Quick Links) carry `href` and open in a new
 * tab. Callers don't need to branch — the overlay's click handler
 * picks the right one.
 */

export type SearchCategory =
  | 'page'
  | 'quick-link'
  | 'hospital'
  | 'station'
  | 'training'
  | 'recording'
  | 'employee'

export interface SearchResult {
  id: string
  title: string
  subtitle?: string
  category: SearchCategory
  icon: LucideIcon
  /** Internal vue-router path. Mutually exclusive with `href`. */
  to?: string
  /** Optional hash to scroll to within the target route. */
  hash?: string
  /** External URL — opens in a new tab. */
  href?: string
  /** Extra space-separated terms to match against — not displayed in
   *  the UI. Used by recording results to make tags findable without
   *  cluttering the subtitle line. */
  keywords?: string
}

/** Fixed app routes worth surfacing in search. */
const PAGE_ROUTES: SearchResult[] = [
  {
    id: 'page:home',
    title: 'Home',
    subtitle: 'Dashboard',
    category: 'page',
    icon: Home,
    to: '/',
  },
  {
    id: 'page:hospitals',
    title: 'Hospitals',
    subtitle: 'Trauma + door codes',
    category: 'page',
    icon: Hospital,
    to: '/hospitals',
  },
  {
    id: 'page:training',
    title: 'Upcoming Classes',
    subtitle: 'Live class schedule',
    category: 'page',
    icon: GraduationCap,
    to: '/training',
  },
  {
    id: 'page:training-recordings',
    title: 'Training Library',
    subtitle: 'Past recordings',
    category: 'page',
    icon: Film,
    to: '/training/recordings',
  },
  {
    id: 'page:equipment',
    title: 'Event Equipment',
    subtitle: 'Check-out, shift checks, custody',
    category: 'page',
    icon: Boxes,
    to: '/equipment',
    keywords: 'radio radios ipad ipads truck trucks gear check out return pickup',
  },
  {
    id: 'page:uniforms',
    title: 'Uniforms',
    subtitle: 'Allowance, orders & reimbursement',
    category: 'page',
    icon: Shirt,
    to: '/uniforms',
    keywords: 'jacket jackets boots pants belt galls allowance reimbursement order uniform',
  },
  {
    id: 'page:insights',
    title: 'Call Volume Insights',
    subtitle: 'Monthly run reports',
    category: 'page',
    icon: BarChart3,
    to: '/insights',
  },
  {
    id: 'page:admin-staff',
    title: 'Admin Staff',
    subtitle: 'Contact directory',
    category: 'page',
    icon: Building2,
    to: '/admin-staff',
  },
  {
    id: 'page:directory',
    title: 'Employee Directory',
    subtitle: 'Find a colleague',
    category: 'page',
    icon: Contact,
    to: '/directory',
  },
  {
    id: 'page:gallery',
    title: 'Photo Gallery',
    subtitle: 'Around the County',
    category: 'page',
    icon: ImageIcon,
    to: '/gallery',
  },
  {
    id: 'page:announcements',
    title: 'Announcements',
    subtitle: 'Dashboard section',
    category: 'page',
    icon: LayoutGrid,
    to: '/',
    hash: '#announcements',
  },
  {
    id: 'page:people',
    title: 'People',
    subtitle: 'Birthdays + spotlight',
    category: 'page',
    icon: Users,
    to: '/',
    hash: '#people',
  },
  {
    id: 'page:stations-section',
    title: 'Station Directory',
    subtitle: 'Dashboard section',
    category: 'page',
    icon: MapPin,
    to: '/',
    hash: '#stations',
  },
]

/** Admin-only page routes — only surfaced if the user is admin. */
const ADMIN_PAGE_ROUTES: SearchResult[] = [
  { id: 'page:admin-employees', title: 'Manage Employees', subtitle: 'Admin', category: 'page', icon: Users, to: '/admin/employees' },
  { id: 'page:admin-stations', title: 'Manage Stations', subtitle: 'Admin', category: 'page', icon: Settings, to: '/admin/stations' },
  { id: 'page:admin-hospitals', title: 'Manage Hospitals', subtitle: 'Admin', category: 'page', icon: Hospital, to: '/admin/hospitals' },
  { id: 'page:admin-call-volume', title: 'Manage Call Volume', subtitle: 'Admin', category: 'page', icon: BarChart3, to: '/admin/call-volume' },
  { id: 'page:admin-training', title: 'Manage Classes', subtitle: 'Admin', category: 'page', icon: GraduationCap, to: '/admin/training' },
  { id: 'page:admin-training-recordings', title: 'Manage Training Library', subtitle: 'Admin', category: 'page', icon: Film, to: '/admin/training-recordings' },
  { id: 'page:admin-quick-links', title: 'Manage Quick Links', subtitle: 'Admin', category: 'page', icon: LayoutGrid, to: '/admin/quick-links' },
  { id: 'page:admin-qotw', title: 'Question of the Week', subtitle: 'Admin', category: 'page', icon: Settings, to: '/admin/qotw' },
]

function matchesQuery(query: string, ...fields: Array<string | undefined>) {
  if (!query) return true
  const q = query.toLowerCase()
  return fields.some((f) => f && f.toLowerCase().includes(q))
}

export function useGlobalSearch() {
  const auth = useAuthStore()
  const { canSeeSchedule } = useScheduleAccess()
  const { links: quickLinks } = useQuickLinks()
  const hospitalsStore = useHospitalsStore()
  const stationsStore = useStationsStore()
  const { events: trainingEvents } = useTraining()
  const { visibleRecordings } = useTrainingRecordings()
  const { entries: directoryEntries } = useEmployeeDirectory()

  const allResults = computed<SearchResult[]>(() => {
    const role = auth.role ?? 'crew'
    const results: SearchResult[] = [...PAGE_ROUTES]

    /* Scheduling module — gated the same way the masthead entry is.
       Slotted right after Home so it leads the page results. */
    if (canSeeSchedule.value) {
      results.splice(1, 0, {
        id: 'page:schedule',
        title: 'Scheduling',
        subtitle: 'Shifts, trades, time off',
        category: 'page',
        icon: CalendarDays,
        to: '/schedule',
        keywords:
          'schedule shift shifts trade trades swap giveaway time off vacation calendar roster rotation pay period payday',
      })
    }

    /* Volunteers manage certs in the portal; paid staff use Paycom, so
       the entry would only confuse them. */
    if (auth.appUser?.employmentType === 'volunteer') {
      results.push({
        id: 'page:my-certs',
        title: 'My Certifications',
        subtitle: 'Your cert wallet — cards, dates, reminders',
        category: 'page',
        icon: Settings,
        to: '/my-certs',
        keywords: 'certs certifications cards license expiration bls acls cpr upload wallet',
      })
    }

    /* Admin-only pages: only include for admins. */
    if (auth.isAdmin) {
      results.push(...ADMIN_PAGE_ROUTES)
    }

    /* Quick Links — gated by visibleTo (empty array = everyone). */
    for (const l of quickLinks.value) {
      if (l.visibleTo && l.visibleTo.length > 0 && !l.visibleTo.includes(role)) {
        continue
      }
      results.push({
        id: `quick-link:${l.id}`,
        title: l.label,
        subtitle: l.sub ?? l.category ?? undefined,
        category: 'quick-link',
        icon: LayoutGrid,
        href: l.url,
      })
    }

    /* Hospitals — only active ones, named so the icon makes sense. */
    for (const h of hospitalsStore.activeHospitals) {
      results.push({
        id: `hospital:${h.id}`,
        title: h.name,
        subtitle: `Trauma ${h.trauma}${h.stroke !== 'N' ? ` · Stroke ${h.stroke}` : ''}`,
        category: 'hospital',
        icon: Hospital,
        to: '/hospitals',
      })
    }

    /* Stations — only active ones. */
    for (const s of stationsStore.activeStations) {
      results.push({
        id: `station:${s.id}`,
        title: s.name,
        subtitle: `${s.address}, ${s.city}`,
        category: 'station',
        icon: MapPin,
        to: '/',
        hash: '#stations',
      })
    }

    /* Training library recordings — deep-link to /training/recordings?play=<id>
       so the library view auto-opens the player on arrival. Tags go
       into the hidden `keywords` field so they're searchable without
       cluttering the visible subtitle. */
    for (const r of visibleRecordings.value) {
      const subParts: string[] = []
      if (r.instructor) subParts.push(r.instructor)
      if (r.recordedAt) {
        const d = new Date(r.recordedAt + 'T00:00:00')
        subParts.push(d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }))
      }
      if (r.category) subParts.push(r.category)
      results.push({
        id: `recording:${r.id}`,
        title: r.title,
        subtitle: subParts.join(' · ') || undefined,
        category: 'recording',
        icon: Film,
        to: `/training/recordings?play=${r.id}`,
        keywords: r.tags.join(' '),
      })
    }

    /* Employee Directory entries — searchable by name, title, or
       station. Clicking lands on /directory; the user finds the card
       there. Email goes into the hidden `keywords` field so typing
       "@wallercountyems.com" doesn't pollute every result with a long
       email subtitle. */
    for (const d of directoryEntries.value) {
      const subParts: string[] = []
      if (d.title) subParts.push(d.title)
      if (d.station) subParts.push(d.station)
      if (d.shift) subParts.push(`Shift ${d.shift}`)
      results.push({
        id: `employee:${d.id}`,
        title: d.fullName,
        subtitle: subParts.join(' · ') || undefined,
        category: 'employee',
        icon: Contact,
        to: '/directory',
        keywords: `${d.email} ${d.phone ?? ''}`.trim(),
      })
    }

    /* Upcoming training sessions. */
    for (const t of trainingEvents.value) {
      const dateLabel = t.date
        ? new Date(t.date).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC',
          })
        : ''
      const sub = [dateLabel, t.time, t.location].filter(Boolean).join(' · ')
      results.push({
        id: `training:${t.id}`,
        title: t.title,
        subtitle: sub || undefined,
        category: 'training',
        icon: GraduationCap,
        to: '/training',
      })
    }

    return results
  })

  /** Categories rendered in this fixed order on the overlay so the
   *  most-used surfaces (pages, quick links) sit on top. */
  const CATEGORY_ORDER: SearchCategory[] = [
    'page',
    'quick-link',
    'employee',
    'hospital',
    'station',
    'training',
    'recording',
  ]
  const CATEGORY_LABELS: Record<SearchCategory, string> = {
    page: 'Pages',
    'quick-link': 'Quick Links',
    employee: 'Employees',
    hospital: 'Hospitals',
    station: 'Stations',
    training: 'Classes',
    recording: 'Recordings',
  }

  function search(query: string, limitPerCategory = 6) {
    const filtered = allResults.value.filter((r) =>
      matchesQuery(query, r.title, r.subtitle, r.keywords),
    )
    const buckets: Array<{ category: SearchCategory; label: string; results: SearchResult[] }> = []
    for (const cat of CATEGORY_ORDER) {
      const inCat = filtered.filter((r) => r.category === cat).slice(0, limitPerCategory)
      if (inCat.length > 0) {
        buckets.push({ category: cat, label: CATEGORY_LABELS[cat], results: inCat })
      }
    }
    return buckets
  }

  return { allResults, search, CATEGORY_LABELS }
}
