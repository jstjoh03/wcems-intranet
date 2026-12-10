import jsPDF from 'jspdf'

/**
 * Protocol-skills completion report — minimal-letterhead B&W PDF.
 * ONE LINE PER PERSON: Name · Level · what they still need · n/m.
 * "Needs all N skills" collapses never-started rows; otherwise the
 * missing skills are named. Full-time sectioned by shift, part-time &
 * volunteers at the bottom; zebra rows; a shift's list never breaks
 * mid-page unless it is taller than a page (then it re-headers).
 *
 * Third layout of this report (2026-11-30): comma blobs were
 * unreadable, the checklist grid drowned sparse data in headers —
 * keep it a plain list.
 */

function pdfSafe(s: string): string {
  return s
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/→/g, '->')
    .replace(/[−]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[^ -ÿ–—‘’“”•·…]/g, '')
}

const BLACK: [number, number, number] = [20, 20, 20]
const INK: [number, number, number] = [35, 35, 35]
const INK_SOFT: [number, number, number] = [85, 85, 85]

async function loadImageAsBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    return await new Promise((resolve) => {
      const fr = new FileReader()
      fr.onload = () => resolve(String(fr.result))
      fr.onerror = () => resolve(null)
      fr.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

export interface SkillsReportRow {
  name: string
  levelLabel: string
  /** Short names of what's missing; empty = complete. */
  missing: string[]
  done: number
  total: number
  /** Flag line under the name, e.g. "On duty Dec 4 · Dec 7". */
  note?: string
  /** Full replacement for the OUTSTANDING column text — lets other
   *  reports (required training) phrase state their own way, e.g.
   *  "In progress — needs knowledge test, signature". */
  needsOverride?: string
}

export interface SkillsReportGroup {
  title: string
  rows: SkillsReportRow[]
}

export interface SkillsReportPdfInput {
  campaignTitle: string
  dueBy: string | null
  incompleteOnly: boolean
  totals: { people: number; complete: number }
  groups: SkillsReportGroup[]
  /** Header overrides so the same layout serves other completion
   *  reports; defaults keep the protocol-skills output unchanged. */
  reportTitle?: string
  deptLabel?: string
  footerDept?: string
  /** Replaces the whole "showing …" phrase in the sub-line. */
  scopeText?: string
  /** Message when every group is empty. */
  emptyText?: string
}

/** Shorten a checkoff title to a listable name: cut the em-dash/colon
 *  qualifier. "Cefazolin (Ancef) — mixing & administration" →
 *  "Cefazolin (Ancef)". */
export function shortSkillName(title: string): string {
  return title.split('—')[0].split(':')[0].trim()
}

/** The plain-English needs text for one row. */
export function needsText(r: SkillsReportRow): string {
  if (r.needsOverride) return r.needsOverride
  if (r.missing.length === 0) return 'Complete'
  if (r.done === 0 && r.missing.length === r.total && r.total > 1)
    return `Needs all ${r.total} skills`
  return `Needs: ${r.missing.join(', ')}`
}

export async function generateProtocolSkillsReportPdf(
  input: SkillsReportPdfInput,
): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const MARGIN = 52
  const CONTENT_W = W - MARGIN * 2

  const crest = await loadImageAsBase64(`${window.location.origin}/wcems-patch-bw.jpg`)
  const CREST_W = 40
  const CREST_H = CREST_W * (280 / 262)

  let y = 0
  let page = 1

  function pageHeader() {
    const top = 34
    if (crest) doc.addImage(crest, 'JPEG', MARGIN, top - 6, CREST_W, CREST_H, 'wcems-crest-bw')
    const tx = MARGIN + CREST_W + 14
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(15)
    doc.setTextColor(...BLACK)
    doc.text('WALLER COUNTY', tx, top + 10, { charSpace: 1.2 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(...INK)
    doc.text('EMERGENCY MEDICAL SERVICES', tx, top + 23, { charSpace: 1.6 })
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text('Hempstead, Texas   ·   Established 1996', tx, top + 34)

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(...BLACK)
    doc.text(input.deptLabel ?? 'CLINICAL DEVELOPMENT', W - MARGIN, top + 10, { align: 'right', charSpace: 0.8 })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...INK_SOFT)
    doc.text('Internal — not for distribution', W - MARGIN, top + 23, { align: 'right' })

    doc.setDrawColor(...BLACK)
    doc.setLineWidth(1.2)
    doc.line(MARGIN, top + 46, W - MARGIN, top + 46)
    doc.setLineWidth(0.4)
    doc.line(MARGIN, top + 50, W - MARGIN, top + 50)
    y = top + 70
  }

  function pageFooter() {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...INK_SOFT)
    doc.text(`Waller County EMS  ·  ${input.footerDept ?? 'Clinical Development'}`, MARGIN, H - 30)
    doc.text(
      `Generated ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} from the employee portal  ·  page ${page}`,
      W - MARGIN,
      H - 30,
      { align: 'right' },
    )
  }

  function newPage() {
    pageFooter()
    doc.addPage()
    page += 1
    pageHeader()
  }

  pageHeader()

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(13)
  doc.setTextColor(...BLACK)
  doc.text(pdfSafe(input.reportTitle ?? 'SKILLS VERIFICATION — COMPLETION REPORT'), MARGIN, y, { charSpace: 0.6 })
  y += 15
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...INK_SOFT)
  doc.text(pdfSafe(input.campaignTitle), MARGIN, y)
  y += 13
  doc.setFontSize(8.5)
  const dueTxt = input.dueBy
    ? `Due by ${new Date(`${input.dueBy}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
    : 'No due date set'
  const scope =
    input.scopeText ?? (input.incompleteOnly ? 'incomplete employees only' : 'all credentialed employees')
  doc.text(
    pdfSafe(
      `${dueTxt}  ·  ${input.totals.complete} of ${input.totals.people} complete  ·  showing ${scope}`,
    ),
    MARGIN,
    y,
  )
  y += 24

  /* ── Table geometry: Name | Level | Needs | Done ───────────────── */
  const C_NAME = MARGIN + 2
  const NAME_W = 140
  const C_LEVEL = MARGIN + 150
  const LEVEL_W = 86
  const C_NEEDS = MARGIN + 244
  const C_DONE = W - MARGIN - 2
  const NEEDS_W = C_DONE - 34 - C_NEEDS
  const LINE_H = 9.8
  const LIMIT = H - 56
  const PAGE_TOP = 104

  function columnHead() {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(...INK_SOFT)
    doc.text('NAME', C_NAME, y, { charSpace: 0.6 })
    doc.text('LEVEL', C_LEVEL, y, { charSpace: 0.6 })
    doc.text('OUTSTANDING', C_NEEDS, y, { charSpace: 0.6 })
    doc.text('DONE', C_DONE, y, { align: 'right', charSpace: 0.6 })
    y += 5
    doc.setDrawColor(...INK)
    doc.setLineWidth(0.6)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 12
  }

  function groupHeader(title: string, count: number, continued: boolean) {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(...BLACK)
    doc.text(
      pdfSafe(`${title.toUpperCase()}${continued ? '  — CONTINUED' : `  (${count})`}`),
      MARGIN,
      y,
      { charSpace: 0.6 },
    )
    y += 6
    doc.setDrawColor(...BLACK)
    doc.setLineWidth(0.8)
    doc.line(MARGIN, y, W - MARGIN, y)
    y += 13
    columnHead()
  }

  for (const g of input.groups) {
    if (g.rows.length === 0) continue

    /* Measure every row first so the group can be kept together when
       it fits on one page. */
    doc.setFontSize(8.5)
    const measured = g.rows.map((r) => {
      const needs = needsText(r)
      const needsLines = doc.splitTextToSize(pdfSafe(needs), NEEDS_W) as string[]
      const nameLines = doc.splitTextToSize(pdfSafe(r.name), NAME_W) as string[]
      const nameBlock = nameLines.length + (r.note ? 1 : 0)
      const lines = Math.max(needsLines.length, nameBlock, 1)
      return { r, needsLines, nameLines, rowH: lines * LINE_H + 7, complete: r.missing.length === 0 }
    })
    const groupH = 36 + measured.reduce((n, m) => n + m.rowH, 0)
    if (y + groupH > LIMIT && groupH < LIMIT - PAGE_TOP) newPage()
    else if (y + 36 + measured[0].rowH + (measured[1]?.rowH ?? 0) > LIMIT) newPage()
    groupHeader(g.title, g.rows.length, false)

    measured.forEach((m, i) => {
      if (y + m.rowH > LIMIT) {
        newPage()
        groupHeader(g.title, g.rows.length, true)
      }
      const top = y - 8
      if (i % 2 === 0) {
        doc.setFillColor(242, 240, 234)
        doc.rect(MARGIN - 4, top, CONTENT_W + 8, m.rowH, 'F')
      }
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(8.5)
      doc.setTextColor(...INK)
      doc.text(m.nameLines, C_NAME, y)
      if (m.r.note) {
        doc.setFont('helvetica', 'bolditalic')
        doc.setFontSize(7.5)
        doc.text(pdfSafe(m.r.note), C_NAME, y + m.nameLines.length * LINE_H)
        doc.setFontSize(8.5)
      }
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(...INK_SOFT)
      doc.text(pdfSafe(m.r.levelLabel), C_LEVEL, y, { maxWidth: LEVEL_W })
      doc.setFont('helvetica', m.complete ? 'normal' : 'bold')
      doc.setTextColor(...(m.complete ? INK_SOFT : INK))
      doc.text(m.needsLines, C_NEEDS, y)
      doc.setFont('helvetica', 'normal')
      doc.setTextColor(...INK_SOFT)
      doc.text(`${m.r.done}/${m.r.total}`, C_DONE, y, { align: 'right' })
      y += m.rowH
    })
    y += 18
  }

  if (input.groups.every((g) => g.rows.length === 0)) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(...INK_SOFT)
    doc.text(
      pdfSafe(
        input.emptyText ??
          (input.incompleteOnly
            ? 'Nobody is outstanding — every credentialed employee is complete.'
            : 'No employees owe skills in the active campaign.'),
      ),
      MARGIN,
      y,
    )
  }

  pageFooter()
  return doc
}
