import type { Component } from 'vue'
import {
  Users,
  Building2,
  Settings,
  Hospital,
  BarChart3,
  Boxes,
  ClipboardList,
  Upload,
  GraduationCap,
  Film,
  ShieldCheck,
  FileText,
  LayoutGrid,
  Heart,
  MessageCircleQuestion,
  Activity,
  IdCard,
  QrCode,
  BookOpen,
  ExternalLink,
  CalendarDays,
} from 'lucide-vue-next'

/**
 * The one registry behind the Admin Console (/admin): the shell rail,
 * the overview's domain cards, and the "jump to any setting" search all
 * read from here. Adding an admin surface means adding ONE entry — the
 * drawer stays a single "Admin Console" link (redesign, 2026-12-01:
 * seventeen flat "Manage…" links read as chaos).
 *
 * `to` routes inside the portal. Entries whose pages live outside the
 * /admin shell (clinical, training-manage, equipment, the chromeless
 * tools) still belong in the registry — the console is the index of
 * EVERY admin surface, wherever it renders. `external` marks the ones
 * that leave the shell so the rail can hint it.
 */

export interface AdminEntry {
  label: string
  /** Portal route. Exactly one of `to` / `url`. */
  to?: string
  /** External link (new tab). */
  url?: string
  icon: Component
  /** Extra search terms beyond the label. */
  keywords?: string
  /** Renders outside the /admin shell (own chrome or another module). */
  external?: boolean
  /** Short line for the overview cards + search results. */
  hint?: string
}

export interface AdminGroup {
  key: string
  title: string
  entries: AdminEntry[]
}

export const ADMIN_GROUPS: AdminGroup[] = [
  {
    key: 'people',
    title: 'People & access',
    entries: [
      { label: 'Employees & roles', to: '/admin/employees', icon: Users, keywords: 'users accounts roles deactivate app_users', hint: 'Accounts, roles, activation' },
      { label: 'Admin staff page', to: '/admin/admin-staff', icon: Building2, keywords: 'leadership directory chiefs', hint: 'The public Admin Staff page' },
    ],
  },
  {
    key: 'operations',
    title: 'Operations',
    entries: [
      { label: 'Stations', to: '/admin/stations', icon: Settings, keywords: 'bases locations', hint: 'Stations and their details' },
      { label: 'Hospitals & door codes', to: '/admin/hospitals', icon: Hospital, keywords: 'facility capabilities stroke pci codes', hint: 'Capabilities, codes, contacts' },
      { label: 'Call volume', to: '/admin/call-volume', icon: BarChart3, keywords: 'insights stats runs', hint: 'Monthly numbers behind Insights' },
      { label: 'Event equipment', to: '/equipment/manage', icon: Boxes, external: true, keywords: 'registry checkout', hint: 'Registry and checkouts' },
    ],
  },
  {
    key: 'clinical',
    title: 'Clinical',
    entries: [
      { label: 'Action Center', to: '/clinical/action-center', icon: ClipboardList, external: true, keywords: 'compliance certs dismiss queue tracked items requirement catalog', hint: 'Work queue, tracked items, notifications' },
      { label: 'Data imports', to: '/clinical/imports', icon: Upload, external: true, keywords: 'paycom ems1 jurisprudence bbp certifications import', hint: 'Paycom / EMS1 with run history' },
    ],
  },
  {
    key: 'training',
    title: 'Training',
    entries: [
      { label: 'Card classes & lectures', to: '/training/manage', icon: GraduationCap, external: true, keywords: 'aha acls bls pals instructors registrations', hint: 'The instructor mini-site' },
      { label: 'Upcoming classes page', to: '/admin/training', icon: CalendarDays, keywords: 'schedule classes list', hint: 'What the crew-facing page shows' },
      { label: 'Training library', to: '/admin/training-recordings', icon: Film, keywords: 'recordings videos', hint: 'Recorded trainings' },
      { label: 'Required training', to: '/admin/required-training', icon: ShieldCheck, keywords: 'assignments completion sign-off', hint: 'Assignments and completion' },
    ],
  },
  {
    key: 'content',
    title: 'Content & comms',
    entries: [
      { label: 'Policies', to: '/admin/policies', icon: FileText, keywords: 'documents acknowledgement', hint: 'Documents and acknowledgements' },
      { label: 'Quick links', to: '/admin/quick-links', icon: LayoutGrid, keywords: 'dashboard shortcuts', hint: 'The dashboard link grid' },
      { label: 'Kudos', to: '/admin/kudos', icon: Heart, keywords: 'recognition shoutouts', hint: 'Recognition posts' },
      { label: 'Question of the Week', to: '/admin/qotw', icon: MessageCircleQuestion, keywords: 'engagement poll queue', hint: 'Queue and history' },
    ],
  },
  {
    key: 'data',
    title: 'Data & integrations',
    entries: [
      { label: 'Usage & analytics', to: '/admin/usage', icon: Activity, keywords: 'adoption stats sessions', hint: 'Who uses what' },
      { label: 'Protocols manager', to: '/admin/protocols', icon: BookOpen, external: true, keywords: 'guidelines medications', hint: 'The protocols app (own window)' },
    ],
  },
  {
    key: 'tools',
    title: 'Tools',
    entries: [
      { label: 'Badge maker', to: '/admin/badge-maker', icon: IdCard, external: true, keywords: 'id cards print', hint: 'ID badges (own window)' },
      { label: 'Business cards', to: '/admin/contact-cards', icon: QrCode, keywords: 'qr contact', hint: 'QR contact cards' },
      { label: 'Assistant', to: '/admin/assistant', icon: MessageCircleQuestion, keywords: 'ai chat scout', hint: 'Admin assistant' },
      { label: 'Protocol Review Wizard', url: 'https://claude.ai/code/artifact/9b248f36-5169-40b1-a6ee-ae9bb34ab7da', icon: ExternalLink, keywords: 'md review', hint: 'MD-session tool (external)' },
    ],
  },
]

export const ADMIN_ENTRIES: Array<AdminEntry & { group: string }> = ADMIN_GROUPS.flatMap((g) =>
  g.entries.map((e) => ({ ...e, group: g.title })),
)
