import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { isEmtBasic } from '@/constants/pipelineGates'
import type {
  FtepPhaseProgress,
  GateStatus,
  PipelineGateProgress,
  PipelinePerson,
  PipelinePhase,
  PipelineRecord,
  PipelineRequirement,
  PipelineRequirementCompletion,
  PipelineTransition,
  RequirementCycle,
} from '@/types'

/**
 * Clinical Development pipeline state.
 *
 * Reads pipeline_records (joined with app_users identity) plus
 * pipeline_gate_progress and pipeline_editors. RLS does the real
 * gatekeeping: board viewers (supervisors/admins, pipeline editors,
 * FTOs) get every row, everyone else gets only their own — the same
 * queries serve both the board and the "My Progress" page.
 *
 * WRITES are a person-specific grant (pipeline_editors), NOT an admin
 * right — portal admins aren't all clinical staff. `canEdit` reflects
 * the current user's row in that table.
 *
 * Module-level singleton per house convention.
 */

interface RecordRow {
  id: string
  user_id: string
  cleared_phase: PipelinePhase | null
  working_phase: PipelinePhase | null
  working_started_at: string | null
  working_target_at: string | null
  pending: boolean
  pip_active: boolean
  training_hold: boolean
  pip_started_at: string | null
  pip_reason: string | null
  in_p3_process: boolean
  in_aemt_upgrade: boolean
  legacy_track: boolean
  p2_accelerated: boolean
  level: string | null
  is_fto: boolean
  fto_name: string | null
  cert_level: string | null
  tx_license_number: string | null
  tx_license_expires_at: string | null
  tx_jurisprudence_at: string | null
  bloodborne_pathogen_at: string | null
  op_iq_access: boolean
  narc_safe_access: boolean
  clinical_excluded: boolean | null
  op_iq_granted_at: string | null
  narc_safe_granted_at: string | null
  est_p2_ready_at: string | null
  coverage_note: string | null
  blocker_note: string | null
  notes: string | null
  updated_at: string
  person: {
    id: string
    full_name: string
    shift: string | null
    station: string | null
    title: string | null
    photo_url: string | null
    active: boolean
    account_type: string
  } | null
}

interface GateRow {
  id: string
  record_id: string
  transition: PipelineTransition
  gate_key: string
  status: GateStatus
  value: string | null
  completed_at: string | null
  note: string | null
  completed_by_user: { full_name: string } | null
}

const RECORD_SELECT =
  'id, user_id, cleared_phase, working_phase, working_started_at, working_target_at, ' +
  'pending, pip_active, pip_started_at, pip_reason, training_hold, in_p3_process, in_aemt_upgrade, legacy_track, p2_accelerated, ' +
  'level, is_fto, fto_name, cert_level, tx_license_number, tx_license_expires_at, ' +
  'tx_jurisprudence_at, bloodborne_pathogen_at, op_iq_access, narc_safe_access, clinical_excluded, ' +
  'op_iq_granted_at, narc_safe_granted_at, ' +
  'est_p2_ready_at, coverage_note, blocker_note, notes, updated_at, ' +
  'person:app_users!pipeline_records_user_id_fkey(id, full_name, shift, station, title, photo_url, active, account_type)'

const GATE_SELECT =
  'id, record_id, transition, gate_key, status, value, completed_at, note, ' +
  'completed_by_user:app_users!pipeline_gate_progress_completed_by_fkey(full_name)'

function rowToRecord(r: RecordRow): PipelineRecord {
  return {
    id: r.id,
    userId: r.user_id,
    clearedPhase: r.cleared_phase,
    workingPhase: r.working_phase,
    workingStartedAt: r.working_started_at,
    workingTargetAt: r.working_target_at,
    pending: r.pending,
    pipActive: r.pip_active,
    trainingHold: r.training_hold ?? false,
    pipStartedAt: r.pip_started_at,
    pipReason: r.pip_reason,
    inP3Process: r.in_p3_process,
    inAemtUpgrade: r.in_aemt_upgrade,
    legacyTrack: r.legacy_track,
    p2Accelerated: r.p2_accelerated ?? false,
    level: r.level,
    isFto: r.is_fto,
    ftoName: r.fto_name,
    certLevel: r.cert_level,
    txLicenseNumber: r.tx_license_number,
    txLicenseExpiresAt: r.tx_license_expires_at,
    txJurisprudenceAt: r.tx_jurisprudence_at,
    bloodbornePathogenAt: r.bloodborne_pathogen_at,
    opIqAccess: r.op_iq_access,
    narcSafeAccess: r.narc_safe_access,
    clinicalExcluded: r.clinical_excluded ?? false,
    opIqGrantedAt: r.op_iq_granted_at,
    narcSafeGrantedAt: r.narc_safe_granted_at,
    estP2ReadyAt: r.est_p2_ready_at,
    coverageNote: r.coverage_note,
    blockerNote: r.blocker_note,
    notes: r.notes,
    updatedAt: r.updated_at,
  }
}

function rowToGate(r: GateRow): PipelineGateProgress {
  return {
    id: r.id,
    recordId: r.record_id,
    transition: r.transition,
    gateKey: r.gate_key,
    status: r.status,
    value: r.value,
    completedAt: r.completed_at,
    completedByName: r.completed_by_user?.full_name ?? null,
    note: r.note,
  }
}

const people = ref<PipelinePerson[]>([])
/** Full list incl. deactivated employees — name/file lookups only. */
const allPeople = ref<PipelinePerson[]>([])
const gates = ref<PipelineGateProgress[]>([])
const phaseProgress = ref<FtepPhaseProgress[]>([])
const editorIds = ref<string[]>([])
const requirements = ref<PipelineRequirement[]>([])
const completions = ref<PipelineRequirementCompletion[]>([])
const loading = ref(false)
const errorMessage = ref<string | null>(null)
const lastFetchedAt = ref<Date | null>(null)
let loadStarted = false
let realtimeSubscribed = false
let devSeeded = false

/* Dev-stub fixture: a representative slice of the real board (active
   progression, ghost cohort, credentialed, FTO, PIP, license warning)
   so the page is testable without a live session. */
function seedDevFixture() {
  if (devSeeded) return
  devSeeded = true
  const base: Omit<PipelineRecord, 'id' | 'userId'> = {
    clearedPhase: null,
    workingPhase: null,
    workingStartedAt: null,
    workingTargetAt: null,
    pending: false,
    pipActive: false,
    trainingHold: false,
    pipStartedAt: null,
    pipReason: null,
    inP3Process: false,
    inAemtUpgrade: false,
    legacyTrack: false,
    p2Accelerated: false,
    level: null,
    isFto: false,
    ftoName: null,
    certLevel: null,
    txLicenseNumber: null,
    txLicenseExpiresAt: null,
    txJurisprudenceAt: null,
    bloodbornePathogenAt: null,
    opIqAccess: false,
    narcSafeAccess: false,
    clinicalExcluded: false,
    opIqGrantedAt: null,
    narcSafeGrantedAt: null,
    estP2ReadyAt: null,
    coverageNote: null,
    blockerNote: null,
    notes: null,
    updatedAt: new Date().toISOString(),
  }
  const mk = (
    id: string,
    fullName: string,
    shift: string | null,
    station: string | null,
    patch: Partial<PipelineRecord>,
  ): PipelinePerson => ({
    record: { ...base, id: `rec-${id}`, userId: id, ...patch },
    userId: id,
    fullName,
    shift,
    station,
    title: null,
    photoUrl: null,
    active: true,
  })
  people.value = [
    mk('dev-1', 'Thomas Kim', 'C', '271', {
      clearedPhase: 'P1', workingPhase: 'P2', workingStartedAt: '2026-06-26',
      workingTargetAt: '2026-07-31', level: 'P1', certLevel: 'EMT-P',
      legacyTrack: true, txLicenseExpiresAt: '2027-08-31',
      opIqAccess: true, opIqGrantedAt: '2026-06-26',
      narcSafeAccess: true, narcSafeGrantedAt: '2026-06-26',
      coverageNote: 'HIGH – full truck with no P2-cap',
    }),
    mk('dev-2', 'Brianna Smith', null, null, {
      pending: true, workingPhase: 'NEOP', workingStartedAt: '2026-08-17',
      level: 'P1C', certLevel: 'EMT-P',
    }),
    mk('dev-3', 'Ashley Dodd', 'C', '242', {
      clearedPhase: 'FinalRelease', inP3Process: true, level: 'FTO', isFto: true,
      certLevel: 'LP', txLicenseExpiresAt: '2029-08-31',
    }),
    mk('dev-4', 'Cody Sholar', 'C', '231', {
      clearedPhase: 'FinalRelease', pipActive: true, pipReason: 'Documentation quality', trainingHold: true,
      level: 'ADV', certLevel: 'ADV EMT', txLicenseExpiresAt: '2029-05-31',
    }),
    mk('dev-5', 'Tristan Murphy', 'A', '206', {
      clearedPhase: 'FinalRelease', level: 'EMT', certLevel: 'EMT-B',
      txLicenseExpiresAt: '2026-09-30',
    }),
    /* EC — EMT candidate on the Guide v1.2 track (BLS ICR form). */
    mk('dev-6', 'Aslan Sukolics', 'B', '211', {
      clearedPhase: 'NEOP', workingPhase: 'FTR', workingStartedAt: '2026-11-02',
      workingTargetAt: '2027-01-31', level: 'EC', certLevel: 'EMT-B',
      txLicenseExpiresAt: '2030-06-30',
    }),
  ]
  editorIds.value = ['dev-admin']
  /* Mirror of the live catalog so the manager + person modal render in dev. */
  const req = (
    id: string,
    name: string,
    cycle: RequirementCycle,
    sort: number,
    requiredLevels: string[],
    notes: string | null = null,
    initialDueAt: string | null = null,
  ): PipelineRequirement => ({ id, name, cycle, active: true, sort, notes, requiredLevels, initialDueAt })
  requirements.value = [
    req('dev-req-1', 'BLS Provider', 'certification', 10, ['EMT-B', 'ADV EMT', 'EMT-P', 'LP'], 'AHA card — expirations tracked in Paycom'),
    req('dev-req-2', 'ACLS Provider', 'certification', 20, ['EMT-P', 'LP']),
    req('dev-req-3', 'Annual Protocol Test', 'annual', 50, []),
    req('dev-req-4', 'ALERRT', 'annual', 55, ['EMT-B', 'ADV EMT', 'EMT-P', 'LP'], 'Company-wide rollout', '2026-12-20'),
    req('dev-req-5', 'HEART Training', 'annual', 100, ['EMT-B', 'ADV EMT', 'EMT-P', 'LP'], 'Required annually by agency policy', '2027-01-31'),
  ]
  allPeople.value = people.value
  lastFetchedAt.value = new Date()
}

/** PostgREST caps any select at 1,000 rows and truncates SILENTLY.
 *  The 2026-12-08 credentialing-history backfill pushed
 *  pipeline_gate_progress past that, and fresh check-offs vanished
 *  from the capped load (writes saved; the reload dropped them).
 *  Page through explicitly for tables that can grow. */
async function fetchAllRows(
  table: string,
  select: string,
): Promise<{ data: Record<string, unknown>[]; error: { message: string } | null }> {
  const out: Record<string, unknown>[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select(select).range(from, from + PAGE - 1)
    if (error) return { data: out, error }
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]))
    if (!data || data.length < PAGE) break
  }
  return { data: out, error: null }
}

async function loadAll() {
  loading.value = true
  errorMessage.value = null
  const [recRes, gateRes, edRes, reqRes, compRes, phaseRes] = await Promise.all([
    supabase.from('pipeline_records').select(RECORD_SELECT),
    fetchAllRows('pipeline_gate_progress', GATE_SELECT),
    supabase.from('pipeline_editors').select('user_id'),
    supabase
      .from('pipeline_requirements')
      .select('id, name, cycle, active, sort, notes, required_levels, initial_due_at')
      .order('sort'),
    fetchAllRows('pipeline_requirement_completions', 'id, requirement_id, user_id, completed_at, expires_at, source, note'),
    supabase
      .from('ftep_phase_progress')
      .select('id, record_id, phase_key, fto_user_id, fto_name, started_at, completed_at, note, scheduled_days'),
  ])
  const err =
    recRes.error ?? gateRes.error ?? edRes.error ?? reqRes.error ?? compRes.error ?? phaseRes.error
  if (err) {
    console.error('[pipeline] load failed:', err.message)
    errorMessage.value = err.message
    loading.value = false
    return
  }
  /* Deactivated employees stay in allPeople so their name still
     renders on past ICR/DOR submissions, phase history, and their
     clinical file stays reachable — dropping them entirely rendered
     "Staff" everywhere (Tara Roth, 2026-09-21). Rosters, counts, and
     pickers keep using the active-only `people`. */
  const mapped = ((recRes.data ?? []) as unknown as RecordRow[])
    .filter((r) => r.person && r.person.account_type === 'person')
    .map((r) => ({
      record: rowToRecord(r),
      userId: r.person!.id,
      fullName: r.person!.full_name,
      shift: r.person!.shift,
      station: r.person!.station,
      title: r.person!.title,
      photoUrl: r.person!.photo_url,
      active: r.person!.active,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
  allPeople.value = mapped
  people.value = mapped.filter((p) => p.active)
  gates.value = ((gateRes.data ?? []) as unknown as GateRow[]).map(rowToGate)
  editorIds.value = (edRes.data ?? []).map((e) => e.user_id as string)
  requirements.value = (reqRes.data ?? []).map((r) => ({
    id: r.id as string,
    name: r.name as string,
    cycle: r.cycle as RequirementCycle,
    active: r.active as boolean,
    sort: r.sort as number,
    notes: (r.notes ?? null) as string | null,
    requiredLevels: ((r.required_levels ?? []) as string[]),
    initialDueAt: (r.initial_due_at ?? null) as string | null,
  }))
  completions.value = (compRes.data ?? []).map((c) => ({
    id: c.id as string,
    requirementId: c.requirement_id as string,
    userId: c.user_id as string,
    completedAt: c.completed_at as string,
    expiresAt: (c.expires_at ?? null) as string | null,
    source: c.source as string,
    note: (c.note ?? null) as string | null,
  }))
  phaseProgress.value = (phaseRes.data ?? []).map((p) => ({
    id: p.id as string,
    recordId: p.record_id as string,
    phaseKey: p.phase_key as string,
    ftoUserId: (p.fto_user_id ?? null) as string | null,
    ftoName: (p.fto_name ?? null) as string | null,
    startedAt: (p.started_at ?? null) as string | null,
    completedAt: (p.completed_at ?? null) as string | null,
    note: (p.note ?? null) as string | null,
    scheduledDays: ((p.scheduled_days ?? []) as string[]).slice().sort(),
  }))
  lastFetchedAt.value = new Date()
  loading.value = false
}

function subscribeRealtime() {
  if (realtimeSubscribed) return
  realtimeSubscribed = true
  /* Coalesced refetch: pipeline edits arrive in bursts (gate check-off
     + record touch), and rows need their app_users join anyway. */
  let timer: ReturnType<typeof setTimeout> | null = null
  const queueReload = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void loadAll(), 250)
  }
  supabase
    .channel('pipeline')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pipeline_records' }, queueReload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pipeline_gate_progress' }, queueReload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ftep_phase_progress' }, queueReload)
    .subscribe()
}

export interface SaveRecordInput extends Partial<Omit<PipelineRecord, 'id' | 'userId' | 'updatedAt'>> {
  userId: string
}

function recordPatch(input: SaveRecordInput): Record<string, unknown> {
  const map: Record<string, string> = {
    clearedPhase: 'cleared_phase',
    workingPhase: 'working_phase',
    workingStartedAt: 'working_started_at',
    workingTargetAt: 'working_target_at',
    pending: 'pending',
    pipActive: 'pip_active',
    pipStartedAt: 'pip_started_at',
    pipReason: 'pip_reason',
    inP3Process: 'in_p3_process',
    inAemtUpgrade: 'in_aemt_upgrade',
    legacyTrack: 'legacy_track',
    p2Accelerated: 'p2_accelerated',
    level: 'level',
    isFto: 'is_fto',
    ftoName: 'fto_name',
    txLicenseNumber: 'tx_license_number',
    txLicenseExpiresAt: 'tx_license_expires_at',
    txJurisprudenceAt: 'tx_jurisprudence_at',
    bloodbornePathogenAt: 'bloodborne_pathogen_at',
    opIqAccess: 'op_iq_access',
    narcSafeAccess: 'narc_safe_access',
    clinicalExcluded: 'clinical_excluded',
    opIqGrantedAt: 'op_iq_granted_at',
    narcSafeGrantedAt: 'narc_safe_granted_at',
    estP2ReadyAt: 'est_p2_ready_at',
    coverageNote: 'coverage_note',
    blockerNote: 'blocker_note',
    notes: 'notes',
  }
  const patch: Record<string, unknown> = {}
  for (const [camel, snake] of Object.entries(map)) {
    if (camel in input) patch[snake] = (input as unknown as Record<string, unknown>)[camel]
  }
  return patch
}

export function usePipeline() {
  const auth = useAuthStore()
  const isLive = !auth.usingDevStub

  if (isLive && !loadStarted) {
    loadStarted = true
    void loadAll()
    subscribeRealtime()
  } else if (!isLive) {
    seedDevFixture()
  }

  const myUserId = computed(() => auth.appUser?.id ?? null)

  /* Person-specific grant. Dev-stub: mirror the admin toggle so the
     role switcher can exercise both UIs. */
  const canEdit = computed(() =>
    /* A demo visitor renders the editor surfaces (the DB's demo guards
       abort any actual write), so the admin tour shows the real thing. */
    isLive
      ? (myUserId.value !== null && editorIds.value.includes(myUserId.value)) || auth.isDemo
      : auth.isAdmin,
  )

  const myRecord = computed<PipelinePerson | null>(
    () => people.value.find((p) => p.userId === myUserId.value) ?? null,
  )

  /* Board = supervisors/admins by role, editors by grant, FTOs by their
     own record flag. RLS enforces the same server-side; this just picks
     which page shell renders. */
  const canViewBoard = computed(
    () =>
      auth.isSupervisor ||
      canEdit.value ||
      (myRecord.value?.record.isFto ?? false),
  )

  const ready = computed(() => !loading.value && (lastFetchedAt.value !== null || !isLive))

  function gatesFor(recordId: string): PipelineGateProgress[] {
    return gates.value.filter((g) => g.recordId === recordId)
  }

  async function refresh() {
    if (!isLive) return
    await loadAll()
  }

  async function saveRecord(input: SaveRecordInput) {
    if (!isLive) return
    const patch = recordPatch(input)
    const existing = people.value.find((p) => p.userId === input.userId)
    if (existing) {
      const { error } = await supabase
        .from('pipeline_records')
        .update(patch)
        .eq('id', existing.record.id)
      if (error) throw error
    } else {
      const { error } = await supabase
        .from('pipeline_records')
        .insert({ user_id: input.userId, ...patch })
      if (error) throw error
    }
    await loadAll()
  }

  async function setGate(
    recordId: string,
    transition: PipelineTransition,
    gateKey: string,
    status: GateStatus,
    value?: string | null,
    completedAt?: string | null,
  ) {
    if (!isLive) return
    const done = status === 'complete' || status === 'na'
    const { error } = await supabase.from('pipeline_gate_progress').upsert(
      {
        record_id: recordId,
        transition,
        gate_key: gateKey,
        status,
        value: value ?? null,
        completed_at: done ? (completedAt ?? new Date().toISOString().slice(0, 10)) : null,
        completed_by: done ? myUserId.value : null,
      },
      { onConflict: 'record_id,transition,gate_key' },
    )
    if (error) throw error
  }

  async function clearGate(recordId: string, transition: PipelineTransition, gateKey: string) {
    if (!isLive) return
    const { error } = await supabase
      .from('pipeline_gate_progress')
      .delete()
      .match({ record_id: recordId, transition, gate_key: gateKey })
    if (error) throw error
  }

  /** "+ Start onboarding": put someone into a working phase. */
  async function startOnboarding(
    userId: string,
    workingPhase: PipelinePhase,
    startedAt: string,
    targetAt: string | null,
  ) {
    await saveRecord({
      userId,
      workingPhase,
      workingStartedAt: startedAt,
      workingTargetAt: targetAt,
      pending: false,
    })
  }

  /** Promote: cleared ← working. The next rung is NOT auto-enrolled —
   *  past P2 there is nothing to automatically work toward
   *  (FinalRelease is a cleared status; P3 is an opt-in flag), and
   *  enrolling the next phase is a deliberate act via Edit record →
   *  Enroll. */
  async function promote(person: PipelinePerson) {
    const r = person.record
    if (!r.workingPhase) return
    const emtB = isEmtBasic(r.certLevel)
    /* An EC finishing field training (working FTR, EMT-B cert) clears
       straight to Final Release — that IS the EMT credential, and the
       scheduler flips EC → EMT off that status (Guide v1.2). */
    const cleared =
      r.workingPhase === 'FinalRelease' || (emtB && r.workingPhase === 'FTR')
        ? 'FinalRelease'
        : r.workingPhase
    /* The credential level rides along with the cleared rung — promote
     * used to leave it behind, so Thomas Kim cleared P2 while his file
     * kept saying P1 (Justin, 2026-10-27). FinalRelease is a status,
     * not a rung, and hand-set labels (P4 / FTO) are never clobbered. */
    const LEVEL_FOR_PHASE: Record<string, string> = emtB
      ? { NEOP: 'EC', FinalRelease: 'EMT' }
      : { NEOP: 'P1C', FTR: 'P1C', P1: 'P1', P2: 'P2', P3: 'P3' }
    const nextLevel = LEVEL_FOR_PHASE[cleared]
    const levelIsRung = !r.level || ['P1C', 'P1', 'P2', 'P3', 'EC', 'EMT'].includes(r.level)
    await saveRecord({
      userId: person.userId,
      clearedPhase: cleared,
      workingPhase: null,
      workingStartedAt: null,
      workingTargetAt: null,
      pending: false,
      ...(nextLevel && levelIsRung ? { level: nextLevel } : {}),
    })
  }

  function completionsFor(userId: string): PipelineRequirementCompletion[] {
    return completions.value.filter((c) => c.userId === userId)
  }

  async function addCompletion(input: {
    requirementId: string
    userId: string
    completedAt: string
    expiresAt?: string | null
    source?: string
    note?: string | null
  }) {
    if (!isLive) return
    const { error } = await supabase.from('pipeline_requirement_completions').insert({
      requirement_id: input.requirementId,
      user_id: input.userId,
      completed_at: input.completedAt,
      expires_at: input.expiresAt ?? null,
      source: input.source ?? 'manual',
      note: input.note ?? null,
    })
    if (error) throw error
    await loadAll()
  }

  async function removeCompletion(id: string) {
    if (!isLive) return
    const { error } = await supabase.from('pipeline_requirement_completions').delete().eq('id', id)
    if (error) throw error
    await loadAll()
  }

  async function addRequirement(name: string, cycle: RequirementCycle) {
    if (!isLive) return
    const { error } = await supabase
      .from('pipeline_requirements')
      .insert({ name, cycle, sort: 200 })
    if (error) throw error
    await loadAll()
  }

  async function setRequirementActive(id: string, active: boolean) {
    if (!isLive) return
    const { error } = await supabase.from('pipeline_requirements').update({ active }).eq('id', id)
    if (error) throw error
    await loadAll()
  }

  /** Edit a catalog row in place — name, renewal cycle, level scoping,
   *  display order, notes. Only the fields present in the patch change. */
  async function updateRequirement(
    id: string,
    patch: {
      name?: string
      cycle?: RequirementCycle
      requiredLevels?: string[]
      sort?: number
      notes?: string | null
      initialDueAt?: string | null
    },
  ) {
    if (!isLive) return
    const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (patch.name !== undefined) row.name = patch.name
    if (patch.cycle !== undefined) row.cycle = patch.cycle
    if (patch.requiredLevels !== undefined) row.required_levels = patch.requiredLevels
    if (patch.sort !== undefined) row.sort = patch.sort
    if (patch.notes !== undefined) row.notes = patch.notes
    if (patch.initialDueAt !== undefined) row.initial_due_at = patch.initialDueAt
    const { error } = await supabase.from('pipeline_requirements').update(row).eq('id', id)
    if (error) throw error
    await loadAll()
  }

  function phasesFor(recordId: string): FtepPhaseProgress[] {
    return phaseProgress.value.filter((p) => p.recordId === recordId)
  }

  /** Upsert one phase's state (FTO assignment, start/complete dates). */
  async function setPhaseProgress(
    recordId: string,
    phaseKey: string,
    patch: {
      ftoUserId?: string | null
      ftoName?: string | null
      startedAt?: string | null
      completedAt?: string | null
      note?: string | null
      scheduledDays?: string[]
    },
  ) {
    if (!isLive) return
    const existing = phaseProgress.value.find(
      (p) => p.recordId === recordId && p.phaseKey === phaseKey,
    )
    const { error } = await supabase.from('ftep_phase_progress').upsert(
      {
        record_id: recordId,
        phase_key: phaseKey,
        fto_user_id: patch.ftoUserId !== undefined ? patch.ftoUserId : (existing?.ftoUserId ?? null),
        fto_name: patch.ftoName !== undefined ? patch.ftoName : (existing?.ftoName ?? null),
        started_at: patch.startedAt !== undefined ? patch.startedAt : (existing?.startedAt ?? null),
        completed_at: patch.completedAt !== undefined ? patch.completedAt : (existing?.completedAt ?? null),
        note: patch.note !== undefined ? patch.note : (existing?.note ?? null),
        scheduled_days:
          patch.scheduledDays !== undefined
            ? patch.scheduledDays.filter(Boolean).sort()
            : (existing?.scheduledDays ?? []),
      },
      { onConflict: 'record_id,phase_key' },
    )
    if (error) throw error
    await loadAll()
  }

  async function clearPhaseProgress(recordId: string, phaseKey: string) {
    if (!isLive) return
    const { error } = await supabase
      .from('ftep_phase_progress')
      .delete()
      .eq('record_id', recordId)
      .eq('phase_key', phaseKey)
    if (error) throw error
    await loadAll()
  }

  async function addEditor(userId: string) {
    if (!isLive) return
    const { error } = await supabase.from('pipeline_editors').insert({ user_id: userId })
    if (error) throw error
    await loadAll()
  }

  async function removeEditor(userId: string) {
    if (!isLive) return
    const { error } = await supabase.from('pipeline_editors').delete().eq('user_id', userId)
    if (error) throw error
    await loadAll()
  }

  return {
    people,
    allPeople,
    gates,
    editorIds,
    requirements,
    completions,
    loading,
    ready,
    errorMessage,
    canEdit,
    canViewBoard,
    myRecord,
    gatesFor,
    phasesFor,
    setPhaseProgress,
    clearPhaseProgress,
    completionsFor,
    refresh,
    saveRecord,
    setGate,
    clearGate,
    startOnboarding,
    promote,
    addCompletion,
    removeCompletion,
    addRequirement,
    setRequirementActive,
    updateRequirement,
    addEditor,
    removeEditor,
  }
}
