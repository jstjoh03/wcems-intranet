import type {
  GateStatus,
  PipelineGateProgress,
  PipelinePhase,
  PipelineRecord,
  PipelineRequirement,
  PipelineRequirementCompletion,
  PipelineTransition,
} from '@/types'

/**
 * FTEP gate policy as data. Gate SETS DIFFER PER TRANSITION — this is
 * department policy (P2→P3 is deliberately the short set: no DORs, no
 * ICRs, no oral board, and OpIQ/NarcSafe are already held from P2, so
 * they are never listed there).
 *
 * The DB stores only per-person progress (pipeline_gate_progress rows
 * keyed by transition + gate_key); definitions live here so thresholds
 * read as policy, not data entry.
 */

/** One signature slot on the Final Release Recommendation chain.
 *  Any of `keys`' stored rows satisfies it ("FTO or Supervisor" on the
 *  EC and P2 checklists); rows are written automatically when the
 *  in-portal Final Release Recommendation form is submitted with the
 *  matching role. */
export interface PetitionDef {
  label: string
  keys: string[]
}

/** The printed credentialing checklists' three sections (2026-12-02):
 *  A — verify before scheduling the test · B — test day · C — after. */
export type GateSection = 'verify' | 'test' | 'after'
export const GATE_SECTIONS: { key: GateSection; label: string }[] = [
  { key: 'verify', label: 'A — Verify before scheduling the test' },
  { key: 'test', label: 'B — Test day' },
  { key: 'after', label: 'C — After the test' },
]

export interface GateDef {
  key: string
  label: string
  /** Target shown next to the label (e.g. "10 required"). */
  hint?: string
  /** metric gates get a free-text value input ("3.7 / 3.5");
   *  date gates get a date picker (value = YYYY-MM-DD). */
  kind: 'metric' | 'checkoff' | 'exam' | 'date'
  /** Credentialing-checklist section (the three PDF checklists). */
  section?: GateSection
  /** Listed only when the record rides the accelerated P2 path. */
  accelOnly?: boolean
}

export interface TransitionDef {
  transition: PipelineTransition
  label: string
  /** Advancement target used in the "N gaps → X" pill. */
  toLabel: string
  gates: GateDef[]
  /** Final Release Recommendation signature chain; stored as gate rows
   *  with key `petition_<role>`. Empty = no signature step. */
  petitionChain: PetitionDef[]
  /** Whether OpIQ/NarcSafe access (record date columns) belong on this
   *  transition's checklist. Held from P2 onward — never re-listed. */
  includesAccess: boolean
}

const exam = (key: string, label: string, hint?: string, section?: GateSection): GateDef => ({ key, label, hint, kind: 'exam', section })
const check = (key: string, label: string, hint?: string, section?: GateSection): GateDef => ({ key, label, hint, kind: 'checkoff', section })
const metric = (key: string, label: string, hint?: string, section?: GateSection): GateDef => ({ key, label, hint, kind: 'metric', section })
const dateGate = (key: string, label: string, hint?: string, section?: GateSection): GateDef => ({ key, label, hint, kind: 'date', section })

/* The three signature slots the printed checklists require on the
   Final Release Recommendation (Standalone) form. Submitting the
   in-portal form writes the matching petition row automatically. */
const SIG_FTO: PetitionDef = { label: 'Evaluating FTO', keys: ['petition_fto'] }
const SIG_FTO_OR_SUP: PetitionDef = { label: 'FTO / Supervisor', keys: ['petition_fto', 'petition_supervisor'] }
const SIG_CDO: PetitionDef = { label: 'CDO', keys: ['petition_cdo'] }
const SIG_ASST_CHIEF: PetitionDef = { label: 'Assistant Chief', keys: ['petition_asst_chief'] }

/* Credential sign-off package — the paperwork that closes a
   credentialing transition (Justin, 2026-09-01). Letters of
   recommendation apply to the in-charge (P2) credential only. */
const SIGNOFF_GATES = (withLetters: boolean): GateDef[] => [
  ...(withLetters
    ? [metric('rec_letters', 'Letters of recommendation', '2 required')]
    : []),
  dateGate('credential_effective', 'New credential effective'),
  check('form_filed', 'Credentialing form signed & filed'),
  check('badge_issued', 'New badge issued'),
]

/** EMT-Basic cert — the EC (EMT Candidate) track applies to these.
 *  'EMT-P', 'LP', and 'ADV EMT' never match. */
export function isEmtBasic(certLevel: string | null): boolean {
  const c = (certLevel ?? '').trim().toLowerCase()
  return c === 'emt-b' || c === 'emt'
}

export const TRANSITIONS: Record<PipelineTransition, TransitionDef> = {
  NEOP: {
    transition: 'NEOP',
    label: 'NEOP Academy',
    toLabel: 'FTR',
    gates: [
      check('clearance_to_start', 'Clearance to start'),
      check('neop_signoffs', 'NEOP week sign-offs'),
      exam('protocol_exam', 'Protocol exam'),
      check('workbook', 'Workbook'),
    ],
    petitionChain: [],
    includesAccess: false,
  },
  /* EC → EMT — mirrors the printed "Credentialing Checklist · EC to
     EMT" (2026-12-02) section for section. 5 scored ICRs (not 10); no
     mega code, no oral board. No OpIQ/NarcSafe — EMT-Bs never hold
     either. */
  EC_EMT: {
    transition: 'EC_EMT',
    label: 'EC → EMT',
    toLabel: 'EMT',
    gates: [
      metric('dor_avg', 'DOR advancement standard (final four)', '≥3.5, no section below 3', 'verify'),
      metric('scored_icrs', 'Scored call evaluations (ICRs)', '5 required', 'verify'),
      check('workbook', 'Workbook objectives signed off', 'through the partner tour / final evaluation', 'verify'),
      check('neop_skills', 'NEOP skills validation on file', undefined, 'verify'),
      check('chk_lexipol', 'Lexipol phase learning plans complete', 'onboarding compliance track current', 'verify'),
      check('driver_log', 'Driver Log complete and filed', undefined, 'verify'),
      check('cert_verified', 'TDSHS EMT certification & BLS card verified', undefined, 'verify'),
      exam('protocol_exam', 'EMT protocol exam', '85% to pass · certificate auto-files', 'test'),
      dateGate('credential_effective', 'Credential & effective date recorded', 'authorizations update in the portal', 'after'),
      check('badge_issued', 'New ID badge issued', 'shows the updated credential', 'after'),
      check('form_filed', 'Training packet filed in the clinical file', 'checklist · release form · exam + certificate · Driver Log · DOR/ICR record', 'after'),
    ],
    petitionChain: [SIG_FTO_OR_SUP, SIG_CDO, SIG_ASST_CHIEF],
    includesAccess: false,
  },
  /* P1C → P1 — mirrors the printed "Credentialing Checklist · P1C to
     P1" (2026-12-02). No workbook gate and no oral board — the printed
     checklist carries neither. */
  P1C_P1: {
    transition: 'P1C_P1',
    label: 'P1C → P1',
    toLabel: 'P1',
    gates: [
      metric('dor_avg', 'DOR advancement standard (final four)', '≥3.5, no section below 3', 'verify'),
      metric('scored_icrs', 'Scored call evaluations (ICRs)', '10 required', 'verify'),
      check('chk_lexipol', 'Lexipol phase learning plans complete', 'onboarding compliance track current', 'verify'),
      check('driver_log', 'Driver Log complete and filed', undefined, 'verify'),
      exam('protocol_exam', 'P1 protocol exam', '85% to pass · certificate auto-files', 'test'),
      exam('mega_code', 'Mega code at the P1 level', 'scored on the Megacode Evaluation form', 'test'),
      check('chk_cs_policy', 'Controlled Substances Policy acknowledgement signed', 'copy of EMS-MED-CS-001 provided', 'test'),
      dateGate('credential_effective', 'Credential & effective date recorded', 'authorizations update in the portal', 'after'),
      check('badge_issued', 'New ID badge issued', 'shows the updated credential', 'after'),
      check('form_filed', 'Training packet filed in the clinical file', 'checklist · release form · exam + certificate · megacode eval · CS acknowledgement · Driver Log · DOR/ICR record', 'after'),
    ],
    petitionChain: [SIG_FTO, SIG_CDO, SIG_ASST_CHIEF],
    includesAccess: true,
  },
  /* P1 → P2 — mirrors the printed "Credentialing Checklist · P1 to P2"
     (2026-12-02): TWO in-charge mega codes, open-book protocol exam,
     no oral board, no workbook gate. OpIQ/NarcSafe are already held
     from the P1 credential, so they are never re-listed here. DOR
     floor 3.5 per the printed checklist (Justin, 2026-12-02 — the
     Guide's older 4.0 in-charge floor is superseded). */
  P1_P2: {
    transition: 'P1_P2',
    label: 'P1 → P2',
    toLabel: 'P2',
    gates: [
      metric('dor_avg', 'DOR advancement standard (final four)', '≥3.5, no section below 3', 'verify'),
      metric('incharge_icrs', 'Scored ALS call evaluations', '10 required', 'verify'),
      check('chk_lexipol', 'Lexipol phase learning plans complete', 'onboarding compliance track current', 'verify'),
      { ...check('accel_forms', 'Accelerated-path enrollment forms on file', 'Enrollment Acknowledgement + Recommendation', 'verify'), accelOnly: true },
      exam('protocol_exam', 'P2 protocol exam', 'open book: protocol book + Handtevy · 2 hr 30 min · 85%', 'test'),
      exam('mega_code', 'Two mega codes — In-Charge role', 'scored on the Megacode Evaluation form', 'test'),
      dateGate('credential_effective', 'Credential & effective date recorded', 'authorizations update in the portal', 'after'),
      check('badge_issued', 'New ID badge issued', 'shows the updated credential', 'after'),
      check('form_filed', 'Training packet filed in the clinical file', 'checklist · release form · exam + certificate · megacode evaluations · DOR/call evaluation record', 'after'),
    ],
    petitionChain: [SIG_FTO_OR_SUP, SIG_CDO, SIG_ASST_CHIEF],
    includesAccess: false,
  },
  /* Pre-rebuild requirement sets for people already mid-track when the
     new FTEP program landed — call evals are narrative, not numerically
     graded, so the gate is a count, and there are no DORs/ICRs/oral
     board. Flagged per person via pipeline_records.legacy_track. The
     legacy program has TWO credentialing rungs, each needing its OWN
     10 ALS call evals + protocol test + mega code (Justin, 2026-08-25):
     P1_LEGACY (working toward the P1 credential — today's P1C
     equivalent) then P1_P2_LEGACY (credentialed P1 → P2/in-charge). */
  P1_LEGACY: {
    transition: 'P1_LEGACY',
    label: 'Credentialing as P1 (legacy program)',
    toLabel: 'P1',
    gates: [
      metric('call_evals', 'Call evaluations', '10 required, narrative format'),
      exam('mega_code', 'Mega code'),
      exam('protocol_test', 'Protocol test'),
      ...SIGNOFF_GATES(false),
    ],
    petitionChain: [],
    includesAccess: true,
  },
  P1_P2_LEGACY: {
    transition: 'P1_P2_LEGACY',
    label: 'P1 → P2 (legacy program)',
    toLabel: 'P2',
    gates: [
      metric('call_evals', 'Call evaluations', '10 required, narrative format'),
      exam('mega_code', 'Mega code'),
      exam('protocol_test', 'Protocol test'),
      ...SIGNOFF_GATES(true),
    ],
    petitionChain: [],
    includesAccess: true,
  },
  P2_P3: {
    transition: 'P2_P3',
    label: 'P2 → P3 (FTO track)',
    toLabel: 'P3',
    gates: [
      check('workbook', 'Workbook complete'),
      check('skills_checkoffs', 'Skills check-offs'),
      metric('supervisor_rideouts', 'Supervisor rideouts', '4 × 12 hr'),
      exam('protocol_test', 'Protocol test'),
    ],
    petitionChain: [],
    includesAccess: false,
  },
  AEMT: {
    transition: 'AEMT',
    label: 'AEMT upgrade',
    toLabel: 'AEMT',
    gates: [
      check('skills_checklists', 'AEMT skills checklists'),
      check('med_admin_signoff', 'Medication administration sign-off'),
      exam('protocol_exam', 'Protocol exam'),
      ...SIGNOFF_GATES(false),
    ],
    petitionChain: [],
    includesAccess: true,
  },
}

/* ── Ladder ─────────────────────────────────────────────────────────── */

export const PHASE_LADDER: PipelinePhase[] = ['NEOP', 'FTR', 'P1', 'P2', 'FinalRelease']

export const PHASE_LABELS: Record<PipelinePhase, string> = {
  NEOP: 'NEOP Academy',
  FTR: 'EC — EMT Candidate',
  P1: 'P1 — Attendant',
  P2: 'P2 — In-Charge',
  P3: 'P3 — FTO',
  FinalRelease: 'Final Release',
}

export function phaseLabel(phase: PipelinePhase | null): string {
  return phase ? (PHASE_LABELS[phase] ?? phase) : '—'
}

/** The enrollment menu — named program tracks instead of raw ladder
 *  phases (Justin, 2026-08-24: "Field Training Rotation" meant nothing
 *  to anyone). Each carries the record fields it sets and the standard
 *  window (days) from the FTEP Program Guide used to auto-fill the
 *  target date — always editable for extensions. EMT/AEMT new-hire
 *  FTEP programs aren't written yet; those tracks run the generic
 *  NEOP gate set until they are. */
export interface EnrollmentTrack {
  key: string
  label: string
  hint: string
  days: number
  patch: {
    workingPhase?: PipelinePhase
    legacyTrack?: boolean
    inP3Process?: boolean
    inAemtUpgrade?: boolean
    p2Accelerated?: boolean
  }
}

export const ENROLLMENT_TRACKS: EnrollmentTrack[] = [
  {
    key: 'neop_medic',
    label: 'New hire — Paramedic (NEOP · starts the P1C ladder)',
    hint: 'NEOP Academy ≈ 2 weeks, then P1C → P1 field training',
    days: 14,
    patch: { workingPhase: 'NEOP' },
  },
  {
    key: 'neop_emt',
    label: 'New hire — EMT (NEOP · starts the EC track)',
    hint: 'NEOP Academy, then EC field training to EMT release',
    days: 14,
    patch: { workingPhase: 'NEOP' },
  },
  {
    key: 'ec_emt',
    label: 'EMT FTEP — EC field training (EC → EMT)',
    hint: '90-day cap · ops orientation → attendant development → partner tour / final eval',
    days: 90,
    patch: { workingPhase: 'FTR' },
  },
  {
    key: 'neop_aemt',
    label: 'New hire — AEMT orientation (NEOP)',
    hint: 'AEMT FTEP program to be built — tracks the NEOP gate set for now',
    days: 14,
    patch: { workingPhase: 'NEOP' },
  },
  {
    key: 'p1c_p1',
    label: 'Paramedic FTEP — P1C → P1 field training',
    hint: '90-day cap · phases 1–4',
    days: 90,
    patch: { workingPhase: 'P1' },
  },
  {
    key: 'p1_p2',
    label: 'Paramedic FTEP — P1 → P2 (traditional)',
    hint: 'six-month cap · phases 5–7 · 28-day field minimum',
    days: 180,
    patch: { workingPhase: 'P2', legacyTrack: false, p2Accelerated: false },
  },
  {
    key: 'p1_p2_accel',
    label: 'Paramedic FTEP — P1 → P2 (accelerated)',
    hint: 'selective · 10 training days · 30–90 day window · ≥2 yrs recent full-time 911 medic',
    days: 90,
    patch: { workingPhase: 'P2', legacyTrack: false, p2Accelerated: true },
  },
  {
    key: 'p1_legacy',
    label: 'Legacy program — credentialing as P1',
    hint: '10 call evaluations (Jotform) + protocol test + mega code',
    days: 180,
    patch: { workingPhase: 'P1', legacyTrack: true },
  },
  {
    key: 'p1_p2_legacy',
    label: 'Legacy program — P1 → P2',
    hint: '10 call evaluations (Jotform) + protocol test + mega code',
    days: 180,
    patch: { workingPhase: 'P2', legacyTrack: true },
  },
  {
    key: 'p2_p3',
    label: 'P3 ride-up — supervisor rideouts',
    hint: '4 × 12 hr rideouts + skills check-offs + protocol test',
    days: 60,
    patch: { workingPhase: 'P3', inP3Process: true },
  },
  {
    key: 'aemt_upgrade',
    label: 'AEMT upgrade (EMT → AEMT)',
    hint: 'skills checklists · medication sign-off · protocol exam',
    days: 90,
    patch: { inAemtUpgrade: true },
  },
]

/** Transitions that surface the in-office credentialing checklist
 *  (the mirror in the clinical file / Exams page). */
export const CHECKLIST_TRANSITIONS = new Set<PipelineTransition>([
  'EC_EMT', 'P1C_P1', 'P1_P2', 'P1_LEGACY', 'P1_P2_LEGACY',
])

/** Transitions whose ACTIVE gates are checked off in exactly one
 *  place — the FTEP pipeline's trainee card (Justin, 2026-12-02).
 *  Every other surface renders them read-only. Completed-transition
 *  history stays editable everywhere (post-promotion paperwork). */
export function isCardManaged(t: PipelineTransition | null): boolean {
  return t === 'EC_EMT' || t === 'P1C_P1' || t === 'P1_P2'
}

/** Which transition a record is actively working, if any. */
export function activeTransitionFor(r: PipelineRecord): PipelineTransition | null {
  if (r.pending) return 'NEOP'
  if (r.inAemtUpgrade) return 'AEMT'
  if (r.inP3Process) return 'P2_P3'
  if (!r.workingPhase) return null
  /* FinalRelease is a CLEARED status, never something you work toward —
     guard it so a stray record can't fall into the P1C_P1 catch-all
     (Perry got shown "enrolled in P1C -> P1" after a P2 promotion). */
  if (r.workingPhase === 'FinalRelease') return null
  if (r.workingPhase === 'NEOP') return 'NEOP'
  if (r.workingPhase === 'P2') return r.legacyTrack ? 'P1_P2_LEGACY' : 'P1_P2'
  if (r.workingPhase === 'P3') return 'P2_P3'
  /* EMT-B hires ride the EC track (Guide v1.2); their working phase is
     FTR. Medics on FTR/P1 keep the P1C ladder. */
  if (isEmtBasic(r.certLevel)) return 'EC_EMT'
  return r.legacyTrack ? 'P1_LEGACY' : 'P1C_P1'
}

/** Which Program-Guide day-table ladder applies to a record (v1.2):
 *  medics ride P1C_P1 then P1_P2; EMT-B hires ride the EC track. A
 *  record still in NEOP maps to its cert's first field ladder so the
 *  road ahead renders during academy week. Legacy/ride-up/AEMT tracks
 *  have no published day tables. */
export function ftepLadderKeyFor(r: PipelineRecord): 'P1C_P1' | 'P1_P2' | 'EC_EMT' | null {
  if (r.legacyTrack) return null
  const t = activeTransitionFor(r)
  if (t === 'P1_P2') return 'P1_P2'
  if (t === 'EC_EMT') return 'EC_EMT'
  if (t === 'NEOP' || t === 'P1C_P1') {
    if (/emt-p|^lp$/i.test((r.certLevel ?? '').trim())) return 'P1C_P1'
    if (isEmtBasic(r.certLevel)) return 'EC_EMT'
    return null
  }
  return null
}

/** ICR requirement for a trainee's track (Guide v1.2): medics file 10
 *  scored ALS call evaluations; ECs file 5 scored call evaluations —
 *  BLS calls, so never say "ALS" to an EC (Justin, 2026-11-03). */
export function icrTargetFor(r: PipelineRecord | null | undefined): number {
  return r && ftepLadderKeyFor(r) === 'EC_EMT' ? 5 : 10
}

export function icrRequirementPhrase(r: PipelineRecord | null | undefined): string {
  return r && ftepLadderKeyFor(r) === 'EC_EMT'
    ? 'the 5 required scored call evaluations'
    : 'the 10 required scored ALS call evaluations'
}

/* ── Gate item resolution (defs ⋈ stored rows ⋈ record dates) ──────── */

export interface GateItem {
  key: string
  label: string
  hint?: string
  kind: GateDef['kind'] | 'access' | 'petition'
  section?: GateSection
  /** 'untracked' = defined by policy but no stored row yet (dashed). */
  status: GateStatus | 'untracked'
  value: string | null
  completedAt: string | null
  completedByName: string | null
}

/** OpIQ and NarcSafe are paramedic-only systems — EMT-B and ADV EMT
 *  never receive access, so their pipelines must not show or require
 *  it (Justin, 2026-08-19). */
export function hasSystemAccess(certLevel: string | null): boolean {
  if (!certLevel) return true // unknown level: don't silently drop a gate
  return /emt-p|^lp$/i.test(certLevel.trim())
}

/** Live progress stats computed from ftep_reports — callers pass them
 *  so computed metric gates self-complete instead of waiting on a
 *  manual check-off (Perry hit 15/10 call evals while the gate still
 *  read "10 required"; Zachariah sat at 0 of 11 with 26 ICRs filed
 *  because an UNTRACKED counter gate never self-completed either —
 *  2026-10-22). */
export interface GateStats {
  callEvals?: number
  scoredIcrs?: number
  /** Passed megacode runs on the active transition (megacode_runs) —
   *  P1→P2 needs two in-charge passes, every other rung one. */
  megacodePasses?: number
  /** Final-four DOR average over the credential-scoped window (null
   *  until the window is full) + categories below 3 inside it. */
  dorAvg?: number | null
  dorBelowThree?: number
  /** DORs inside the window so far / the window size — the average is
   *  a running number until dorCount reaches dorWindow, and the gate
   *  only self-completes on a FULL window. */
  dorCount?: number
  dorWindow?: number
  /** In-portal advancement recommendation letters on file for the
   *  active transition (ftep_recommendations) — 2 complete the gate. */
  recLetters?: number
}

export function gateItemsFor(
  r: PipelineRecord,
  rows: PipelineGateProgress[],
  stats?: GateStats,
): GateItem[] {
  const transition = activeTransitionFor(r)
  if (!transition) return []
  return gateItemsForTransition(r, rows, transition, stats)
}

/** Canonical career order for rendering credentialing history. */
const TRANSITION_ORDER: PipelineTransition[] = [
  'NEOP', 'EC_EMT', 'P1C_P1', 'P1_LEGACY', 'P1_P2', 'P1_P2_LEGACY', 'AEMT', 'P2_P3',
]

/** Transitions with recorded gate rows that are NOT the active one —
 *  the completed (or paused) credentialing steps, so promotion never
 *  erases the visual history of mega codes, protocol tests, and
 *  sign-off paperwork (Justin, 2026-09-01). */
export function completedTransitionsFor(
  r: PipelineRecord,
  rows: PipelineGateProgress[],
): PipelineTransition[] {
  const active = activeTransitionFor(r)
  const seen = new Set(rows.map((g) => g.transition))
  return TRANSITION_ORDER.filter((t) => seen.has(t) && t !== active)
}

export function gateItemsForTransition(
  r: PipelineRecord,
  rows: PipelineGateProgress[],
  transition: PipelineTransition,
  stats?: GateStats,
): GateItem[] {
  const def = TRANSITIONS[transition]
  const byKey = new Map(rows.filter((g) => g.transition === transition).map((g) => [g.gateKey, g]))

  const defs = def.gates.filter((g) => !g.accelOnly || r.p2Accelerated)
  const items: GateItem[] = defs.map((g) => {
    const row = byKey.get(g.key)
    let status: GateItem['status'] = row ? row.status : 'untracked'
    /* Computed gates self-complete whether a row exists or not —
       'untracked' only means nobody hand-ticked it, and the whole
       point is that nobody should have to (Justin, 2026-10-22). */
    const open = status === 'pending' || status === 'untracked'
    /* The rideout count self-completes at the 4-rideout target —
       typing "4" into Edit record checks the gate off without a
       second tap (Justin, 2026-08-24). */
    if (g.key === 'supervisor_rideouts' && status === 'pending') {
      const n = row?.value?.match(/\d+/)
      if (n && parseInt(n[0], 10) >= 4) status = 'complete'
    }
    /* A date gate with a date filled in is complete. */
    if (g.kind === 'date' && status === 'pending' && row?.value) status = 'complete'
    /* NEOP skills validation is signed off during the academy itself —
       an EC candidate can't be in field training without it, so the
       gate self-completes (Justin, 2026-11-17). A hand-set row still
       wins: cycling it to pending/n.a. sticks. */
    if (g.key === 'neop_skills' && status === 'untracked') status = 'complete'
    /* Letters of recommendation: typing "2" (or more) checks it off. */
    if (g.key === 'rec_letters' && status === 'pending') {
      const n = row?.value?.match(/\d+/)
      if (n && parseInt(n[0], 10) >= 2) status = 'complete'
    }
    /* …and in-portal recommendation letters self-complete it at two. */
    if (g.key === 'rec_letters' && open && (stats?.recLetters ?? 0) >= 2) status = 'complete'
    /* Call-eval / ICR gates self-complete from the live report counts.
       The EC track needs 5 scored ICRs; every medic rung needs 10 —
       including P1→P2's `incharge_icrs` (which sat un-automated until
       2026-12-02: "supposed to be automated but they don't update"). */
    const icrTarget = transition === 'EC_EMT' ? 5 : 10
    if (g.key === 'call_evals' && open && (stats?.callEvals ?? 0) >= 10)
      status = 'complete'
    if ((g.key === 'scored_icrs' || g.key === 'incharge_icrs') && open && (stats?.scoredIcrs ?? 0) >= icrTarget)
      status = 'complete'
    /* Mega codes self-complete from passed runs in the portal's
       runner: two in-charge passes for P1→P2, one everywhere else. */
    const megaTarget = transition === 'P1_P2' ? 2 : 1
    if (g.key === 'mega_code' && open && (stats?.megacodePasses ?? 0) >= megaTarget)
      status = 'complete'
    /* TDSHS cert verification (EC checklist) self-completes while an
       unexpired license is on the record; a hand-set row still wins. */
    if (g.key === 'cert_verified' && status === 'untracked' && r.txLicenseExpiresAt) {
      if (r.txLicenseExpiresAt >= new Date().toISOString().slice(0, 10)) status = 'complete'
    }
    /* The DOR average self-completes once the credential-scoped final
       four meet the 3.5 floor with no category below 3 — every printed
       checklist (EC→EMT, P1C→P1, P1→P2) uses 3.5. Requires a FULL
       window — a running average over fewer DORs shows but never
       completes. */
    if (
      g.key === 'dor_avg' &&
      open &&
      stats?.dorAvg != null &&
      (stats.dorCount ?? 0) >= (stats.dorWindow ?? 4)
    ) {
      const floor = 3.5
      if (stats.dorAvg >= floor && (stats.dorBelowThree ?? 0) === 0) status = 'complete'
    }
    return {
      key: g.key,
      label: g.label,
      hint: g.hint,
      kind: g.kind,
      section: g.section,
      status,
      value:
        row?.value ??
        (g.key === 'call_evals' && stats?.callEvals != null
          ? `${stats.callEvals}/10`
          : (g.key === 'scored_icrs' || g.key === 'incharge_icrs') && stats?.scoredIcrs != null
            ? `${stats.scoredIcrs}/${icrTarget}`
            : g.key === 'mega_code' && stats?.megacodePasses != null && megaTarget > 1
              ? `${Math.min(stats.megacodePasses, megaTarget)} of ${megaTarget} passed`
            : g.key === 'dor_avg' && stats?.dorAvg != null
              ? (stats.dorCount ?? 0) >= (stats.dorWindow ?? 4)
                ? `avg ${stats.dorAvg.toFixed(2)}`
                : `avg ${stats.dorAvg.toFixed(2)} · ${stats.dorCount} of ${stats.dorWindow} DORs`
              : g.key === 'dor_avg' && stats?.dorWindow != null
                ? `0 of ${stats.dorWindow} DORs`
                : g.key === 'rec_letters' && stats?.recLetters != null
                ? `${stats.recLetters}/2`
                : g.key === 'cert_verified' && status === 'complete' && !row
                  ? `TDSHS exp ${r.txLicenseExpiresAt}`
                : g.key === 'neop_skills' && !row
                  ? 'signed off in academy'
                  : null),
      completedAt: row?.completedAt ?? null,
      completedByName: row?.completedByName ?? null,
    }
  })

  if (def.includesAccess && hasSystemAccess(r.certLevel)) {
    /* Access is the held/not-held boolean; a grant date is optional
       detail shown when known. */
    items.push(
      {
        key: 'op_iq',
        label: 'Operative IQ access issued',
        hint: 'after the CS acknowledgement is filed',
        kind: 'access',
        section: 'after',
        status: r.opIqAccess || r.opIqGrantedAt ? 'complete' : 'pending',
        value: r.opIqGrantedAt ?? (r.opIqAccess ? 'held' : null),
        completedAt: r.opIqGrantedAt,
        completedByName: null,
      },
      {
        key: 'narc_safe',
        label: 'Narcotic safe codes issued',
        hint: 'after the CS acknowledgement is filed',
        kind: 'access',
        section: 'after',
        status: r.narcSafeAccess || r.narcSafeGrantedAt ? 'complete' : 'pending',
        value: r.narcSafeGrantedAt ?? (r.narcSafeAccess ? 'held' : null),
        completedAt: r.narcSafeGrantedAt,
        completedByName: null,
      },
    )
  }
  return items
}

export function petitionItemsFor(r: PipelineRecord, rows: PipelineGateProgress[]): GateItem[] {
  const transition = activeTransitionFor(r)
  if (!transition) return []
  const def = TRANSITIONS[transition]
  const byKey = new Map(rows.filter((g) => g.transition === transition).map((g) => [g.gateKey, g]))
  return def.petitionChain.map((sig) => {
    /* Any of the slot's keys satisfies it ("FTO or Supervisor"): a
       complete row wins, else the first stored one. Rows are written
       automatically when the in-portal Final Release Recommendation
       form is submitted with the matching role. */
    const rowsHere = sig.keys.map((k) => byKey.get(k)).filter((x) => !!x)
    const row = rowsHere.find((x) => x!.status === 'complete') ?? rowsHere[0] ?? null
    return {
      key: sig.keys[0]!,
      label: sig.label,
      kind: 'petition' as const,
      status: row ? row.status : 'untracked',
      value: row?.value ?? null,
      completedAt: row?.completedAt ?? null,
      completedByName: row?.completedByName ?? null,
    }
  })
}

const isDone = (s: GateItem['status']) => s === 'complete' || s === 'na'

export function openGapCount(r: PipelineRecord, rows: PipelineGateProgress[]): number {
  return gateItemsFor(r, rows).filter((i) => !isDone(i.status)).length
}

/** Ladder position 0..1, mirroring the static board's ladderPos(). */
export function ladderPos(r: PipelineRecord): number {
  const n = PHASE_LADDER.length
  if (r.workingPhase) {
    const i = PHASE_LADDER.indexOf(r.workingPhase === 'P3' ? 'P2' : r.workingPhase)
    return i < 0 ? 0 : (i + 0.5) / n
  }
  if (r.clearedPhase) {
    const i = PHASE_LADDER.indexOf(r.clearedPhase === 'P3' ? 'P2' : r.clearedPhase)
    return i < 0 ? 0 : (i + 1) / n
  }
  return 0
}

/** Progress %: gate completion once anything is tracked for the active
 *  transition, ladder position otherwise. */
export function progressPct(r: PipelineRecord, rows: PipelineGateProgress[]): number {
  const items = gateItemsFor(r, rows)
  const tracked = items.some((i) => i.status !== 'untracked')
  if (tracked && items.length) {
    return Math.round((items.filter((i) => isDone(i.status)).length / items.length) * 100)
  }
  return Math.round(ladderPos(r) * 100)
}

/* ── Pills + warning chips ─────────────────────────────────────────── */

export interface PipelinePill {
  text: string
  variant: 'open' | 'ready' | 'hold' | 'credentialed' | 'none'
}

export function pillFor(r: PipelineRecord, rows: PipelineGateProgress[]): PipelinePill {
  if (r.pending) return { text: 'Awaiting clearance', variant: 'hold' }
  const transition = activeTransitionFor(r)
  if (!transition) {
    if (r.clearedPhase === 'FinalRelease')
      return { text: 'Credentialed', variant: 'credentialed' }
    /* P2 is the destination credential — P3/FTO is opt-in later — so a
       cleared P2/P3 is DONE, never "awaiting enrollment" (Justin,
       2026-11-02). */
    if (r.clearedPhase === 'P2' || r.clearedPhase === 'P3')
      return { text: `Credentialed ${r.clearedPhase}`, variant: 'credentialed' }
    /* Cleared a lower rung but not enrolled in the next — promote
       leaves people here on purpose (enrolling is a deliberate act),
       but the state must READ that way, not vanish (Ibarra,
       2026-11-02). */
    if (r.clearedPhase)
      return { text: `Cleared ${r.clearedPhase} — enroll next phase`, variant: 'hold' }
    return { text: '—', variant: 'none' }
  }
  const def = TRANSITIONS[transition]
  const gaps = openGapCount(r, rows)
  if (gaps === 0) {
    const petitions = petitionItemsFor(r, rows)
    const boardPending = petitions.length > 0 && petitions.some((p) => !isDone(p.status))
    return boardPending
      ? { text: '✓ Board pending', variant: 'ready' }
      : { text: `✓ Ready → ${def.toLabel}`, variant: 'ready' }
  }
  return { text: `${gaps} gap${gaps === 1 ? '' : 's'} → ${def.toLabel}`, variant: 'open' }
}

export interface WarningChip {
  text: string
  severity: 'warn' | 'bad'
}

function daysUntil(iso: string | null, today: Date): number | null {
  if (!iso) return null
  const d = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(d.getTime())) return null
  return Math.ceil((d.getTime() - today.getTime()) / 86_400_000)
}

export function warningChips(r: PipelineRecord, today = new Date()): WarningChip[] {
  const chips: WarningChip[] = []
  const lic = daysUntil(r.txLicenseExpiresAt, today)
  if (lic !== null && lic < 0) chips.push({ text: 'Lic expired', severity: 'bad' })
  else if (lic !== null && lic <= 90) chips.push({ text: `Lic ${lic}d`, severity: 'warn' })
  if (r.pipActive) chips.push({ text: 'PIP', severity: 'bad' })
  const tgt = daysUntil(r.workingTargetAt, today)
  if (r.workingPhase && tgt !== null && tgt < 0) chips.push({ text: `+${-tgt}d over`, severity: 'bad' })
  return chips
}

/* ── Compliance due logic ──────────────────────────────────────────── */

/** Once-per-licensure-cycle items (TX jurisprudence, HEART, …). The
 *  current cycle runs from (license expiry − 4 yr) to expiry. An
 *  out-of-cycle completion is NOT an alarm for the whole 4 years —
 *  it renders as a "required before <license expiry>" tag for both
 *  the CDO and the employee, and flips to DUE only inside the final
 *  6 months of the license (Justin, 2026-08-24). Unknown license
 *  expiry → no cycle to compute; a recorded completion counts, a
 *  missing one surfaces as due. */
export interface CycleStatus {
  state: 'ok' | 'required' | 'due'
  /** The cycle deadline (= TX license expiry), when known. */
  requiredBefore: string | null
}

const DUE_WINDOW_DAYS = 183 // ~6 months before license expiry

export function cycleItemStatus(
  completedAt: string | null,
  record: PipelineRecord | null,
  today = new Date(),
): CycleStatus {
  const exp = record?.txLicenseExpiresAt ?? null
  if (!exp) return { state: completedAt ? 'ok' : 'due', requiredBefore: null }
  const expDate = new Date(`${exp}T00:00:00`)
  const cycleStart = new Date(expDate)
  cycleStart.setFullYear(cycleStart.getFullYear() - 4)
  const done = completedAt ? new Date(`${completedAt}T00:00:00`).getTime() : null
  if (done !== null && done >= cycleStart.getTime()) return { state: 'ok', requiredBefore: exp }
  const days = Math.ceil((expDate.getTime() - today.getTime()) / 86_400_000)
  /* A completion inside the due-window run-up to the renewal that
   *  started this cycle was done FOR that renewal — it satisfies the
   *  cycle. (People complete jurisprudence just before renewing; the
   *  new expiry then pushes the computed cycle start past the date.)
   *  It stops counting once the NEXT renewal's due window opens. */
  const renewalRunUp = cycleStart.getTime() - DUE_WINDOW_DAYS * 86_400_000
  if (done !== null && done >= renewalRunUp && days > DUE_WINDOW_DAYS)
    return { state: 'ok', requiredBefore: exp }
  return { state: days <= DUE_WINDOW_DAYS ? 'due' : 'required', requiredBefore: exp }
}

export function jurisprudenceStatus(r: PipelineRecord, today = new Date()): CycleStatus {
  return cycleItemStatus(r.txJurisprudenceAt, r, today)
}

/** Inside the 6-month window (or no way to compute one) — the LMS
 *  reassignment signal. */
export function jurisprudenceDue(r: PipelineRecord): boolean {
  return jurisprudenceStatus(r).state === 'due'
}

export interface RequirementStatus {
  /** 'required' = per-cycle item not yet done this cycle, but the
   *  6-month due window hasn't opened — render as a deadline tag. */
  state: 'ok' | 'expiring' | 'due' | 'required'
  /** When action is needed (expiry / recompute date), if known. */
  dueAt: string | null
  latest: PipelineRequirementCompletion | null
}

/** Due-ness of one requirement for one person.
 *  annual         — due 365 days after the last completion
 *  per_cert_cycle — completion must fall inside the current 4-yr
 *                   licensure cycle (same rule as jurisprudence);
 *                   out-of-cycle shows 'required' until 6 months
 *                   before license expiry, then 'due'
 *  certification  — the completion's own expires_at governs; expiring
 *                   = within 60 days
 *  one_time       — any completion ever satisfies it
 *
 *  A requirement's initialDueAt is a FLOOR on all of the above: the
 *  effective due date is never earlier, so nobody shows past due
 *  before a rollout deadline (HEART uploads due 2027-01-31 — Justin,
 *  2026-11-13). Inside 60 days of the floor the state is 'expiring';
 *  before that it's the quiet 'required' tag. */
export function requirementStatus(
  req: PipelineRequirement,
  completions: PipelineRequirementCompletion[],
  record: PipelineRecord | null,
  today = new Date(),
): RequirementStatus {
  const res = baseRequirementStatus(req, completions, record, today)
  const init = req.initialDueAt
  if (!init || res.state === 'ok') return res
  const dueAt = !res.dueAt || res.dueAt < init ? init : res.dueAt
  if (dueAt === res.dueAt) return res
  const days = Math.ceil((new Date(`${dueAt}T00:00:00`).getTime() - today.getTime()) / 86_400_000)
  return { state: days < 0 ? 'due' : days <= 60 ? 'expiring' : 'required', dueAt, latest: res.latest }
}

function baseRequirementStatus(
  req: PipelineRequirement,
  completions: PipelineRequirementCompletion[],
  record: PipelineRecord | null,
  today = new Date(),
): RequirementStatus {
  const mine = completions
    .filter((c) => c.requirementId === req.id)
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt))
  const latest = mine[0] ?? null

  if (req.cycle === 'per_cert_cycle') {
    const cs = cycleItemStatus(latest?.completedAt ?? null, record, today)
    return { state: cs.state, dueAt: cs.requiredBefore, latest }
  }

  if (!latest) return { state: 'due', dueAt: null, latest: null }

  const day = 86_400_000
  if (req.cycle === 'one_time') return { state: 'ok', dueAt: null, latest }

  if (req.cycle === 'annual') {
    const due = new Date(`${latest.completedAt}T00:00:00`)
    due.setFullYear(due.getFullYear() + 1)
    const dueAt = due.toISOString().slice(0, 10)
    const days = Math.ceil((due.getTime() - today.getTime()) / day)
    return { state: days < 0 ? 'due' : days <= 60 ? 'expiring' : 'ok', dueAt, latest }
  }

  /* certification */
  if (!latest.expiresAt) return { state: 'ok', dueAt: null, latest }
  const days = Math.ceil((new Date(`${latest.expiresAt}T00:00:00`).getTime() - today.getTime()) / day)
  return { state: days < 0 ? 'due' : days <= 60 ? 'expiring' : 'ok', dueAt: latest.expiresAt, latest }
}

/** Badge class key from the credential level ("EMT - FTO?" → neutral). */
export function badgeKeyFor(level: string | null): 'P1C' | 'P1' | 'P2' | 'FTO' | 'other' {
  const l = level ?? ''
  if (l.includes('?')) return 'other'
  if (l.startsWith('P1C')) return 'P1C'
  if (l.startsWith('P1')) return 'P1'
  if (l.startsWith('P2')) return 'P2'
  if (l.includes('FTO')) return 'FTO'
  return 'other'
}
