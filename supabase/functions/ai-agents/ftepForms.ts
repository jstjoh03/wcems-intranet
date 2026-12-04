/**
 * FTEP form definitions — the DOR and ICR category sets, transcribed
 * 1:1 from the v1.0 paper forms. Deno copy of src/constants/ftepForms.ts
 * trimmed to what ftepReportPdf.ts reads — keep labels in step with the
 * portal copy.
 */

export interface FtepCategory {
  no: number
  label: string
}

export interface FtepSection {
  title: string
  categories: FtepCategory[]
}

export const DOR_SECTIONS: FtepSection[] = [
  {
    title: 'Appearance / Preparedness',
    categories: [
      { no: 1, label: 'Punctuality & shift change' },
      { no: 2, label: 'General appearance & uniform' },
      { no: 3, label: 'Equipment readiness & truck check (PSTrax)' },
      { no: 4, label: 'Radio usage' },
      { no: 5, label: 'Non-emergent driving' },
      { no: 6, label: 'Emergent driving' },
      { no: 7, label: 'Mapping / district knowledge' },
    ],
  },
  {
    title: 'Attitude / Relationships',
    categories: [
      { no: 8, label: 'Acceptance of feedback' },
      { no: 9, label: 'Attitude toward EMS work' },
      { no: 10, label: 'Attitude with patients & families' },
      { no: 11, label: 'Attitude with crews, public safety & hospital staff' },
    ],
  },
  {
    title: 'Knowledge / Application',
    categories: [
      { no: 12, label: 'Department policies & SOPs' },
      { no: 13, label: 'General & medical protocols' },
      { no: 14, label: 'Trauma protocols' },
      { no: 15, label: 'Pediatric / OB protocols' },
      { no: 16, label: 'Pharmacology & drug calculations' },
      { no: 17, label: 'P2-required criteria recognition & escalation' },
    ],
  },
  {
    title: 'Performance / Patient Care',
    categories: [
      { no: 18, label: 'Scene management & safety' },
      { no: 19, label: 'Command presence / call leadership' },
      { no: 20, label: 'Patient assessment (1.19 vitals incl. temp & BGL)' },
      { no: 21, label: 'History gathering' },
      { no: 22, label: 'Clinical impression & protocol selection' },
      { no: 23, label: 'Decision-making under pressure' },
      { no: 24, label: 'BLS skills' },
      { no: 25, label: 'ALS skills & procedures' },
      { no: 26, label: 'Medication administration (3-check · allergies · cross-check)' },
      { no: 27, label: 'ECG monitoring & 12-lead interpretation' },
    ],
  },
  {
    title: 'Communication / Documentation / Operations',
    categories: [
      { no: 28, label: 'Consults & notifications (Supervisor by name · Pulsara/phone)' },
      { no: 29, label: 'ePCR content & narrative quality' },
      { no: 30, label: 'Documentation timeliness (≤ 24 hrs)' },
      { no: 31, label: 'Downtime utilization & protocol study' },
      { no: 32, label: 'Stretcher / ambulance operations & body mechanics' },
    ],
  },
]

export const ICR_SECTIONS: FtepSection[] = [
  {
    title: 'Assessment & Clinical Decision-Making',
    categories: [
      { no: 1, label: 'Scene management & safety' },
      { no: 2, label: 'Patient assessment' },
      { no: 3, label: 'History gathering' },
      { no: 4, label: 'Vitals & diagnostics (incl. temperature, BGL, 12-lead when indicated)' },
      { no: 5, label: 'Field impression & protocol selection' },
      { no: 6, label: 'Treatment plan & reassessment' },
      { no: 7, label: 'Transport decision & destination' },
    ],
  },
  {
    title: 'Skills & Interventions',
    categories: [
      { no: 8, label: 'Airway management' },
      { no: 9, label: 'Vascular access' },
      { no: 10, label: 'Medication prep & calculation (3-check with cross-check)' },
      { no: 11, label: 'Medication administration' },
      { no: 12, label: 'ECG application & interpretation' },
      { no: 13, label: 'Immobilization / wound care / splinting' },
      { no: 14, label: 'Stretcher operations & body mechanics' },
    ],
  },
  {
    title: 'Communication & Professionalism',
    categories: [
      { no: 15, label: 'Command presence & crew leadership' },
      { no: 16, label: 'Communication with patient & family' },
      { no: 17, label: 'Communication with crews, public safety & hospital staff' },
      { no: 18, label: 'Consults & notifications' },
      { no: 19, label: 'Attitude & acceptance of feedback' },
    ],
  },
  {
    title: 'Documentation',
    categories: [
      { no: 20, label: 'ePCR content & narrative' },
      { no: 21, label: 'Documentation timeliness' },
    ],
  },
]

export const ICR_SECTIONS_BLS: FtepSection[] = [
  {
    title: 'Assessment & Clinical Decision-Making',
    categories: [
      { no: 1, label: 'Scene management & safety' },
      { no: 2, label: 'Patient assessment' },
      { no: 3, label: 'History gathering' },
      { no: 4, label: 'Vitals & diagnostics (incl. temperature & BGL)' },
      { no: 5, label: 'Field impression & protocol selection' },
      { no: 6, label: 'Treatment plan & reassessment' },
      { no: 7, label: 'ALS recognition & escalation (identifies ALS needs early)' },
      { no: 8, label: 'Transport decision & destination' },
    ],
  },
  {
    title: 'Skills & Interventions — EMT scope',
    categories: [
      { no: 9, label: 'Airway management & oxygen (BLS adjuncts · suction · BVM · CPAP)' },
      { no: 10, label: 'Medication administration — EMT scope (3-check with cross-check)' },
      { no: 11, label: 'ALS assist — IV setup, ECG & 12-lead placement (paramedic/AEMT present)' },
      { no: 12, label: 'Immobilization / wound care / splinting' },
      { no: 13, label: 'Stretcher operations & body mechanics' },
    ],
  },
  {
    title: 'Communication & Professionalism',
    categories: [
      { no: 14, label: 'Attendant role — call ownership & teamwork' },
      { no: 15, label: 'Communication with patient & family' },
      { no: 16, label: 'Communication with crews, public safety & hospital staff' },
      { no: 17, label: 'Consults & notifications' },
      { no: 18, label: 'Attitude & acceptance of feedback' },
    ],
  },
  {
    title: 'Documentation',
    categories: [
      { no: 19, label: 'ePCR content & narrative' },
      { no: 20, label: 'Documentation timeliness' },
    ],
  },
]

export type FtepKind = 'dor' | 'icr'

/** ICR form variant — 'bls' for EC (EMT-candidate) trainees. Absent or
 *  'als' = the original form, so pre-variant reports render unchanged. */
export type IcrVariant = 'als' | 'bls'

export function sectionsFor(kind: FtepKind, variant?: IcrVariant): FtepSection[] {
  if (kind === 'dor') return DOR_SECTIONS
  return variant === 'bls' ? ICR_SECTIONS_BLS : ICR_SECTIONS
}

/** One rated category inside a report payload. */
export interface FtepRating {
  score?: number | 'NO'
  nrt?: boolean
  comment?: string
  label?: string
}

export const DOR_SCALE_NOTE =
  'Scale: 5 mastery · 4 above standard · 3 minimally acceptable · 2 unsuccessful · 1 unsafe ' +
  '(documented situation required) · N.O. = not observed (excluded from the average) · ' +
  'NRT = not responding to training — a flag, not a score; marking it notifies the CDO.'

export const ICR_SCALE_NOTE =
  'Scale: 5 mastery · 4 above standard · 3 minimally acceptable (minimum passing for any category) · ' +
  '2 unsuccessful — below standard or intervention required · 1 unsafe — requires a documented ' +
  'explanation · N.O. = not observed on this call.'

/** Mean of numeric scores; null when nothing rated yet. */
export function ratingAverage(ratings: Record<string, FtepRating> | undefined): number | null {
  if (!ratings) return null
  const nums = Object.values(ratings)
    .map((r) => r.score)
    .filter((s): s is number => typeof s === 'number')
  if (nums.length === 0) return null
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100
}
