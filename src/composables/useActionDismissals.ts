import { computed, ref } from 'vue'
import { supabase } from '@/lib/supabase'
import { allRows } from '@/lib/pagedSelect'
import { useAuthStore } from '@/stores/auth'

/**
 * Persisted Action Center suppressions (pipeline_dismissals). Items in
 * the Action Center are computed live from the pipeline, so dismissing
 * one stores a suppression keyed by (person, item, due date) instead of
 * deleting anything. A record change produces a new key and the item
 * reopens by itself; snoozes also lapse on their `until` date.
 */

export type DismissReason = 'handled' | 'na' | 'snooze'

export interface ActionDismissal {
  id: string
  userId: string
  personName: string
  item: string
  dueOn: string | null
  reason: DismissReason
  until: string | null
  note: string | null
  createdByName: string | null
  createdAt: string
}

export function dismissalKey(userId: string, item: string, dueOn: string | null): string {
  return `${userId}|${item}|${dueOn ?? ''}`
}

const DEV_KEY = 'wcems-dev-action-dismissals'

const rows = ref<ActionDismissal[]>([])
const ready = ref(false)
let loadStarted = false

interface DbRow {
  id: string
  user_id: string
  person_name: string
  item: string
  due_on: string | null
  reason: DismissReason
  until: string | null
  note: string | null
  created_by_name: string | null
  created_at: string
}

function mapRow(r: DbRow): ActionDismissal {
  return {
    id: r.id,
    userId: r.user_id,
    personName: r.person_name,
    item: r.item,
    dueOn: r.due_on,
    reason: r.reason,
    until: r.until,
    note: r.note,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
  }
}

async function loadLive() {
  const { rows: data, error } = await allRows<DbRow>((from, to) =>
    supabase
      .from('pipeline_dismissals')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  )
  if (!error) rows.value = data.map(mapRow)
  ready.value = true
}

function loadDev() {
  try {
    rows.value = JSON.parse(localStorage.getItem(DEV_KEY) ?? '[]') as ActionDismissal[]
  } catch {
    rows.value = []
  }
  ready.value = true
}

function persistDev() {
  localStorage.setItem(DEV_KEY, JSON.stringify(rows.value))
}

export function useActionDismissals() {
  const auth = useAuthStore()
  const isLive = !auth.usingDevStub

  if (!loadStarted) {
    loadStarted = true
    if (isLive) void loadLive()
    else loadDev()
  }

  /** Suppressions in force right now, by computed-item key. */
  const activeByKey = computed(() => {
    const today = new Date().toISOString().slice(0, 10)
    const map = new Map<string, ActionDismissal>()
    for (const d of rows.value) {
      if (d.reason === 'snooze' && (!d.until || d.until < today)) continue
      map.set(dismissalKey(d.userId, d.item, d.dueOn), d)
    }
    return map
  })

  async function dismiss(input: {
    userId: string
    personName: string
    item: string
    dueOn: string | null
    reason: DismissReason
    note?: string | null
  }): Promise<ActionDismissal> {
    const until =
      input.reason === 'snooze'
        ? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
        : null
    if (!isLive) {
      const row: ActionDismissal = {
        id: crypto.randomUUID(),
        userId: input.userId,
        personName: input.personName,
        item: input.item,
        dueOn: input.dueOn,
        reason: input.reason,
        until,
        note: input.note ?? null,
        createdByName: auth.appUser?.fullName ?? null,
        createdAt: new Date().toISOString(),
      }
      rows.value = [row, ...rows.value.filter((r) => dismissalKey(r.userId, r.item, r.dueOn) !== dismissalKey(row.userId, row.item, row.dueOn))]
      persistDev()
      return row
    }
    const { data, error } = await supabase
      .from('pipeline_dismissals')
      .insert({
        user_id: input.userId,
        person_name: input.personName,
        item: input.item,
        due_on: input.dueOn,
        reason: input.reason,
        until,
        note: input.note ?? null,
        created_by: auth.appUser?.id ?? null,
        created_by_name: auth.appUser?.fullName ?? null,
      })
      .select('*')
      .single()
    if (error) {
      /* Unique violation = someone else already dismissed it — resync. */
      await loadLive()
      throw new Error(error.message)
    }
    const row = mapRow(data as DbRow)
    rows.value = [row, ...rows.value]
    return row
  }

  /** Delete a suppression — the item reappears if it still computes. */
  async function reopen(id: string) {
    const prev = rows.value
    rows.value = rows.value.filter((r) => r.id !== id)
    if (!isLive) {
      persistDev()
      return
    }
    const { error } = await supabase.from('pipeline_dismissals').delete().eq('id', id)
    if (error) {
      rows.value = prev
      throw new Error(error.message)
    }
  }

  return { rows, ready, activeByKey, dismiss, reopen }
}
