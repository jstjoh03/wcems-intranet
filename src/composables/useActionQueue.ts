import { computed, type Ref } from 'vue'
import type { PipelinePerson } from '@/types'
import {
  activeTransitionFor,
  jurisprudenceStatus,
  openGapCount,
  requirementStatus,
} from '@/constants/pipelineGates'
import { usePipeline } from '@/composables/usePipeline'
import { useActionDismissals, dismissalKey } from '@/composables/useActionDismissals'

/**
 * The Action Center work queue, computed live from the pipeline — LMS
 * reassignments (jurisprudence + per-cycle items), missing/expiring
 * card classes, licenses ≤ 90 days, overdue phase targets, and people
 * ready to advance. Lifted out of the old PipelineActionCenter panel so
 * the /clinical/action-center page and the hub summary cards share one
 * computation. `groups` excludes items with an active dismissal;
 * `allGroups` is the raw queue (used to tell whether a stored dismissal
 * still suppresses anything).
 */

export interface ActionItem {
  /** Stable identity: person · item · due date — dismissals key on it. */
  key: string
  person: PipelinePerson
  /** What it's about — "HEART Training", "BLS Provider", "TX license". */
  item: string
  /** Short status phrase — "required before", "expires", "no card on file". */
  status: string
  /** ISO date for the right-hand column, when one applies. */
  when: string | null
  severity: 'due' | 'warn' | 'info'
}

export interface ActionGroup {
  key: string
  title: string
  hint: string
  items: ActionItem[]
}

export function fmtWhen(iso: string | null): string {
  if (!iso) return '—'
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

const byWhen = (a: ActionItem, b: ActionItem) =>
  (a.when ?? '9999').localeCompare(b.when ?? '9999') ||
  a.person.fullName.localeCompare(b.person.fullName)

export function useActionQueue(people: Ref<PipelinePerson[]>) {
  const { gatesFor, requirements, completionsFor } = usePipeline()
  const { activeByKey } = useActionDismissals()

  const allGroups = computed<ActionGroup[]>(() => {
    const today = new Date()
    const day = 86_400_000
    const active = people.value.filter((p) => !p.record.pending)

    const mk = (
      person: PipelinePerson,
      item: string,
      status: string,
      when: string | null,
      severity: ActionItem['severity'],
    ): ActionItem => ({ key: dismissalKey(person.userId, item, when), person, item, status, when, severity })

    function licDays(p: PipelinePerson): number | null {
      const exp = p.record.txLicenseExpiresAt
      if (!exp) return null
      return Math.ceil((new Date(`${exp}T00:00:00`).getTime() - today.getTime()) / day)
    }

    /* Only people inside the 6-month due window land here — an
       out-of-cycle completion earlier in the license just carries a
       "required before <expiry>" tag on the file instead. */
    const juris: ActionItem[] = active
      .map((p) => ({ p, js: jurisprudenceStatus(p.record, today) }))
      .filter((x) => x.js.state === 'due')
      .map(({ p, js }) =>
        mk(p, 'TX Jurisprudence', js.requiredBefore ? 'required before' : 'not on file this cycle', js.requiredBefore, 'due'),
      )

    /* Requirement engine: annual + per-cycle items → the LMS bucket;
       card classes (certification) → the cards bucket. Items with NO
       completion on file stay quiet until data lands (Paycom import /
       first LMS entries) — flagging all ~75 people at once is noise.
       Per-cycle items are the exception: they go due (even with nothing
       on file) once the 6-month license window opens, and stay quiet
       as a tag before that. */
    const lmsItems: ActionItem[] = []
    const cardItems: ActionItem[] = []
    for (const req of requirements.value.filter((r) => r.active)) {
      const bucket = req.cycle === 'certification' ? cardItems : lmsItems
      for (const p of active) {
        /* Level-scoped requirements only nag the levels they apply to —
           an AEMT's lapsed ACLS card is not agency business. */
        if (
          req.requiredLevels.length > 0 &&
          (!p.record.certLevel || !req.requiredLevels.includes(p.record.certLevel))
        )
          continue
        const st = requirementStatus(req, completionsFor(p.userId), p.record, today)
        if (req.cycle === 'per_cert_cycle') {
          /* Tracked-only per-cycle items (no required levels) stay quiet
             for people with nothing on file. */
          if (req.requiredLevels.length === 0 && !st.latest) continue
          if (st.state === 'due') bucket.push(mk(p, req.name, 'required before', st.dueAt, 'due'))
          continue
        }
        if (!st.latest) {
          /* Rollout deadline (initial_due_at) approaching or passed —
             surface it like a per-cycle "required before" item. With no
             deadline set, nothing-on-file stays quiet (the ALERRT rule). */
          if (req.initialDueAt && (st.state === 'due' || st.state === 'expiring'))
            bucket.push(mk(p, req.name, 'required before', st.dueAt, st.state === 'due' ? 'due' : 'warn'))
          continue
        }
        if (st.state === 'due') {
          bucket.push(mk(p, req.name, 'expired', st.dueAt, 'due'))
        } else if (st.state === 'expiring') {
          bucket.push(mk(p, req.name, 'expires', st.dueAt, 'warn'))
        }
      }
    }

    /* Required CARD classes with NOTHING on file — the level decides
       what's required (EMTs: BLS/HandTevy/EVOC; medics add ACLS/PALS).
       Expired cards are already covered by the buckets above; this
       catches the people who never uploaded the cert to Paycom at all.
       Per-cycle items are excluded — they get the deadline-tag
       treatment, not a missing-card alarm. */
    const missing: ActionItem[] = []
    for (const req of requirements.value.filter(
      (r) => r.active && r.cycle === 'certification' && r.requiredLevels.length > 0,
    )) {
      for (const p of active) {
        const lvl = p.record.certLevel
        if (!lvl || !req.requiredLevels.includes(lvl)) continue
        const st = requirementStatus(req, completionsFor(p.userId), p.record, today)
        if (!st.latest) {
          /* A future rollout deadline keeps a brand-new card class out of
             the red list until it passes (warn row inside 60 days). */
          if (req.initialDueAt && st.state !== 'due') {
            if (st.state === 'expiring') missing.push(mk(p, req.name, 'required before', st.dueAt, 'warn'))
            continue
          }
          missing.push(mk(p, req.name, 'no card on file', null, 'due'))
        }
      }
    }
    missing.sort((a, b) => a.person.fullName.localeCompare(b.person.fullName) || a.item.localeCompare(b.item))

    const lic: ActionItem[] = active
      .map((p) => ({ p, d: licDays(p) }))
      .filter((x): x is { p: PipelinePerson; d: number } => x.d !== null && x.d <= 90)
      .sort((a, b) => a.d - b.d)
      .map(({ p, d }) =>
        mk(
          p,
          'TX license',
          d < 0 ? `EXPIRED ${-d}d ago` : `expires in ${d}d`,
          p.record.txLicenseExpiresAt,
          d < 0 ? 'due' : 'warn',
        ),
      )

    const overdue: ActionItem[] = active
      .filter((p) => {
        const t = p.record.workingTargetAt
        return p.record.workingPhase && t && new Date(`${t}T00:00:00`).getTime() < today.getTime()
      })
      .map((p) =>
        mk(p, `Phase target (${p.record.workingPhase})`, 'passed — follow up', p.record.workingTargetAt, 'warn'),
      )
      .sort(byWhen)

    const ready: ActionItem[] = active
      .filter((p) => activeTransitionFor(p.record) && openGapCount(p.record, gatesFor(p.record.id)) === 0)
      .map((p) => mk(p, 'All gates complete', 'schedule board / advancement', null, 'info'))

    return [
      { key: 'lms', title: 'Reassign in LMS', hint: 'jurisprudence & recurring trainings', items: [...juris, ...lmsItems].sort(byWhen) },
      { key: 'missing', title: 'Missing required certs', hint: 'no card on file for their level', items: missing },
      { key: 'cards', title: 'Card classes', hint: 'expiring or lapsed', items: cardItems.sort(byWhen) },
      { key: 'lic', title: 'Licenses', hint: '≤ 90 days or expired', items: lic },
      { key: 'follow', title: 'Follow-ups', hint: 'phase targets passed', items: overdue },
      { key: 'ready', title: 'Ready to advance', hint: 'schedule boards', items: ready },
    ]
  })

  /** The queue minus active dismissals — what the pages render. */
  const groups = computed<ActionGroup[]>(() =>
    allGroups.value
      .map((g) => ({ ...g, items: g.items.filter((i) => !activeByKey.value.has(i.key)) }))
      .filter((g) => g.items.length > 0),
  )

  /** Every key the queue currently computes, dismissed or not. */
  const openKeys = computed(() => {
    const s = new Set<string>()
    for (const g of allGroups.value) for (const i of g.items) s.add(i.key)
    return s
  })

  const totalCount = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
  const suppressedCount = computed(
    () => allGroups.value.reduce((n, g) => n + g.items.length, 0) - totalCount.value,
  )

  return { allGroups, groups, openKeys, totalCount, suppressedCount }
}
