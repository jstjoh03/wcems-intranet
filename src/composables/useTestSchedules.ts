import { ref } from 'vue'
import { supabase } from '@/lib/supabase'

/**
 * FTEP test scheduling — rows in ftep_test_schedules plus the
 * user_shift_days() RPC that returns the days a trainee is actually on
 * shift (rotation + pickups/trades/events, minus time off and seat
 * displacement). All testing happens while the employee is on duty, so
 * the picker only ever offers those days (Justin, 2026-12-08).
 */

export interface TestSchedule {
  id: string
  userId: string
  transition: string
  kind: 'credentialing' | 'protocol_exam' | 'megacode' | 'other'
  scheduledDate: string
  startTime: string
  endTime: string
  location: string
  status: 'scheduled' | 'completed' | 'canceled'
  note: string | null
  inviteSentAt: string | null
}

export interface ShiftDay {
  workDate: string
  unitCode: string | null
  how: string
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRow(r: any): TestSchedule {
  return {
    id: r.id,
    userId: r.user_id,
    transition: r.transition,
    kind: r.kind,
    scheduledDate: r.scheduled_date,
    startTime: String(r.start_time).slice(0, 5),
    endTime: String(r.end_time).slice(0, 5),
    location: r.location,
    status: r.status,
    note: r.note,
    inviteSentAt: r.invite_sent_at,
  }
}

export function useTestSchedules() {
  const busy = ref(false)
  const error = ref<string | null>(null)

  async function listFor(userId: string): Promise<TestSchedule[]> {
    const { data, error: e } = await supabase
      .from('ftep_test_schedules')
      .select('*')
      .eq('user_id', userId)
      .neq('status', 'canceled')
      .order('scheduled_date')
    if (e) {
      error.value = e.message
      return []
    }
    return (data ?? []).map(mapRow)
  }

  async function shiftDays(userId: string, days = 45): Promise<ShiftDay[]> {
    const { data, error: e } = await supabase.rpc('user_shift_days', {
      p_user: userId,
      p_days: days,
    })
    if (e) {
      error.value = e.message
      return []
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (data ?? []).map((r: any) => ({
      workDate: r.work_date,
      unitCode: r.unit_code,
      how: r.how,
    }))
  }

  async function create(input: {
    userId: string
    transition: string
    kind: TestSchedule['kind']
    scheduledDate: string
    startTime: string
    endTime: string
    note?: string
  }): Promise<{ ok: true; row: TestSchedule } | { ok: false; error: string }> {
    busy.value = true
    error.value = null
    const { data: me } = await supabase.auth.getUser()
    const { data, error: e } = await supabase
      .from('ftep_test_schedules')
      .insert({
        user_id: input.userId,
        transition: input.transition,
        kind: input.kind,
        scheduled_date: input.scheduledDate,
        start_time: input.startTime,
        end_time: input.endTime,
        note: input.note?.trim() || null,
        created_by: me.user
          ? (await supabase.from('app_users').select('id').eq('auth_user_id', me.user.id).maybeSingle()).data?.id
          : null,
      })
      .select('*')
      .single()
    busy.value = false
    if (e) {
      error.value = e.message
      return { ok: false, error: e.message }
    }
    return { ok: true, row: mapRow(data) }
  }

  async function cancel(id: string): Promise<boolean> {
    const { error: e } = await supabase
      .from('ftep_test_schedules')
      .update({ status: 'canceled', updated_at: new Date().toISOString() })
      .eq('id', id)
    if (e) error.value = e.message
    return !e
  }

  return { busy, error, listFor, shiftDays, create, cancel }
}
