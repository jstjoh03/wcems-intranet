import { ref } from 'vue'
import { supabase } from '@/lib/supabase'
import { allRows } from '@/lib/pagedSelect'
import { useAuthStore } from '@/stores/auth'

/**
 * Megacode run counts for the credentialing gates (2026-12-02):
 * P1→P2 requires TWO in-charge passes per the printed checklist, so
 * the gate needs the live pass count, not just "a row exists".
 * Loaded once per session; crew sessions that can't read the table
 * (RLS) just leave counts at 0 and the gate falls back to its stored
 * row.
 */

interface RunRow {
  userId: string
  transition: string | null
  passed: boolean
}

const rows = ref<RunRow[]>([])
const loaded = ref(false)
let inFlight: Promise<void> | null = null

export function useMegacodeRuns() {
  const auth = useAuthStore()

  async function load(): Promise<void> {
    if (loaded.value) return
    if (inFlight) return inFlight
    inFlight = (async () => {
      if (auth.usingDevStub) {
        loaded.value = true
        return
      }
      const res = await allRows<Record<string, unknown>>((from, to) =>
        supabase
          .from('megacode_runs')
          .select('id, user_id, transition, passed')
          .order('completed_at', { ascending: false })
          .order('id')
          .range(from, to),
      )
      if (!res.error) {
        rows.value = res.rows.map((r) => ({
          userId: String(r.user_id),
          transition: (r.transition as string) ?? null,
          passed: !!r.passed,
        }))
        loaded.value = true
      }
    })().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  /** Marks the cache stale so the next load() refetches (post-run). */
  function invalidate() {
    loaded.value = false
  }

  function passCountFor(userId: string, transition: string): number {
    return rows.value.filter((r) => r.userId === userId && r.transition === transition && r.passed)
      .length
  }

  return { rows, loaded, load, invalidate, passCountFor }
}
