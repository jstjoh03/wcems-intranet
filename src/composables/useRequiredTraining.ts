import { ref, computed } from 'vue'
import { supabase } from '@/lib/supabase'
import { allRows } from '@/lib/pagedSelect'
import { useAuthStore } from '@/stores/auth'
import type {
  EmploymentType,
  RequiredTraining,
  RequiredTrainingCompletion,
  RequiredTrainingOverride,
  Role,
  ShiftLetter,
  VideoSource,
} from '@/types'

/**
 * Required training: crew-facing list + a single admin CRUD surface.
 *
 * Module-singleton refs are shared across consumers (dashboard banner,
 * /training/required, /admin/required-training). One load on first use,
 * realtime keeps it fresh.
 */

interface TrainingRow {
  id: string
  title: string
  description: string
  video_source: VideoSource
  video_ref: string
  duration_seconds: number | null
  required_by: string | null
  audience_roles: string[] | null
  audience_shifts: string[] | null
  audience_employment_types: string[] | null
  audience_event_label: string | null
  audience_event_from: string | null
  audience_event_to: string | null
  attestation_statement: string
  quiz: unknown | null
  show_in_library: boolean
  thumbnail_url: string | null
  active: boolean
  created_by: string | null
  created_at: string
  updated_at: string
}

interface CompletionRow {
  id: string
  required_training_id: string
  user_id: string
  started_at: string
  completed_at: string | null
  signature_data: string | null
  signed_method: 'self' | 'admin_marked'
  marked_by: string | null
  marked_note: string | null
  quiz_score: number | null
  attestation_signed: boolean
  certificate_storage_path: string | null
  watch_seconds: number | null
  video_completed_at: string | null
  created_at: string
  updated_at: string
}

function trainingFromRow(r: TrainingRow): RequiredTraining {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    videoSource: r.video_source,
    videoRef: r.video_ref,
    durationSeconds: r.duration_seconds,
    requiredBy: r.required_by,
    audienceRoles: (r.audience_roles ?? []) as Role[],
    audienceShifts: (r.audience_shifts ?? []) as ShiftLetter[],
    audienceEmploymentTypes: (r.audience_employment_types ?? []) as EmploymentType[],
    audienceEventLabel: r.audience_event_label ?? null,
    audienceEventFrom: r.audience_event_from ?? null,
    audienceEventTo: r.audience_event_to ?? null,
    attestationStatement: r.attestation_statement,
    quiz: r.quiz,
    showInLibrary: r.show_in_library,
    thumbnailUrl: r.thumbnail_url ?? null,
    active: r.active,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function completionFromRow(r: CompletionRow): RequiredTrainingCompletion {
  return {
    id: r.id,
    requiredTrainingId: r.required_training_id,
    userId: r.user_id,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    signatureData: r.signature_data,
    signedMethod: r.signed_method,
    markedBy: r.marked_by,
    markedNote: r.marked_note,
    quizScore: r.quiz_score,
    attestationSigned: r.attestation_signed,
    certificateStoragePath: r.certificate_storage_path,
    watchSeconds: Number(r.watch_seconds ?? 0),
    videoCompletedAt: r.video_completed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

interface OverrideRow {
  id: string
  required_training_id: string
  user_id: string
  included: boolean
}

function overrideFromRow(r: OverrideRow): RequiredTrainingOverride {
  return {
    id: r.id,
    requiredTrainingId: r.required_training_id,
    userId: r.user_id,
    included: r.included,
  }
}

const trainings = ref<RequiredTraining[]>([])
const completions = ref<RequiredTrainingCompletion[]>([])
const overrides = ref<RequiredTrainingOverride[]>([])
/** trainingId → user ids currently scheduled on that module's event.
 *  Loaded alongside the modules; the KEEP-IN-STEP twin of the server
 *  sweep in sched-notify (rt_event). */
const eventRosters = ref<Record<string, string[]>>({})
const ready = ref(false)
let loadStarted = false

/** Who is scheduled on this event right now? Entries match by the
 *  event's label (or the entry note for label-only rows) inside the
 *  module's date window. Fails quiet to an empty roster — users
 *  without schedule read access simply aren't event staff. */
async function loadEventRosters(list: RequiredTraining[]): Promise<void> {
  const eventModules = list.filter((t) => t.audienceEventLabel)
  if (eventModules.length === 0) {
    eventRosters.value = {}
    return
  }
  const next: Record<string, string[]> = {}
  for (const t of eventModules) {
    const from = t.audienceEventFrom ?? '1970-01-01'
    const to = t.audienceEventTo ?? '2999-12-31'
    /* Unbounded default window ('1970'→'2999') — paged past the
       1,000-row cap so old event rosters never silently truncate. */
    const res = await allRows<Record<string, unknown>>((lo, hi) =>
      supabase
        .from('sched_entries')
        .select('user_id, note, event:sched_events(label)')
        .eq('kind', 'event')
        .eq('status', 'scheduled')
        .not('user_id', 'is', null)
        .gte('work_date', from)
        .lte('work_date', to)
        .order('work_date')
        .order('id')
        .range(lo, hi),
    )
    if (res.error) {
      next[t.id] = []
      continue
    }
    const label = t.audienceEventLabel
    const ids = new Set<string>()
    for (const r of res.rows as Array<{
      user_id: string
      note: string | null
      event: { label: string | null } | { label: string | null }[] | null
    }>) {
      const ev = Array.isArray(r.event) ? r.event[0] : r.event
      if ((ev?.label ?? null) === label || r.note === label) ids.add(r.user_id)
    }
    next[t.id] = [...ids]
  }
  eventRosters.value = next
}

/* ── Knowledge tests ──────────────────────────────────────────────────
   Questions and the answer key live server-side (rt_quiz_questions is
   admin-only under RLS); crew fetch numbered questions and submit
   answers through SECURITY DEFINER RPCs that also enforce the video
   gate. The module's `quiz` jsonb carries display metadata only:
   { passPct, count }. */

export interface RtQuizConfig {
  passPct?: number
  count?: number
}

export interface RtQuizQuestionPublic {
  id: string
  no: number
  prompt: string
  options: string[]
}

export interface RtQuizResult {
  score: number
  passed: boolean
  passPct: number
  correct: number
  total: number
  missed: number[]
}

/** Post-pass review row — the answer key rides along, so the RPC only
 *  releases these once the caller has a passing quiz_score. */
export interface RtQuizReviewQuestion {
  no: number
  prompt: string
  options: string[]
  correctIdx: number
  pickedIdx: number | null
}

export interface RtQuizQuestionAdmin {
  id: string | null
  sort: number
  prompt: string
  options: string[]
  correctIdx: number
  active: boolean
}

const TRAINING_COLUMNS =
  'id, title, description, video_source, video_ref, duration_seconds, required_by, audience_roles, audience_shifts, audience_employment_types, audience_event_label, audience_event_from, audience_event_to, attestation_statement, quiz, show_in_library, thumbnail_url, active, created_by, created_at, updated_at'

const COMPLETION_COLUMNS =
  'id, required_training_id, user_id, started_at, completed_at, signature_data, signed_method, marked_by, marked_note, quiz_score, attestation_signed, certificate_storage_path, watch_seconds, video_completed_at, created_at, updated_at'

const OVERRIDE_COLUMNS = 'id, required_training_id, user_id, included'

async function load() {
  if (loadStarted) return
  loadStarted = true
  const auth = useAuthStore()
  if (auth.usingDevStub) {
    /* One module with a knowledge test + the video already finished, so
       the detail view's video → test → attestation chain renders in
       preview (writes still stub out). */
    trainings.value = [
      {
        id: 'dev-rt-1',
        title: 'Dev Protocol Updates (stub)',
        description: 'Dev fixture — exercises the knowledge-test flow.',
        videoSource: 'direct',
        videoRef: 'https://example.com/dev.mp4',
        durationSeconds: 60,
        requiredBy: null,
        audienceRoles: [],
        audienceShifts: [],
        audienceEmploymentTypes: [],
        audienceEventLabel: null,
        audienceEventFrom: null,
        audienceEventTo: null,
        attestationStatement: '',
        quiz: { passPct: 80, count: 2 },
        showInLibrary: false,
        thumbnailUrl: null,
        active: true,
        createdBy: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]
    /* A second module mirroring the 45 early completers: signed BEFORE
       the test existed → shows "Test pending" on the list. */
    trainings.value.push({
      ...trainings.value[0]!,
      id: 'dev-rt-2',
      title: 'Dev Signed-Before-Test (stub)',
      description: 'Signed attestation + pending knowledge test.',
    })
    /* Roster-view fixtures (2026-11-04): one completion per state for
       the fixture employees RequiredTrainingRosterView seeds in dev —
       signed+test-passed, signed+test-pending, in-progress; absence =
       not started. */
    const rtcBase = {
      requiredTrainingId: 'dev-rt-1',
      signatureData: null,
      signedMethod: 'self' as const,
      markedBy: null,
      markedNote: null,
      certificateStoragePath: null,
      watchSeconds: 60,
      videoCompletedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
    }
    completions.value = [
      {
        ...rtcBase, id: 'dev-rtc-e1', userId: 'dev-emp-1',
        completedAt: '2026-10-30T15:00:00Z', attestationSigned: true, quizScore: 93,
      },
      {
        ...rtcBase, id: 'dev-rtc-e2', userId: 'dev-emp-2',
        completedAt: '2026-10-28T15:00:00Z', attestationSigned: true, quizScore: null,
      },
      {
        ...rtcBase, id: 'dev-rtc-e3', userId: 'dev-emp-3',
        completedAt: null, attestationSigned: false, quizScore: null,
      },
      {
        id: 'dev-rtc-2',
        requiredTrainingId: 'dev-rt-2',
        userId: auth.appUser?.id ?? 'dev-user',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        signatureData: null,
        signedMethod: 'self',
        markedBy: null,
        markedNote: null,
        quizScore: null,
        attestationSigned: true,
        certificateStoragePath: null,
        watchSeconds: 60,
        videoCompletedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'dev-rtc-1',
        requiredTrainingId: 'dev-rt-1',
        userId: auth.appUser?.id ?? 'dev-user',
        startedAt: new Date().toISOString(),
        completedAt: null,
        signatureData: null,
        signedMethod: 'self',
        markedBy: null,
        markedNote: null,
        quizScore: null,
        attestationSigned: false,
        certificateStoragePath: null,
        watchSeconds: 60,
        videoCompletedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]
    ready.value = true
    return
  }

  const [tRes, cRes, oRes] = await Promise.all([
    supabase
      .from('required_trainings')
      .select(TRAINING_COLUMNS)
      .order('created_at', { ascending: false }),
    supabase
      .from('required_training_completions')
      .select(COMPLETION_COLUMNS),
    supabase
      .from('required_training_user_overrides')
      .select(OVERRIDE_COLUMNS),
  ])
  if (tRes.error) console.error('[required-training] modules load:', tRes.error.message)
  if (cRes.error) console.error('[required-training] completions load:', cRes.error.message)
  if (oRes.error) console.error('[required-training] overrides load:', oRes.error.message)
  trainings.value = (tRes.data ?? []).map((r) => trainingFromRow(r as TrainingRow))
  completions.value = (cRes.data ?? []).map((r) => completionFromRow(r as CompletionRow))
  overrides.value = (oRes.data ?? []).map((r) => overrideFromRow(r as OverrideRow))
  await loadEventRosters(trainings.value)
  ready.value = true
}

export interface SaveTrainingInput {
  id?: string
  title: string
  description: string
  videoSource: VideoSource
  videoRef: string
  durationSeconds: number | null
  requiredBy: string | null
  audienceRoles: Role[]
  audienceShifts: ShiftLetter[]
  audienceEmploymentTypes: EmploymentType[]
  audienceEventLabel: string | null
  audienceEventFrom: string | null
  audienceEventTo: string | null
  attestationStatement: string
  showInLibrary: boolean
  thumbnailUrl: string | null
  active: boolean
}

export function useRequiredTraining() {
  const auth = useAuthStore()
  void load()

  /* Does THIS user fall within the audience filter for THIS module,
     before per-user overrides? Three-axis intersect (role × shift ×
     employment_type); empty array on any axis = match-all. */
  function matchesAudienceFilter(t: RequiredTraining, userId: string): boolean {
    // We need the user's role / shift / employmentType. For the signed-in
    // user we read from the auth store; for other users (admin roster
    // view) the caller passes their app_users row separately via
    // matchesAudienceFilterForUser below.
    if (auth.appUser?.id !== userId) {
      // Caller should use matchesAudienceFilterForUser with explicit
      // user fields; this path only handles the signed-in user.
      return false
    }
    const u = auth.appUser
    /* Event-tied module: the audience IS the event roster. */
    if (t.audienceEventLabel) return (eventRosters.value[t.id] ?? []).includes(u.id)
    const roleOk = t.audienceRoles.length === 0 || t.audienceRoles.includes(u.role)
    const shiftOk =
      t.audienceShifts.length === 0 ||
      (u.shift !== null && t.audienceShifts.includes(u.shift))
    const etOk =
      t.audienceEmploymentTypes.length === 0 ||
      t.audienceEmploymentTypes.includes(u.employmentType)
    return roleOk && shiftOk && etOk
  }

  /* Audience filter check for an arbitrary user (used by the admin
     roster view, where we have the user's role/shift/etc. from a
     separate app_users query rather than auth.appUser). */
  function matchesAudienceFilterForUser(
    t: RequiredTraining,
    user: { id?: string; role: Role; shift: ShiftLetter | null; employmentType: EmploymentType },
  ): boolean {
    /* Event-tied module: membership comes from the schedule, so the
       caller must supply the user's id (the roster view does). */
    if (t.audienceEventLabel)
      return !!user.id && (eventRosters.value[t.id] ?? []).includes(user.id)
    const roleOk = t.audienceRoles.length === 0 || t.audienceRoles.includes(user.role)
    const shiftOk =
      t.audienceShifts.length === 0 ||
      (user.shift !== null && t.audienceShifts.includes(user.shift))
    const etOk =
      t.audienceEmploymentTypes.length === 0 ||
      t.audienceEmploymentTypes.includes(user.employmentType)
    return roleOk && shiftOk && etOk
  }

  /* Final required-for-this-user check: audience filter result, with
     a per-user override row overriding it (true = force-include,
     false = force-exclude). */
  function isRequiredForUser(
    t: RequiredTraining,
    user: { id: string; role: Role; shift: ShiftLetter | null; employmentType: EmploymentType },
  ): boolean {
    const override = overrides.value.find(
      (o) => o.requiredTrainingId === t.id && o.userId === user.id,
    )
    if (override) return override.included
    return matchesAudienceFilterForUser(t, user)
  }

  /* Filter to the modules this user is in the audience for. Admins see
     every active module on the crew list too, but the banner / status
     pills are still computed against their own completion record. */
  const activeForUser = computed<RequiredTraining[]>(() => {
    const u = auth.appUser
    if (!u) return []
    return trainings.value.filter((t) => {
      if (!t.active) return false
      const userShape = {
        id: u.id,
        role: u.role,
        shift: u.shift,
        employmentType: u.employmentType,
      }
      return isRequiredForUser(t, userShape)
    })
  })

  /* Per-training override for a specific user. Null = no override on
     file (audience filter decides). */
  function getOverride(trainingId: string, userId: string): RequiredTrainingOverride | null {
    return (
      overrides.value.find(
        (o) => o.requiredTrainingId === trainingId && o.userId === userId,
      ) ?? null
    )
  }

  /* Set / clear a per-user override. Pass `included` to set it,
     pass `null` to clear (revert to audience filter). */
  async function setOverride(
    trainingId: string,
    userId: string,
    included: boolean | null,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: true }
    const existing = getOverride(trainingId, userId)
    if (included === null) {
      if (!existing) return { ok: true }
      const { error } = await supabase
        .from('required_training_user_overrides')
        .delete()
        .eq('id', existing.id)
      if (error) return { ok: false, error: error.message }
      overrides.value = overrides.value.filter((o) => o.id !== existing.id)
      return { ok: true }
    }
    const { data, error } = await supabase
      .from('required_training_user_overrides')
      .upsert(
        {
          required_training_id: trainingId,
          user_id: userId,
          included,
          created_by: auth.appUser?.id ?? null,
        },
        { onConflict: 'required_training_id,user_id' },
      )
      .select(OVERRIDE_COLUMNS)
      .single()
    if (error) return { ok: false, error: error.message }
    const row = overrideFromRow(data as OverrideRow)
    overrides.value = [...overrides.value.filter((o) => o.id !== row.id), row]
    return { ok: true }
  }

  function completionFor(trainingId: string, userId?: string): RequiredTrainingCompletion | null {
    const uid = userId ?? auth.appUser?.id
    if (!uid) return null
    return completions.value.find(
      (c) => c.requiredTrainingId === trainingId && c.userId === uid,
    ) ?? null
  }

  function isComplete(trainingId: string, userId?: string): boolean {
    return completionFor(trainingId, userId)?.attestationSigned === true
  }

  /** The module carries a test this user hasn't passed yet. Tracked
   *  separately from the attestation (Justin, 11/02) — a signed module
   *  with the test still open counts as outstanding work. */
  function testPending(t: RequiredTraining, userId?: string): boolean {
    const q = (t.quiz ?? null) as RtQuizConfig | null
    if (!q || typeof q !== 'object' || (q.count ?? 0) === 0) return false
    return (completionFor(t.id, userId)?.quizScore ?? null) == null
  }

  const outstandingCount = computed(() =>
    activeForUser.value.filter((t) => !isComplete(t.id) || testPending(t)).length,
  )

  /* Mark "started" — fire once when the user first plays the video so
     even partial views are recorded. Idempotent: if a row already
     exists (started or signed), no-op. */
  async function markStarted(trainingId: string): Promise<void> {
    if (auth.usingDevStub) return
    const uid = auth.appUser?.id
    if (!uid) return
    const existing = completionFor(trainingId)
    if (existing) return
    const { data, error } = await supabase
      .from('required_training_completions')
      .insert({
        required_training_id: trainingId,
        user_id: uid,
        signed_method: 'self',
        attestation_signed: false,
      })
      .select(COMPLETION_COLUMNS)
      .single()
    if (error) {
      // Race: someone else may have inserted. Ignore.
      if (error.code !== '23505') console.warn('[required-training] markStarted:', error.message)
      return
    }
    completions.value = [...completions.value, completionFromRow(data as CompletionRow)]
  }

  /* The singleton cache has no realtime feed — a phone that was already
     open while the laptop finished the video would never learn about it
     (Justin, 2026-10-25). The module view refreshes its own row from the
     server on mount and whenever the tab comes back to the foreground. */
  async function refreshCompletion(trainingId: string): Promise<void> {
    if (auth.usingDevStub) return
    const uid = auth.appUser?.id
    if (!uid) return
    const { data, error } = await supabase
      .from('required_training_completions')
      .select(COMPLETION_COLUMNS)
      .eq('required_training_id', trainingId)
      .eq('user_id', uid)
      .maybeSingle()
    if (error || !data) return
    const row = completionFromRow(data as CompletionRow)
    completions.value = [...completions.value.filter((c) => c.id !== row.id), row]
  }

  /* Cross-device watch progress (Justin, 2026-10-24): the completion
     row created at first play carries the furthest-watched position and
     when the video finished, so a video watched to the end on a laptop
     unlocks the attestation on a phone. The view throttles calls;
     localStorage remains the per-second cache on each device. The
     plain-progress update is guarded with lt(watch_seconds) so a device
     holding a stale cache can never regress a further-along server
     value. */
  async function saveWatchProgress(
    trainingId: string,
    seconds: number,
    videoCompleted = false,
  ): Promise<void> {
    if (auth.usingDevStub) return
    const uid = auth.appUser?.id
    if (!uid) return
    const secs = Math.max(0, Math.round(seconds))
    const existing = completionFor(trainingId)
    if (existing) {
      if (!videoCompleted && secs <= existing.watchSeconds) return
      if (videoCompleted && existing.videoCompletedAt && secs <= existing.watchSeconds) return
      let q = supabase
        .from('required_training_completions')
        .update({
          watch_seconds: secs,
          ...(videoCompleted && !existing.videoCompletedAt
            ? { video_completed_at: new Date().toISOString() }
            : {}),
        })
        .eq('id', existing.id)
      if (!videoCompleted) q = q.lt('watch_seconds', secs)
      const { data, error } = await q.select(COMPLETION_COLUMNS).maybeSingle()
      if (error) {
        console.warn('[required-training] saveWatchProgress:', error.message)
        return
      }
      if (data) {
        const row = completionFromRow(data as CompletionRow)
        completions.value = [...completions.value.filter((c) => c.id !== row.id), row]
      }
      return
    }
    const { data, error } = await supabase
      .from('required_training_completions')
      .insert({
        required_training_id: trainingId,
        user_id: uid,
        signed_method: 'self',
        attestation_signed: false,
        watch_seconds: secs,
        ...(videoCompleted ? { video_completed_at: new Date().toISOString() } : {}),
      })
      .select(COMPLETION_COLUMNS)
      .single()
    if (error) {
      // 23505 = raced markStarted; the next throttled call lands as an update.
      if (error.code !== '23505') console.warn('[required-training] saveWatchProgress:', error.message)
      return
    }
    completions.value = [...completions.value, completionFromRow(data as CompletionRow)]
  }

  /* Self-attest: flip the existing (or insert + flip) completion row
     to attestation_signed=true with the signature data url. */
  async function submitAttestation(
    trainingId: string,
    signatureData: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const uid = auth.appUser?.id
    if (!uid) return { ok: false, error: 'Sign in first.' }
    if (auth.usingDevStub) {
      const existing = completionFor(trainingId)
      const next: RequiredTrainingCompletion = existing
        ? { ...existing, attestationSigned: true, completedAt: new Date().toISOString(), signatureData, signedMethod: 'self' }
        : {
            id: crypto.randomUUID(),
            requiredTrainingId: trainingId,
            userId: uid,
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            signatureData,
            signedMethod: 'self',
            markedBy: null,
            markedNote: null,
            quizScore: null,
            attestationSigned: true,
            certificateStoragePath: null,
            watchSeconds: 0,
            videoCompletedAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }
      completions.value = [
        ...completions.value.filter((c) => c.id !== next.id),
        next,
      ]
      return { ok: true }
    }
    const { data, error } = await supabase
      .from('required_training_completions')
      .upsert(
        {
          required_training_id: trainingId,
          user_id: uid,
          signature_data: signatureData,
          signed_method: 'self',
          attestation_signed: true,
          completed_at: new Date().toISOString(),
        },
        { onConflict: 'required_training_id,user_id' },
      )
      .select(COMPLETION_COLUMNS)
      .single()
    if (error) return { ok: false, error: error.message }
    const row = completionFromRow(data as CompletionRow)
    completions.value = [
      ...completions.value.filter((c) => c.id !== row.id),
      row,
    ]
    return { ok: true }
  }

  /* Admin: mark a specific user complete (Teams session attendance,
     in-person sign-off, etc.) via the SECURITY DEFINER RPC. */
  async function adminMarkComplete(
    trainingId: string,
    targetUserId: string,
    note?: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: true }
    const { error } = await supabase.rpc('admin_mark_required_training_complete', {
      training_id: trainingId,
      target_user_id: targetUserId,
      note: note ?? null,
    })
    if (error) return { ok: false, error: error.message }
    // Re-fetch the affected completion so the cache reflects the change.
    const { data } = await supabase
      .from('required_training_completions')
      .select(COMPLETION_COLUMNS)
      .eq('required_training_id', trainingId)
      .eq('user_id', targetUserId)
      .maybeSingle()
    if (data) {
      const row = completionFromRow(data as CompletionRow)
      completions.value = [
        ...completions.value.filter((c) => c.id !== row.id),
        row,
      ]
    }
    return { ok: true }
  }

  /* Admin: mark only the VIDEO portion watched (group viewing on one
     screen — Justin, 2026-12-08). Quiz + attestation stay with the
     employee; their next visit to the training opens at the quiz. */
  async function adminMarkVideoWatched(
    trainingId: string,
    targetUserId: string,
    note?: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: true }
    const { error } = await supabase.rpc('admin_mark_required_training_video', {
      training_id: trainingId,
      target_user_id: targetUserId,
      note: note ?? null,
    })
    if (error) return { ok: false, error: error.message }
    const { data } = await supabase
      .from('required_training_completions')
      .select(COMPLETION_COLUMNS)
      .eq('required_training_id', trainingId)
      .eq('user_id', targetUserId)
      .maybeSingle()
    if (data) {
      const row = completionFromRow(data as CompletionRow)
      completions.value = [
        ...completions.value.filter((c) => c.id !== row.id),
        row,
      ]
    }
    return { ok: true }
  }

  /* Admin CRUD on modules. */
  async function saveTraining(input: SaveTrainingInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    const row = {
      title: input.title.trim(),
      description: input.description.trim(),
      video_source: input.videoSource,
      video_ref: input.videoRef.trim(),
      duration_seconds: input.durationSeconds,
      required_by: input.requiredBy,
      audience_roles: input.audienceRoles,
      audience_shifts: input.audienceShifts,
      audience_employment_types: input.audienceEmploymentTypes,
      audience_event_label: input.audienceEventLabel,
      audience_event_from: input.audienceEventFrom,
      audience_event_to: input.audienceEventTo,
      attestation_statement: input.attestationStatement,
      show_in_library: input.showInLibrary,
      thumbnail_url: input.thumbnailUrl,
      active: input.active,
    }
    if (input.id) {
      const { data, error } = await supabase
        .from('required_trainings')
        .update(row)
        .eq('id', input.id)
        .select(TRAINING_COLUMNS)
        .single()
      if (error) return { ok: false, error: error.message }
      const next = trainingFromRow(data as TrainingRow)
      trainings.value = trainings.value.map((t) => (t.id === next.id ? next : t))
      await loadEventRosters(trainings.value)
      return { ok: true, id: next.id }
    }
    const { data, error } = await supabase
      .from('required_trainings')
      .insert({ ...row, created_by: auth.appUser?.id ?? null })
      .select(TRAINING_COLUMNS)
      .single()
    if (error) return { ok: false, error: error.message }
    const inserted = trainingFromRow(data as TrainingRow)
    trainings.value = [inserted, ...trainings.value]
    await loadEventRosters(trainings.value)
    return { ok: true, id: inserted.id }
  }

  async function deleteTraining(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const { error } = await supabase.from('required_trainings').delete().eq('id', id)
    if (error) return { ok: false, error: error.message }
    trainings.value = trainings.value.filter((t) => t.id !== id)
    completions.value = completions.value.filter((c) => c.requiredTrainingId !== id)
    return { ok: true }
  }

  function trainingById(id: string): RequiredTraining | null {
    return trainings.value.find((t) => t.id === id) ?? null
  }

  function completionsFor(trainingId: string): RequiredTrainingCompletion[] {
    return completions.value.filter((c) => c.requiredTrainingId === trainingId)
  }

  /** The module's test config ({passPct, count}) — null when no test. */
  function quizConfigFor(t: RequiredTraining | null): RtQuizConfig | null {
    const q = (t?.quiz ?? null) as RtQuizConfig | null
    return q && typeof q === 'object' && (q.count ?? 0) > 0 ? q : null
  }

  /** Crew: fetch the numbered questions (no answer key) — server
   *  enforces the video gate. */
  async function startQuiz(
    trainingId: string,
  ): Promise<{ ok: true; passPct: number; questions: RtQuizQuestionPublic[] } | { ok: false; error: string }> {
    if (auth.usingDevStub) {
      return {
        ok: true,
        passPct: 80,
        questions: [
          { id: 'dev-q1', no: 1, prompt: 'Dev question one?', options: ['A', 'B', 'C'] },
          { id: 'dev-q2', no: 2, prompt: 'Dev question two?', options: ['A', 'B', 'C'] },
        ],
      }
    }
    const { data, error } = await supabase.rpc('rt_quiz_start', { p_training_id: trainingId })
    if (error) return { ok: false, error: error.message }
    const payload = data as { passPct?: number; questions?: RtQuizQuestionPublic[] }
    return { ok: true, passPct: payload.passPct ?? 80, questions: payload.questions ?? [] }
  }

  /** Crew: grade server-side. Misses come back as question NUMBERS
   *  only. A pass stamps quiz_score on the completion row. */
  async function submitQuizAnswers(
    trainingId: string,
    answers: Record<string, number>,
  ): Promise<{ ok: true; result: RtQuizResult } | { ok: false; error: string }> {
    if (auth.usingDevStub) {
      completions.value = completions.value.map((c) =>
        c.requiredTrainingId === trainingId ? { ...c, quizScore: 100 } : c,
      )
      return {
        ok: true,
        result: { score: 100, passed: true, passPct: 80, correct: 2, total: 2, missed: [] },
      }
    }
    const { data, error } = await supabase.rpc('rt_quiz_submit', {
      p_training_id: trainingId,
      p_answers: answers,
    })
    if (error) return { ok: false, error: error.message }
    await refreshCompletion(trainingId)
    return { ok: true, result: data as RtQuizResult }
  }

  /** Crew: review the latest PASSING attempt — question, their pick,
   *  and the correct answer (Justin, 2026-12-08). The RPC refuses
   *  until quiz_score is stamped, keeping the key safe pre-pass. */
  async function reviewQuiz(
    trainingId: string,
  ): Promise<{ ok: true; questions: RtQuizReviewQuestion[] } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: true, questions: [] }
    const { data, error } = await supabase.rpc('rt_quiz_review', { p_training_id: trainingId })
    if (error) return { ok: false, error: error.message }
    const payload = data as { questions?: RtQuizReviewQuestion[] }
    return { ok: true, questions: payload.questions ?? [] }
  }

  /** Admin: full question rows incl. the answer key (RLS limits this
   *  read to admins). */
  async function loadQuizQuestions(
    trainingId: string,
  ): Promise<{ ok: true; questions: RtQuizQuestionAdmin[] } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: true, questions: [] }
    const { data, error } = await supabase
      .from('rt_quiz_questions')
      .select('id, sort, prompt, options, correct_idx, active')
      .eq('training_id', trainingId)
      .order('sort')
    if (error) return { ok: false, error: error.message }
    return {
      ok: true,
      questions: (data ?? []).map((r) => ({
        id: r.id as string,
        sort: r.sort as number,
        prompt: r.prompt as string,
        options: (r.options ?? []) as string[],
        correctIdx: r.correct_idx as number,
        active: r.active as boolean,
      })),
    }
  }

  /** Admin: replace-style save — upserts the given questions, deletes
   *  rows that were removed, and refreshes the module's quiz metadata
   *  ({passPct, count}) so crew views know a test exists without ever
   *  seeing the key. */
  async function saveQuizQuestions(
    trainingId: string,
    passPct: number,
    questions: RtQuizQuestionAdmin[],
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (auth.usingDevStub) return { ok: false, error: 'Not available in the dev preview.' }
    const existing = await supabase
      .from('rt_quiz_questions')
      .select('id')
      .eq('training_id', trainingId)
    if (existing.error) return { ok: false, error: existing.error.message }
    const keepIds = new Set(questions.map((q) => q.id).filter(Boolean) as string[])
    const removed = ((existing.data ?? []) as { id: string }[]).filter((r) => !keepIds.has(r.id))
    if (removed.length > 0) {
      const del = await supabase
        .from('rt_quiz_questions')
        .delete()
        .in('id', removed.map((r) => r.id))
      if (del.error) return { ok: false, error: del.error.message }
    }
    for (const [i, q] of questions.entries()) {
      const row = {
        training_id: trainingId,
        sort: (i + 1) * 10,
        prompt: q.prompt.trim(),
        /* No filtering here — dropping a blank option would silently
           shift correctIdx off the right answer. Callers validate. */
        options: q.options.map((o) => o.trim()),
        correct_idx: q.correctIdx,
        active: q.active,
        updated_at: new Date().toISOString(),
      }
      const res = q.id
        ? await supabase.from('rt_quiz_questions').update(row).eq('id', q.id)
        : await supabase.from('rt_quiz_questions').insert(row)
      if (res.error) return { ok: false, error: res.error.message }
    }
    const activeCount = questions.filter((q) => q.active).length
    const quiz = activeCount > 0 ? { passPct, count: activeCount } : null
    const upd = await supabase
      .from('required_trainings')
      .update({ quiz })
      .eq('id', trainingId)
      .select(TRAINING_COLUMNS)
      .single()
    if (upd.error) return { ok: false, error: upd.error.message }
    const next = trainingFromRow(upd.data as TrainingRow)
    trainings.value = trainings.value.map((t) => (t.id === next.id ? next : t))
    return { ok: true }
  }

  return {
    ready,
    trainings,
    completions,
    overrides,
    eventRosters,
    activeForUser,
    outstandingCount,
    completionFor,
    isComplete,
    testPending,
    completionsFor,
    trainingById,
    markStarted,
    refreshCompletion,
    saveWatchProgress,
    submitAttestation,
    adminMarkComplete,
    adminMarkVideoWatched,
    saveTraining,
    deleteTraining,
    quizConfigFor,
    startQuiz,
    submitQuizAnswers,
    reviewQuiz,
    loadQuizQuestions,
    saveQuizQuestions,
    matchesAudienceFilter,
    matchesAudienceFilterForUser,
    isRequiredForUser,
    getOverride,
    setOverride,
  }
}
